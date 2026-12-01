'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EmailLogin, normalizeEmail } = require('../src/persistence/email-login');

test('QQ, 163 and Gmail recipients can use the same email login flow', () => {
  for (const domain of ['qq.com', '163.com', 'gmail.com']) {
    assert.equal(normalizeEmail('QiyuTester@' + domain), 'qiyutester@' + domain);
  }
});

test('mailbox normalization supports plus addressing, dotted local parts and subdomains', () => {
  assert.equal(normalizeEmail('  An.Example+Tag@MAIL.Example.com '), 'an.example+tag@mail.example.com');
  assert.equal(normalizeEmail("A'Name@example.com"), "a'name@example.com");
});
test('mailbox validation rejects line breaks, multiple recipients and malformed labels', () => {
  for (const email of [
    'x@example.com\r\nBcc:a@example.com',
    'a@x.com,b@y.com',
    'x@y@z.com',
    'x..y@demo.com',
    'x@-demo.com',
    'x@demo-.com',
    '.x@example.com',
    'x.@example.com',
    undefined,
    {}
  ]) {
    assert.throws(() => normalizeEmail(email), { code: 'INVALID_EMAIL' });
  }
});
test('email login requires a persistent key and a configured transport', () => {
  assert.throws(
    () => new EmailLogin({ pool: {}, delivery: () => {}, key: 'short' }),
    /EMAIL_AUTH_CONFIGURATION_REQUIRED/
  );
  assert.throws(
    () => new EmailLogin({ pool: {}, key: 'ab'.repeat(32) }),
    /EMAIL_AUTH_CONFIGURATION_REQUIRED/
  );
});
test('invite, synthetic and malformed credential strings cannot query email sessions', async () => {
  const login = new EmailLogin({ pool: {}, delivery: () => {}, key: 'ab'.repeat(32) });
  for (const invalid of ['trial_at_old', 'dev-token-alice', '', 'email_at_fake']) {
    assert.equal(await login.resolveAccessToken(invalid), null);
    await assert.rejects(login.refresh({ refresh_token: invalid }), { code: 'EMAIL_SESSION_INVALID' });
  }
});

test('public email accounts cannot claim invitation-only media, realtime or payment privileges', async (t) => {
  const { createApp } = require('../src/app');
  const { DevelopmentStore } = require('../src/domain/store');
  const { credentialHash } = require('../src/domain/trial-invite-auth');
  const fresh = 'email_at_' + 'a'.repeat(43);
  const migrated = 'email_at_' + 'b'.repeat(43);
  const store = new DevelopmentStore();
  // SQL resolution is integration-tested separately; these rows exercise the HTTP entitlement policy.
  store.pool = {
    async query(sql, [hash]) {
      assert.match(sql, /has_trial_access/);
      const inherited = hash.equals(credentialHash(migrated));
      return {
        rows: [{ account_id: inherited ? 'acct_dev_bob' : 'acct_dev_alice', has_trial_access: inherited }]
      };
    }
  };
  const server = createApp({
    store,
    emailAuthEnabled: true,
    emailAuthKey: 'ab'.repeat(32),
    emailDelivery: async () => {},
    realtimeCallEnabled: true,
    realtimeProvider: {},
    textModerator: async () => ({})
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  async function request(token, path, method = 'GET') {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/v1/' + path, {
      method,
      headers: { authorization: 'Bearer ' + token, 'idempotency-key': 'test-email-' + path }
    });
    return { status: response.status, data: await response.json() };
  }
  for (const token of [fresh, migrated]) {
    const inherited = token === migrated;
    assert.equal((await request(token, 'trial-access')).data.realtime_call.enabled, inherited);
    const subscription = await request(token, 'subscriptions/current');
    assert.equal(subscription.status, 200);
    assert.equal(subscription.data.trial.state === 'CLOSED_TRIAL', inherited);
    const entitlements = await request(token, 'entitlements');
    assert.equal(entitlements.status, 200);
    assert.ok(entitlements.data.entitlements.length > 0);
    assert.ok(
      entitlements.data.entitlements.every(
        (item) => (item.quota_policy === 'CLOSED_TRIAL_FULL_ACCESS') === inherited
      )
    );
    assert.equal((await request(token, 'checkout-sessions', 'POST')).status, 403);
    assert.equal((await request(token, 'auth/trial-sessions', 'POST')).status, 404);
  }
  store.characters.set('character', {
    character_id: 'character',
    account_id: 'acct_dev_alice',
    status: 'ACTIVE'
  });
  store.conversations.set('conversation', {
    conversation_id: 'conversation',
    character_id: 'character',
    account_id: 'acct_dev_alice',
    status: 'OPEN'
  });
  assert.equal(
    (await request(fresh, 'conversations/conversation/realtime-calls', 'POST')).data.error.code,
    'REALTIME_TRIAL_ONLY'
  );
  assert.equal((await request('dev-alice-token', 'usage/daily')).status, 401);
});
