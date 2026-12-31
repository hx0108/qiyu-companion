'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { join } = require('node:path');
const { startEmailDatabase } = require('./helpers/email-database');
const { EmailLogin } = require('../src/persistence/email-login');
const { credentialHash } = require('../src/domain/trial-invite-auth');

test('独立登录、会话查询和业务数据库角色只能执行各自操作', {
  skip: !process.env.QIYU_ANALYTICS_PGLITE_MODULE && '需要隔离 PGlite 运行时',
  timeout: 120_000
}, async t => {
  const fixturePool = await startEmailDatabase(t);
  const connection = await fixturePool.connect();
  const query = connection.query.bind(connection);
  const pool = { query, connect: async () => ({ query, release() {} }) };
  try {
    const prepare = await readFile(join(__dirname, '../../../infra/postgres/scripts/prepare-production-email-roles.sql'), 'utf8');
    await pool.query(prepare);
    await pool.query(`
      CREATE ROLE login_fixture LOGIN;
      GRANT qiyu_email_auth TO login_fixture;
      CREATE ROLE reader_fixture LOGIN;
      GRANT qiyu_email_session_reader TO reader_fixture;
      CREATE ROLE overgranted_fixture LOGIN;
      GRANT qiyu_email_session_reader TO overgranted_fixture;
      GRANT SELECT ON email_login_sessions TO overgranted_fixture;
      CREATE ROLE business_fixture LOGIN NOINHERIT;
      GRANT qiyu_app TO business_fixture;
    `);
    // Keep one physical connection throughout role changes. SET SESSION AUTHORIZATION emulates
    // an actual limited login including session_user; production never runs this command.
    const ready = async name => (await pool.query('SELECT app.' + name + '() AS ready')).rows[0].ready;
    const denied = sql => assert.rejects(pool.query(sql), { code: '42501' });
    assert.equal(await ready('email_auth_role_ready'), false);
    await pool.query('SET SESSION AUTHORIZATION login_fixture');
    assert.equal(await ready('email_auth_role_ready'), true);
    await denied('SELECT * FROM accounts');
    await denied('SELECT * FROM trial_invites');
    await denied("UPDATE accounts SET age_status='AGE_PASS'");
    let message;
    const login = new EmailLogin({ pool, delivery: async mail => { message = mail; }, key: randomBytes(32).toString('hex') });
    const email = 'isolated@example.test';
    const challenge = await login.challenge({ email }, 'fixture');
    const session = await login.session({ email, challenge_id: challenge.challenge_id, code: message.code });
    const renewed = await login.refresh({ refresh_token: session.tokens.refresh_token });
    const read = token => pool.query('SELECT * FROM app.resolve_email_session($1)', [credentialHash(token)]);

    await pool.query('RESET SESSION AUTHORIZATION; SET SESSION AUTHORIZATION reader_fixture');
    assert.equal(await ready('email_session_reader_role_ready'), true);
    await denied('SELECT * FROM email_login_sessions');
    await denied('DELETE FROM email_login_sessions');
    await denied('SELECT app.create_email_account()');
    assert.equal((await read(session.tokens.access_token)).rowCount, 0);
    assert.deepEqual((await read(renewed.tokens.access_token)).rows, [
      { account_id: session.account.account_id, has_trial_access: false }
    ]);
    await pool.query('RESET SESSION AUTHORIZATION; SET SESSION AUTHORIZATION business_fixture');
    await denied('SELECT * FROM accounts');
    await pool.query('BEGIN; SET LOCAL ROLE qiyu_app');
    assert.equal(await ready('email_business_role_ready'), true);
    assert.equal((await pool.query('SELECT account_id FROM accounts')).rowCount, 0);
    await pool.query('COMMIT');
    await denied('SELECT * FROM email_login_challenges');
    await pool.query('RESET SESSION AUTHORIZATION; SET SESSION AUTHORIZATION overgranted_fixture');
    assert.equal(await ready('email_session_reader_role_ready'), false);
  } finally {
    await connection.query('ROLLBACK; RESET SESSION AUTHORIZATION');
    connection.release();
  }
});
