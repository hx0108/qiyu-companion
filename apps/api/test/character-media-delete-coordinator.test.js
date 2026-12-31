'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { dispatchCharacterMediaDelete } = require('../src/domain/character-media-delete-coordinator');

test('media dispatch claims once and retains uncertainty across retries', async () => {
  let state = 'PENDING', calls = 0;
  const repository = {
    async claimPending(id) { if (state !== 'PENDING') return null; state = 'DISPATCHED'; return {state, attempt_id:id, object_identity:'object', object_version:'v1'}; },
    async markUnknown() { state = 'NEEDS_RECONCILIATION'; },
    async markCompleted() { state = 'COMPLETED'; return true; },
  };
  const provider = { async deleteVersion() { calls++; throw new Error('timeout'); } };
  assert.equal((await dispatchCharacterMediaDelete({repository,provider,attemptId:'a'})).status, 'NEEDS_RECONCILIATION');
  assert.equal((await dispatchCharacterMediaDelete({repository,provider,attemptId:'a'})).status, 'NOT_CLAIMED');
  assert.equal(calls, 1);
});

test('failed settlement leaves dispatched attempt unavailable for repeat', async () => {
  let state = 'PENDING', calls = 0;
  const repository = {
    async claimPending(id) { if (state !== 'PENDING') return null; state = 'DISPATCHED'; return {state, attempt_id:id, object_identity:'object', object_version:'v1'}; },
    async markCompleted() { throw new Error('database unavailable'); },
  };
  const provider = { async deleteVersion() { calls++; return 'receipt'; } };
  await assert.rejects(dispatchCharacterMediaDelete({repository,provider,attemptId:'a'}));
  assert.equal((await dispatchCharacterMediaDelete({repository,provider,attemptId:'a'})).status, 'NOT_CLAIMED');
  assert.equal(calls, 1);
});
