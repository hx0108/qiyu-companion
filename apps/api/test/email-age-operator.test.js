'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { startEmailDatabase } = require('./helpers/email-database');
const { startNativeEmailDatabase } = require('./helpers/native-email-database');
const { hashPassword } = require('../src/domain/reviewer-identity');
const { PostgresReviewerIdentityRepository } = require('../src/persistence/postgres-reviewer-identity-repository');

test('人工申诉需要审核员会话和专用数据库身份；复核版本、幂等与审计同事务生效', {
  skip: !process.env.QIYU_ANALYTICS_PGLITE_MODULE && process.env.QIYU_EMAIL_NATIVE_PG_TEST !== '1' && '需要隔离 PostgreSQL 运行时',
  timeout: 120_000
}, async t => {
  const pool = process.env.QIYU_EMAIL_NATIVE_PG_TEST === '1' ? (await startNativeEmailDatabase(t)).admin :
    await startEmailDatabase(t);
  const password = randomBytes(24).toString('hex');
  const repository = new PostgresReviewerIdentityRepository({ pool });
  async function createSession(username, role) {
    await pool.query('INSERT INTO reviewer_accounts(username,display_name,password_hash,roles) VALUES($1,$1,$2,$3)',
      [username, hashPassword(password), [role]]);
    const result = await repository.login({ username, password });
    return createHash('sha256').update(result.session_token).digest('hex');
  }
  const reviewer = await createSession('synthetic.age', 'REVIEWER');
  const other = await createSession('synthetic.release', 'RELEASE');
  const { rows: [account] } = await pool.query("INSERT INTO accounts(age_status) VALUES('AGE_REVIEW') RETURNING account_id");
  await pool.query('CREATE ROLE isolated_age_operator LOGIN; GRANT qiyu_email_age_ops TO isolated_age_operator;');
  const client = await pool.connect();
  try {
    await client.query('SET SESSION AUTHORIZATION isolated_age_operator');
    const read = token => client.query('SELECT app.read_email_age_appeal($1,$2) AS state', [token, account.account_id]);
    const decide = (key, version, outcome) => client.query(
      'SELECT app.decide_email_age_appeal($1,$2,$3,$4,$5,$6) AS receipt',
      [reviewer, account.account_id, version, key, outcome, 'synthetic review reason']);
    assert.equal((await client.query("SELECT app.email_runtime_role_ready('qiyu_email_age_ops') AS ready")).rows[0].ready,true);
    await assert.rejects(client.query('SELECT * FROM reviewer_accounts'), { code: '42501' });
    await assert.rejects(read(other), /REVIEWER_SESSION_REQUIRED/);
    await assert.rejects(read('invalid'), /REVIEWER_SESSION_REQUIRED/);
    const first = (await read(reviewer)).rows[0].state;
    assert.equal(first.age_status, 'AGE_REVIEW');
    await decide(randomUUID(), first.version, 'MAINTAIN_REVIEW');
    await assert.rejects(decide(randomUUID(), first.version, 'PASS'), /REVIEW_STATE_CHANGED/);
    const second = (await read(reviewer)).rows[0].state;
    const key = randomUUID();
    const receipt = (await decide(key, second.version, 'PASS')).rows[0].receipt;
    assert.deepEqual((await decide(key, second.version, 'PASS')).rows[0].receipt, receipt);
    await assert.rejects(decide(key, second.version, 'DENIED_MINOR'), /REVIEW_REQUEST_CONFLICT/);
    await assert.rejects(read(reviewer), /PENDING_REVIEW_NOT_FOUND/);
    await client.query('SET SESSION AUTHORIZATION postgres');
    const count = async table => (await client.query('SELECT count(*)::int AS total FROM ' + table)).rows[0].total;
    assert.equal(await count('age_review_decisions'), 2);
    assert.equal(await count("ops_audit_events WHERE action='AGE_REVIEW_DECIDED'"), 2);
    await client.query("UPDATE accounts SET age_status='AGE_REVIEW' WHERE account_id=$1", [account.account_id]);
    await client.query(`
      CREATE FUNCTION app.fixture_block_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'SYNTHETIC_AUDIT_FAILURE'; END $$;
      CREATE TRIGGER fixture_block_audit BEFORE INSERT ON ops_audit_events
      FOR EACH ROW WHEN (NEW.action='AGE_REVIEW_DECIDED') EXECUTE FUNCTION app.fixture_block_audit();`);
    await client.query('SET SESSION AUTHORIZATION isolated_age_operator');
    const third = (await read(reviewer)).rows[0].state;
    const retry = randomUUID();
    await assert.rejects(decide(retry, third.version, 'DENIED_MINOR'), /SYNTHETIC_AUDIT_FAILURE/);
    assert.deepEqual((await read(reviewer)).rows[0].state, third);
    await client.query('SET SESSION AUTHORIZATION postgres');
    assert.equal(await count('age_review_decisions'), 2);
    await client.query('DROP TRIGGER fixture_block_audit ON ops_audit_events');
    await client.query('SET SESSION AUTHORIZATION isolated_age_operator');
    assert.equal((await decide(retry, third.version, 'DENIED_MINOR')).rows[0].receipt.age_status, 'AGE_DENIED_MINOR');
    await client.query('SET SESSION AUTHORIZATION postgres');
    await client.query('UPDATE reviewer_sessions SET revoked_at=now() WHERE token_hash=$1',[reviewer]);
    await client.query('SET SESSION AUTHORIZATION isolated_age_operator');
    await assert.rejects(read(reviewer), /REVIEWER_SESSION_REQUIRED/);
  } finally {
    await client.query('RESET SESSION AUTHORIZATION');
    client.release();
  }
});
