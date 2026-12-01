'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { dispatchRecordedMediaVersion } = require('../src/domain/character-media-recorded-delete');
test('recorded scoped version is passed to the persistent attempt and delete provider', async () => {
 let claim, args, receipt;
 const client = { query: async (_sql, values) => { assert.deepEqual(values, ['a','c','m']); return { rows: [{ object_key: 'key', object_version: 'v1' }] }; } };
 const repository = { createPending: async x => (claim=x, {attempt_id:x.attemptId}), claimPending: async id => ({attempt_id:id, state:'DISPATCHED',object_identity:claim.objectIdentity,object_version:claim.objectVersion}), markCompleted: async (_id, r) => (receipt=r,true) };
 const result = await dispatchRecordedMediaVersion({ client, repository, provider: { deleteVersion: async (...x) => (args=x,'request-1') }, accountId:'a',characterId:'c',assetId:'m' });
 assert.deepEqual(args,['key','v1']); assert.equal(receipt,'request-1'); assert.equal(result.status,'COMPLETED');
});
test('missing version cannot dispatch or fabricate a deletion', async () => {
 await assert.rejects(() => dispatchRecordedMediaVersion({ client:{query:async()=>({rows:[{object_key:'key'}]})}, repository:{}, provider:{}, accountId:'a',characterId:'c',assetId:'m' }), /VERSION_UNAVAILABLE/);
});
