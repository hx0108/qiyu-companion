'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { once } = require('node:events');
const { createProductionEmailAuth } = require('../src/production/email-auth-server');

const key = 'c1'.repeat(32);
const delivery = async () => assert.fail('Invalid HTTP input must not send email');

test('production email listener refuses a database that fails its role probe', async () => {
  const pool = { query: async () => ({ rows: [{ ready: false }] }) };
  await assert.rejects(createProductionEmailAuth({ pool, key, delivery }), /Restricted email database role/);
});

test('production listener permits only the email contract and limits JSON input before database access', async t => {
  const pool = { query: async sql => {
    assert.match(sql, /^SELECT (app.email_auth_role_ready\(\) AS ready|1)$/);
    return { rows: [{ ready: true }] };
  } };
  const server = await createProductionEmailAuth({ pool, key, delivery });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(done => server.close(done)));
  const url = 'http://127.0.0.1:' + server.address().port;
  const post = (path, data, contentType = 'application/json') =>
    fetch(url + path, { method: 'POST', headers: { 'Content-Type': contentType }, body: data });
  assert.equal((await fetch(url + '/health')).status, 200);
  for (const path of ['/api/v1/auth/trial-sessions', '/api/v1/dev/session', '/api/v1/trial-access', '/internal']) {
    assert.equal((await post(path, '{}')).status, 404);
  }
  const path = '/api/v1/auth/email-challenges';
  assert.equal((await post(path, '{}', 'text/plain')).status, 415);
  assert.equal((await post(path, ' '.repeat(8193))).status, 413);
  assert.equal((await post(path, '[')).status, 400);
  assert.equal((await post(path, 'null')).status, 400);
  const invalid = await post(path, '{"email":"invalid"}');
  assert.equal(invalid.status, 400);
  assert.equal(invalid.headers.get('cache-control'), 'no-store');
  assert.equal((await invalid.json()).error.code, 'INVALID_EMAIL');
});
