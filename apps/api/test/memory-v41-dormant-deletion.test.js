'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { session } = require('./support/memory-v41-session');
const scope = require('../src/domain/memory-v41-scope');
const { replayIntoStore } = require('../scripts/run-deletion-ledger-replay');

async function pair(t) {
  const s = await session(t);
  await s.enroll(['Q2']);
  const chats = [s.first, await s.open()];
  for (const c of chats) await s.send('我喜欢喝咖啡',c);
  const card = (await s.api('memory-recall')).assets[0];
  assert.ok(card);
  process.env.QIYU_MEMORY_V41_MODE='off';
  assert.equal(scope.dormant(s.store,s.accountId),true);
  return {s,chats,card};
}

for (const index of [0,1]) {
  test('T23 dormant deletion keeps the independent proof after removing the '+(index?'current':'backup')+' chat',async t=>{
    const {s,chats,card}=await pair(t);
    const path='conversations/'+chats[index].conversation_id;
    const preview=await s.api(path+'/deletion-impact');
    assert.equal(preview.affected.assets,0);
    await s.api(path,{impact_version:preview.impact_version},'DELETE');
    assert.equal(scope.state(s.store,s.accountId),null);
    assert.deepEqual((await s.api('memory-recall')).assets,[]);
    process.env.QIYU_MEMORY_V41_MODE='isolated';
    assert.deepEqual((await s.api('memory-recall')).assets.map(a=>a.asset_id),[card.asset_id]);
    await s.api('conversations/'+chats[1-index].conversation_id,undefined,'DELETE');
    assert.deepEqual((await s.api('memory-recall')).assets,[]);
  });
}

test('T78 offline replay without a rollout plan rotates the source and never unlocks normal reads',async t=>{
  const {s,chats,card}=await pair(t);
  const ledgerJobs=[{account_id:s.accountId,deletion_job_id:'synthetic-replay',state:'COMPLETED',
    scope:'CONVERSATION',conversation_id:chats[1].conversation_id}];
  const targetStore={withAccountTransaction:async(id,run)=>{
    assert.equal(id,s.accountId);
    return run(s.store);
  }};
  for (let i=0;i<2;i++) {
    const result=await replayIntoStore({targetStore,ledgerJobs,apply:true});
    assert.deepEqual(result.skipped,[]);
    assert.equal(scope.readableAsset(s.store,s.store.assets.get(card.asset_id)),false);
  }
  process.env.QIYU_MEMORY_V41_MODE='isolated';
  assert.deepEqual((await s.api('memory-recall')).assets.map(a=>a.asset_id),[card.asset_id]);
});

test('T78 account cleanup removes dormant proofs and grants while retaining a closed scope',async t=>{
  const {s}=await pair(t);
  const {registerAccountDeletionTargets,runAccountDeletionCleanup}=require('../src/domain/deletion-orchestration');
  const account=s.store.accounts.get(s.accountId);
  account.account_status='CLOSING';
  const job={deletion_job_id:'synthetic-cleanup',scope:'ACCOUNT',account_id:s.accountId,state:'ONLINE_DISABLED'};
  s.store.deletionJobs.set(job.deletion_job_id,job);
  registerAccountDeletionTargets(s.store,account,job);
  await runAccountDeletionCleanup(s.store,account,job);
  const p=s.store.memoryV41State.get(s.accountId);
  assert.equal(job.state,'COMPLETED');
  assert.equal(p.evidence.size,0);
  assert.deepEqual(p.categories,[]);
  assert.equal(p.paused,true);
  assert.equal(p.notice,undefined);
});

test('a guarded PG deletion fails closed if a full account scope cannot be confirmed',async t=>{
  const {s,chats}=await pair(t);
  const adapter=require('../src/persistence/postgres-memory-v41');
  const {deleteMemory}=require('../src/domain/memory-deletion');
  const id=chats[1].conversation_id;
  const account=s.store.accounts.get(s.accountId);
  s.store.accountId=s.accountId;
  s.store.memoryV41GuardedId=s.accountId;
  s.store.memoryV41State.delete(s.accountId);
  s.store.client={query:async query=>{
    assert.deepEqual(query.values,[s.accountId]);
    return {rows:[]};
  }};
  await assert.rejects(adapter.load(s.store,null,{forDeletion:true}),{code:'MEMORY_CONTEXT_CHANGED'});
  assert.throws(()=>deleteMemory({store:s.store,account,scope:'CONVERSATION',id}),{code:'MEMORY_SCOPE_UNAVAILABLE'});
  assert.notEqual(s.store.conversations.get(id).status,'DELETED');
  assert.equal(s.store.deletionJobs.size,0);
});

test('T23 dormant maintenance cannot use a backup from a withdrawn permission generation',async t=>{
  const {s,chats}=await pair(t);
  process.env.QIYU_MEMORY_V41_MODE='isolated';
  await s.enroll(['Q1']);
  await s.enroll(['Q1','Q2']);
  process.env.QIYU_MEMORY_V41_MODE='off';
  const path='conversations/'+chats[1].conversation_id;
  const preview=await s.api(path+'/deletion-impact');
  assert.equal(preview.affected.assets,1);
  await s.api(path,{impact_version:preview.impact_version},'DELETE');
  process.env.QIYU_MEMORY_V41_MODE='isolated';
  assert.deepEqual((await s.api('memory-recall')).assets,[]);
});
