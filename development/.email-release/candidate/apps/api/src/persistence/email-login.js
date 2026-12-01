'use strict';

const { createHmac, randomInt, randomUUID, timingSafeEqual } = require('node:crypto');
const { credentialHash, opaqueToken } = require('../domain/trial-invite-auth');

function fail(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}

function normalizeEmail(input) {
  if (typeof input !== 'string') throw fail(400, 'INVALID_EMAIL', '请输入有效邮箱');
  const email = input.trim().toLowerCase();
  const [local, domain, extra] = email.split('@');
  if (
    extra !== undefined ||
    !local ||
    local.length > 64 ||
    email.length > 254 ||
    !local.split('.').every((atom) => /^[a-z0-9!#$%&'*+\-/=?^_`{|}~]+$/.test(atom)) ||
    !domain ||
    !domain.includes('.') ||
    !domain.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
  ) {
    throw fail(400, 'INVALID_EMAIL', '请输入有效邮箱');
  }
  return email;
}

class EmailLogin {
  constructor({ pool, delivery, key }) {
    if (!pool || typeof delivery !== 'function' || !/^[a-f0-9]{64}$/i.test(key || '')) {
      throw Error('EMAIL_AUTH_CONFIGURATION_REQUIRED');
    }
    this.pool = pool;
    this.delivery = delivery;
    this.key = Buffer.from(key, 'hex');
  }
  digest(...values) {
    return createHmac('sha256', this.key).update(JSON.stringify(values)).digest();
  }
  async transaction(action) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await action(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
  async challenge(input, source) {
    const email = normalizeEmail(input?.email);
    const emailKey = this.digest('address', email);
    const challengeId = randomUUID();
    const code = randomInt(1000000).toString().padStart(6, '0');
    await this.transaction(async (client) => {
      const now = Math.floor(Date.now() / 1000);
      await client.query('DELETE FROM email_send_buckets WHERE bucket_start < $1', [now - 2 * 86400]);
      await client.query('DELETE FROM email_login_challenges WHERE expires_at <= now()');
      const limits = [
        ['global', 86400, 500],
        ['source:' + source, 3600, 40],
        ['email:' + email, 86400, 12]
      ];
      for (const [bucket, seconds, limit] of limits) {
        const row = await client.query(
          `INSERT INTO email_send_buckets VALUES ($1,$2,1)
          ON CONFLICT(bucket_key,bucket_start) DO UPDATE SET used=email_send_buckets.used+1
          WHERE email_send_buckets.used < $3 RETURNING used`,
          [this.digest('limit', bucket), now - (now % seconds), limit]
        );
        if (!row.rowCount) throw fail(429, 'EMAIL_RATE_LIMITED', '发送过于频繁，请稍后再试');
      }
      const row = await client.query(
        `INSERT INTO email_login_challenges(email_key,challenge_id,code_digest,expires_at)
        VALUES ($1,$2,$3,now()+interval '10 minutes') ON CONFLICT(email_key) DO UPDATE SET
        challenge_id=excluded.challenge_id,code_digest=excluded.code_digest,expires_at=excluded.expires_at,attempts=0,delivered=false
        WHERE email_login_challenges.expires_at <= now()+interval '9 minutes' RETURNING challenge_id`,
        [emailKey, challengeId, this.digest('otp', challengeId, code)]
      );
      if (!row.rowCount) throw fail(429, 'EMAIL_RATE_LIMITED', '请在一分钟后重试');
    });
    try {
      await this.delivery({ email, code });
    } catch {
      throw fail(503, 'EMAIL_DELIVERY_FAILED', '邮件暂时无法发送，请稍后重试');
    }
    const ready = await this.pool.query(
      'UPDATE email_login_challenges SET delivered=true WHERE challenge_id=$1 AND expires_at>now()',
      [challengeId]
    );
    if (!ready.rowCount) throw fail(409, 'EMAIL_CHALLENGE_REPLACED', '请使用最新发送的验证码');
    return { challenge_id: challengeId, expires_in: 600 };
  }
  async session(body, authorization) {
    const key = this.digest('address', normalizeEmail(body?.email));
    const id = body.challenge_id;
    const invalid = () => fail(401, 'EMAIL_CODE_INVALID', '验证码错误或已失效');
    if (
      typeof id !== 'string' ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) ||
      typeof body.code !== 'string' ||
      !/^\d{6}$/.test(body.code)
    )
      throw invalid();
    const result = await this.transaction(async (client) => {
      const challenge = (
        await client.query(
          `SELECT code_digest FROM email_login_challenges WHERE email_key=$1
        AND challenge_id=$2 AND delivered AND attempts<5 AND expires_at>now() FOR UPDATE`,
          [key, id]
        )
      ).rows[0];
      if (!challenge) throw invalid();
      if (!timingSafeEqual(challenge.code_digest, this.digest('otp', id, body.code))) {
        await client.query('UPDATE email_login_challenges SET attempts=attempts+1 WHERE challenge_id=$1', [
          id
        ]);
        return null;
      }
      const existing = (
        await client.query('SELECT account_id FROM email_login_identities WHERE email_key=$1', [key])
      ).rows[0];
      let account = existing?.account_id;
      if (authorization || Object.hasOwn(body, 'legacy_refresh_token')) {
        const refresh = Object.hasOwn(body, 'legacy_refresh_token');
        const token = refresh ? body.legacy_refresh_token : String(authorization).replace(/^Bearer /i, '');
        if (
          typeof token !== 'string' ||
          !(refresh ? /^trial_rt_[a-zA-Z0-9_-]{43}$/ : /^trial_at_[a-zA-Z0-9_-]{43}$/).test(token)
        )
          throw fail(401, 'LEGACY_SESSION_INVALID', '原会话已失效');
        const legacy = (await client.query(
          'SELECT app.claim_legacy_email_session($1,$2) AS account_id',
          [credentialHash(token), refresh]
        )).rows[0];
        if (!legacy?.account_id) throw fail(401, 'LEGACY_SESSION_INVALID', '原会话已失效');
        if (
          existing ||
          (
            await client.query('SELECT 1 FROM email_login_identities WHERE account_id=$1', [
              legacy.account_id
            ])
          ).rowCount
        )
          throw fail(409, 'EMAIL_BINDING_CONFLICT', '该邮箱或账号已绑定');
        account = legacy.account_id;
      }
      if (!account) {
        account = (await client.query('SELECT app.create_email_account() AS account_id')).rows[0].account_id;
      }
      if (!existing) await client.query('INSERT INTO email_login_identities VALUES ($1,$2)', [key, account]);
      const active = (
        await client.query(
          'SELECT account_id,age_status FROM app.lock_open_email_account($1)',
          [account]
        )
      ).rows[0];
      if (!active) throw fail(403, 'ACCOUNT_UNAVAILABLE', '该账号当前无法登录');
      // Preserve the resend cooldown after a successful one-time redemption.
      await client.query(
        'UPDATE email_login_challenges SET delivered=false,attempts=5 WHERE challenge_id=$1',
        [id]
      );
      return this.issue(client, active);
    });
    if (!result) throw invalid();
    return result;
  }
  async issue(client, account) {
    const tokens = {
      access_token: opaqueToken('email_at'),
      refresh_token: opaqueToken('email_rt'),
      token_type: 'Bearer',
      expires_in: 3600
    };
    await client.query(
      `INSERT INTO email_device_sessions(account_id,access_hash,refresh_hash,expires_at)
       VALUES ($1,$2,$3,now()+interval '1 hour')`,
      [account.account_id, credentialHash(tokens.access_token), credentialHash(tokens.refresh_token)]
    );
    return { account, tokens, authentication: 'email-otp' };
  }
  async refresh(input) {
    const token = input?.refresh_token;
    const invalid = () => fail(401, 'EMAIL_SESSION_INVALID', '邮箱会话已失效，请重新登录');
    if (typeof token !== 'string' || !/^email_rt_[a-zA-Z0-9_-]{43}$/.test(token)) throw invalid();
    return this.transaction(async (client) => {
      const hash = credentialHash(token);
      const lookup = `SELECT account_id FROM email_device_sessions WHERE refresh_hash=$1
        UNION ALL SELECT account_id FROM email_login_sessions WHERE refresh_hash=$1 AND refresh_expires_at>now()`;
      const candidate = (await client.query(lookup, [hash])).rows[0];
      if (!candidate) throw invalid();
      // Lock account before session, matching login/closure and rechecking after any concurrent rotation.
      const account = (await client.query('SELECT account_id,age_status FROM app.lock_open_email_account($1)',
        [candidate.account_id])).rows[0];
      if (!account || !await this.revokeHash(client,hash)) throw invalid();
      return this.issue(client, account);
    });
  }
  async revokeHash(client, hash) {
    const device = await client.query('DELETE FROM email_device_sessions WHERE refresh_hash=$1', [hash]);
    if (device.rowCount) return true;
    const legacy = await client.query('UPDATE email_login_sessions SET refresh_expires_at=now(),expires_at=now() WHERE refresh_hash=$1 AND refresh_expires_at>now()', [hash]);
    return Boolean(legacy.rowCount);
  }
  async logout(input) {
    if (typeof input?.refresh_token === 'string' && /^email_rt_[a-zA-Z0-9_-]{43}$/.test(input.refresh_token)) {
      await this.transaction(client => this.revokeHash(client,credentialHash(input.refresh_token)));
    }
    return { logged_out:true };
  }
  async resolveSession(token) {
    if (!/^email_at_[a-zA-Z0-9_-]{43}$/.test(token)) return null;
    const result = await this.pool.query(
      'SELECT account_id,has_trial_access FROM app.resolve_email_session($1)',
      [credentialHash(token)]
    );
    return result.rows[0] || null;
  }
  async resolveAccessToken(token) {
    return (await this.resolveSession(token))?.account_id || null;
  }
}
module.exports = { EmailLogin, normalizeEmail };
