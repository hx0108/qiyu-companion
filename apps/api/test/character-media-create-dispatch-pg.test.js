'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {Pool} = require('pg');
const {createCharacterMediaAttemptRepository} = require('../src/persistence/postgres-character-media-attempt');
const {dispatchCharacterMediaDelete} = require('../src/domain/character-media-delete-coordinator');
const url = process.env.QIYU_MEDIA_CAS_SYNTHETIC_URL;
test('created attempt is dispatched only once and uncertain failure is retained', {skip: !url}, async () => {
 const pool = new Pool({connectionString:url});
 const account=randomUUID(), id=randomUUID(), object=`synthetic-${randomUUID()}`;
 try {
  const repository=createCharacterMediaAttemptRepository(pool,account);
  assert.ok(await repository.createPending({attemptId:id,objectIdentity:object,objectVersion:'synthetic-v1'}));
  assert.equal(await repository.createPending({attemptId:randomUUID(),objectIdentity:object,objectVersion:'synthetic-v1'}),null);
  let calls=0;
  const provider={deleteVersion:async()=>{calls++;throw new Error('synthetic unknown');}};
  const results=await Promise.all([1,2].map(()=>dispatchCharacterMediaDelete({repository,provider,attemptId:id})));
  assert.equal(calls,1);
  assert.deepEqual(results.map(x=>x.status).sort(),['NEEDS_RECONCILIATION','NOT_CLAIMED']);
  assert.equal((await pool.query('SELECT state FROM character_media_delete_attempt WHERE attempt_id=$1',[id])).rows[0].state,'NEEDS_RECONCILIATION');
  assert.equal((await dispatchCharacterMediaDelete({repository,provider,attemptId:id})).status,'NOT_CLAIMED');
 } finally {await pool.end();}
});
