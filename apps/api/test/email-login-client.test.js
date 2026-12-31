'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const vm = require('node:vm');
const source = readFileSync(resolve(__dirname, '../../web/app.js'), 'utf8');

function load({ legacy = false, status = 'AGE_UNVERIFIED', fail = false } = {}) {
  const requests = [];
  const state = { trialAccess: {authentication: 'email-otp'}, trialSession: legacy ? { refresh_token: 'trial_rt_fixture' } : null,
    emailLogin: { email: '', challengeId: null, error: '' }, age: { status, reason_codes: [] } };
  const context = vm.createContext({state, AGE_STATUS_LABELS: {}, AGE_REASON_LABELS: {}, ageStatus: () => status, uuid: () => 'test-key',
    setBusy: busy => { state.busy = busy; }, bootstrap: async () => {}, prototypeIcon: () => '', prototypeShell: markup => markup, escapeHtml: String,
    saveTrialSession: async tokens => { state.trialSession = tokens; }, refreshAge: async () => {}, isAgePass: () => false,
    api: async (path, options) => {
      requests.push({path, body: JSON.parse(JSON.stringify(options.body))});
      if (fail && path.endsWith('email-sessions')) throw Error('本次绑定未成功');
      return path.endsWith('challenges') ? {challenge_id: 'challenge-1'} : {tokens: {refresh_token: 'email_rt_fixture'}};
    }});
  for (const [a, b] of [['function emailLoginEnabled()', 'async function submitTrialLogin('], ['function legacyLoginToken()', 'function logoutTrial()'],
    ['function renderEmailLogin()', '\n}'], ['async function submitAge(', 'async function requestAgeAppeal()'], ['function renderAge()', 'function personaFields(']]) {
    const fragment = source.slice(source.indexOf(a), source.indexOf(b, source.indexOf(a)));
    vm.runInContext(b === '\n}' ? fragment + '\n}' : fragment, context);
  }
  return {context, requests, state};
}

const form = { elements: { email: {value: 'adult@example.test'}, code: {value: '012345'} } };

test('email registration requests a challenge before entering a one-time code and accepts the returned session', async () => {
  const {context, requests, state} = load();
  assert.doesNotMatch(context.renderEmailLogin(), /name="invite_code"|name="code"/);
  await context.submitEmailLogin(form);
  assert.match(context.renderEmailLogin(), /autocomplete="one-time-code"/);
  await context.submitEmailLogin(form, true);
  await context.submitEmailLogin(form);
  assert.deepEqual(requests.map(r => r.path), ['/auth/email-challenges','/auth/email-challenges','/auth/email-sessions']);
  assert.deepEqual(requests[2].body, {email: 'adult@example.test', challenge_id: 'challenge-1', code: '012345'});
  assert.equal(state.trialSession.refresh_token, 'email_rt_fixture');
});

test('existing invited device binds the original session and can retry a failed binding', async () => {
  const {context, requests, state} = load({legacy: true, fail: true});
  assert.match(context.renderEmailLogin(), /绑定邮箱/);
  await context.submitEmailLogin(form);
  await context.submitEmailLogin(form);
  assert.equal(requests[1].body.legacy_refresh_token, 'trial_rt_fixture');
  assert.equal(state.trialSession.refresh_token, 'trial_rt_fixture');
  assert.match(context.renderEmailLogin(), /本次绑定未成功/);
});

test('email accounts make one explicit age declaration without birthday and restricted accounts see the appeal entry', async () => {
  for (const adult of [true,false]) {
    const {context, requests} = load();
    assert.match(context.renderAge(), /name="adult"/);
    assert.doesNotMatch(context.renderAge(), /bday|birth_date|adult_confirmed|\bchecked\b/);
    await context.submitAge({elements:{adult:{value:''}}});
    assert.equal(requests.length,0);
    await context.submitAge({elements:{adult:{value:String(adult)}}});
    assert.deepEqual(requests[0].body, {adult});
  }
  for (const status of ['AGE_REVIEW', 'AGE_DENIED_MINOR']) {
    const html = load({status}).context.renderAge();
    assert.match(html, /request-age-appeal/);
    assert.doesNotMatch(html, /name="birth_date"/);
  }
});
