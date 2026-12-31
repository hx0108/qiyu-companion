'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { DevelopmentStore } = require('../src/domain/store');
const { parseDevFlags } = require('../src/development/dev-flags');
const { confirmLifeEventFromCandidate, reviseLifeEvent } = require('../src/domain/life-event-service');
const { validateFollowupGrantRequest } = require('../src/domain/followup-schema');
const { grantFollowup, evaluateFollowupPublish } = require('../src/domain/followup-service');
const { runNextFollowupJob } = require('../src/domain/followup-worker');

const now = new Date('2026-09-09T11:00:00Z');
const due = new Date('2026-09-10T12:00:00Z');
function setup() {
  const store = new DevelopmentStore();
  const account = store.account('acct_dev_alice');
  account.required_notice.state = 'DISPLAYED';
  store.noticeFor(account.account_id).displayed_at = now.toISOString();
  account.age_status = 'AGE_PASS';
  account.proactive_preferences = { enabled: true, timezone_offset_minutes: 0 };
  store.characters.set('c', { account_id: account.account_id, character_id: 'c', status: 'ACTIVE', version: 1 });
  const { event } = confirmLifeEventFromCandidate({ store, account, now, candidate: {
    character_id: 'c', account_id: account.account_id, candidate_id: 'candidate',
    normalized_value: { life_event: { domain: 'REAL_LIFE', title: '旧书店见面', scheduled_at: due.toISOString(),
      event_kind: 'OTHER', timezone: 'Asia/Shanghai' } }
  } });
  const { value } = validateFollowupGrantRequest({ followup_kind: 'BEFORE_EVENT' }, { event, now });
  const { job, grant } = grantFollowup({ store, account, event, validated: value, now });
  return { store, account, event, job, grant };
}

test('T17 PATCH holds pending reminders before confirmation and retires grants only after confirmation', async t => {
  const { store, event, job, grant } = setup();
  const app = createApp({ store, devFlags: parseDevFlags({ QIYU_DEV_FLAGS: 'LIFE_EVENTS,FOLLOWUP_DISPATCH' }) });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { app.closeAllConnections(); app.close(resolve); }));
  const url = 'http://127.0.0.1:' + app.address().port + '/api/v1/life-events/' + event.event_id;
  const patch = (key, body) => fetch(url, { method: 'PATCH', headers: { authorization: 'Bearer dev-alice-token',
    'content-type': 'application/json', 'idempotency-key': key }, body: JSON.stringify(body) });
  const pending = await patch('pending', { expected_version: 1, domain: 'FICTIONAL_SHARED' });
  const error = (await pending.json()).error;
  assert.equal(pending.status, 400, JSON.stringify(error));
  assert.equal(error.code, 'VALIDATION_ERROR');
  assert.ok(error.details.missing_fields.includes('domain_change_confirmed'));
  assert.equal(event.domain, 'REAL_LIFE');
  assert.equal(event.version, 1);
  assert.equal(store.followupJobs.get(job.job_id).state, 'CANCELLED');
  assert.equal(store.followupGrants.get(grant.grant_id).state, 'ACTIVE');
  assert.equal((await runNextFollowupJob({ store, now: due })).state, 'IDLE');
  const confirmed = await patch('confirm', { expected_version: 1, domain: 'FICTIONAL_SHARED', domain_change_confirmed: true });
  assert.equal(confirmed.status, 200);
  assert.equal((await confirmed.json()).followup_invalidated.grants_revoked, 1);
  assert.equal(event.domain, 'FICTIONAL_SHARED');
  assert.equal(store.followupGrants.get(grant.grant_id).state, 'REVOKED');
  assert.equal(validateFollowupGrantRequest({ followup_kind: 'BEFORE_EVENT' }, { event, now }).ok, false);
  const restored = await patch('restore', { expected_version: 2, domain: 'REAL_LIFE', domain_change_confirmed: true });
  assert.equal(restored.status, 200);
  assert.equal(event.domain, 'REAL_LIFE');
  assert.equal([...store.followupGrants.values()].filter(row => row.state === 'ACTIVE').length, 0);
  assert.equal(store.proactiveMessages.size, 0);
});

test('T17 fictional legacy retries stop before composition and publication', async () => {
  const { store, event, job, grant, account } = setup();
  event.domain = 'FICTIONAL_SHARED';
  assert.equal(evaluateFollowupPublish({ job, grant, event, account, now: due }).action, 'CANCEL');
  let calls = 0;
  const result = await runNextFollowupJob({ store, now: due, composer: async () => { calls++; return { text: '出门吧' }; } });
  assert.equal(result.state, 'CANCELLED');
  assert.equal(calls, 0);
  assert.equal(store.proactiveMessages.size, 0);
});

test('T17 a request during composition invalidates the lease before quota and references', async () => {
  const { store, event, account } = setup();
  const result = await runNextFollowupJob({ store, now: due, composer: async () => {
    assert.throws(() => reviseLifeEvent({ store, account, event, patch: { domain: 'FICTIONAL_SHARED' }, expectedVersion: 1 }), /显式确认/);
    return { text: '出门吧' };
  } });
  assert.ok(['SUPERSEDED', 'CANCELLED'].includes(result.state));
  assert.equal(store.messages.size, 0);
  assert.equal(store.proactiveMessages.size, 0);
  assert.equal(store.proactiveDailySlots.size, 0);
  assert.equal(store.messageMemoryRefs.size, 0);
});
