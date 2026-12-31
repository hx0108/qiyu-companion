'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {createCharacterMediaAttemptRepository} = require('../src/persistence/postgres-character-media-attempt');

test('CAS transitions require account and only claim pending attempts', async () => {
  const calls = [];
  const repo = createCharacterMediaAttemptRepository({query: async (sql, args) => {calls.push({sql,args}); return {rows: []};}}, 'account-a');
  assert.equal(await repo.claimPending('attempt-a'), null);
  assert.deepEqual(calls[0].args, ['attempt-a','PENDING','DISPATCHED',null,'account-a']);
  assert.match(calls[0].sql, /account_id=\$5/);
  assert.throws(() => createCharacterMediaAttemptRepository({}, null), /ACCOUNT_REQUIRED/);
});

test('creation requires an explicit object version and binds the account', async () => {
  const calls = [];
  const repo = createCharacterMediaAttemptRepository({query: async (sql, args) => {calls.push({sql,args}); return {rows: []};}}, 'account-a');
  await assert.rejects(repo.createPending({attemptId:'a',objectIdentity:'object',objectVersion:''}), /MEDIA_ATTEMPT_IDENTITY_REQUIRED/);
  assert.equal(calls.length, 0);
  assert.equal(await repo.createPending({attemptId:'a',objectIdentity:'object',objectVersion:'v1'}), null);
  assert.deepEqual(calls[0].args, ['a','account-a','object','v1']);
  assert.match(calls[0].sql, /ON CONFLICT \(account_id, object_identity, object_version\) DO NOTHING/);
});
