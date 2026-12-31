'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { join, resolve } = require('node:path');
const { randomBytes, randomUUID } = require('node:crypto');
const { startEmailDatabase } = require('./helpers/email-database');
const apiSource = process.env.QIYU_EMAIL_TEST_API_SRC || resolve(__dirname, '../src');
const { createApp } = require(join(apiSource, 'app.js'));
const { PostgresStore } = require(join(apiSource, 'persistence/postgres-store.js'));
const { PostgresTrialInviteAuthRepository } = require('../src/persistence/postgres-trial-invite-auth-repository');
const { credentialHash, hashInitialSecret } = require('../src/domain/trial-invite-auth');

test('邮箱登录与一次性年龄自报经过完整迁移和实际 HTTP，保留旧账号归属', {
  skip: !process.env.QIYU_ANALYTICS_PGLITE_MODULE && '需要隔离 PGlite 运行时', timeout: 120_000
}, async t => {
  const pool = await startEmailDatabase(t);
  let server;
  t.after(async () => { if (server) await new Promise(done => server.close(done)); });
  const sent = new Map();
  server = createApp({ store: new PostgresStore({ pool }), emailAuthEnabled: true,
    emailAuthKey: randomBytes(32).toString('hex'), emailDelivery: async ({ email, code }) => sent.set(email, code),
    realtimeCallEnabled: true, realtimeProvider: {}, textModerator: async () => ({ decision: 'PASS' }) });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const base = 'http://127.0.0.1:' + server.address().port + '/api/v1';
  async function call(path, body, status, token) {
    const headers = { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() };
    if (token) headers.Authorization = 'Bearer ' + token;
    const result = await fetch(base + path, { method: body ? 'POST' : 'GET', headers, body: JSON.stringify(body) });
    const json = await result.json();
    assert.equal(result.status, status, path + ' ' + (json.error?.code || ''));
    return json;
  }
  async function challenge(email) {
    const { challenge_id } = await call('/auth/email-challenges', { email }, 200);
    return { email, challenge_id, code: sent.get(email) };
  }
  const session = '/auth/email-sessions';
  const first = await challenge('adult@example.test');
  const { tokens, account } = await call(session, first, 201);
  await call(session, first, 401);
  await call('/auth/email-challenges', { email: first.email }, 429);
  await call('/required-notices', undefined, 401, 'dev-alice-token');
  await call('/auth/trial-sessions', { invite_code: 'FAKE-FAKE' }, 404);
  const refreshed = await call(session + '/refresh', { refresh_token: tokens.refresh_token }, 200);
  assert.equal(refreshed.account.account_id, account.account_id);
  assert.notEqual((await call('/subscriptions/current', undefined, 200, refreshed.tokens.access_token)).access_policy, 'CLOSED_TRIAL_FULL_ACCESS');
  assert.equal((await call('/trial-access', undefined, 200, refreshed.tokens.access_token)).realtime_call.enabled, false);
  await call(session + '/refresh', { refresh_token: tokens.refresh_token }, 401);
  await call('/required-notices', undefined, 401, tokens.access_token);
  await call('/age/declarations', { date_of_birth: '1992-02-30' }, 400, refreshed.tokens.access_token);
  await call('/age/declarations', { date_of_birth: '1992-02-29' }, 400, refreshed.tokens.access_token);
  await call('/age/declarations', { adult: true }, 200, refreshed.tokens.access_token);
  await call('/age/declarations', { adult: false }, 409, refreshed.tokens.access_token);
  assert.equal((await call('/age/status',undefined,200,refreshed.tokens.access_token)).status,'AGE_PASS');
  const minor = await call(session, await challenge('minor@example.test'), 201);
  await call('/age/declarations', { adult: false }, 200, minor.tokens.access_token);
  await call('/age/declarations', { adult: true }, 409, minor.tokens.access_token);
  await call('/characters', { name: '隔离测试角色' }, 403, minor.tokens.access_token);
  assert.equal((await pool.query('SELECT age_status FROM accounts WHERE account_id=$1', [minor.account.account_id])).rows[0].age_status, 'AGE_DENIED_MINOR');
  const exhausted = await challenge('attempts@example.test');
  const wrong = exhausted.code === '000000' ? '111111' : '000000';
  for (let attempt = 0; attempt < 5; attempt++) await call(session, { ...exhausted, code: wrong }, 401);
  await call(session, exhausted, 401);
  const expired = await challenge('expired@example.test');
  await pool.query("UPDATE email_login_challenges SET expires_at=now()-interval '1 second' WHERE challenge_id=$1", [expired.challenge_id]);
  await call(session, expired, 401);

  const inviteCode = 'EMAIL-TRANSFER';
  await pool.query('INSERT INTO trial_invites (invite_code_hash,initial_secret_hash,label) VALUES ($1,$2,$3)',
    [credentialHash(inviteCode), await hashInitialSecret(randomBytes(32).toString('hex')), 'synthetic-email-migration']);
  const legacy = await new PostgresTrialInviteAuthRepository({ pool }).createSession({ inviteCode });
  await pool.query("UPDATE email_login_challenges SET expires_at=now() WHERE challenge_id=$1", [first.challenge_id]);
  const alreadyBound = await challenge(first.email);
  await call(session, { ...alreadyBound, legacy_refresh_token: legacy.tokens.refresh_token }, 409);
  const migrated = await call(session, { ...await challenge('legacy@example.test'), legacy_refresh_token: legacy.tokens.refresh_token }, 201);
  assert.equal(migrated.account.account_id, legacy.account_id);
  assert.equal((await call('/subscriptions/current', undefined, 200, migrated.tokens.access_token)).access_policy, 'CLOSED_TRIAL_FULL_ACCESS');
  assert.equal((await call('/trial-access', undefined, 200, migrated.tokens.access_token)).realtime_call.enabled, true);
  const invalid = await challenge('conflict@example.test');
  await call(session, { ...invalid, legacy_refresh_token: legacy.tokens.refresh_token }, 401);
  await pool.query("UPDATE accounts SET account_status='CLOSED', deleted_at=now() WHERE account_id=$1", [account.account_id]);
  await call('/required-notices', undefined, 401, refreshed.tokens.access_token);
  for (const table of ['email_login_identities', 'email_login_sessions']) {
    assert.equal((await pool.query('SELECT 1 FROM ' + table + ' WHERE account_id=$1', [account.account_id])).rowCount, 0);
  }
  assert.equal((await pool.query('SELECT 1 FROM email_login_challenges WHERE challenge_id=$1', [alreadyBound.challenge_id])).rowCount, 0);
});
