'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {session}=require('./support/memory-v41-session');
const scope=require('../src/domain/memory-v41-scope');
const {mergeRecoveryControls,recoverMemoryV41}=require('../src/persistence/postgres-memory-v41-recovery');

async function backup(t) {
  const s=await session(t);
  await s.enroll(['Q1','Q2','Q7']);
  const turn=await s.send('我喜欢喝咖啡');
  const id=s.accountId;
  const restored=structuredClone(s.store);
  const p=restored.memoryV41State.get(id);
  const now=s.store.memoryV41State.get(id);
  const card=[...restored.assets.values()].find(row=>row.value?.object==='咖啡');
  return {s,id,turn,restored,p,now,card};
}

test('T78 control-only recovery keeps pauses, temporary chat, active restrictions and old barriers without any deletion job',async t=>{
  const {s,id,restored,p,now,card}=await backup(t);
  const controls=require('../src/domain/memory-v41-controls');
  const c=s.first.conversation_id;
  scope.setMode(s.store,s.store.accounts.get(id),s.first,{mode:'TEMPORARY',expected_version:0});
  controls.add(now,card.character_id,'NO_PROMPT',card);
  controls.add(p,card.character_id,'SUPPRESS',card);
  p.notice={token:'old'};
  p.clearPreview={token:'stale'};
  now.paused=true;
  const before=structuredClone(now);
  assert.equal(s.store.deletionJobs.size,0);
  mergeRecoveryControls(s.store,restored,id);
  assert.equal(p.paused,true);
  assert.equal(p.modes.get(c).mode,'TEMPORARY');
  assert.deepEqual([...p.controls.values()].map(x=>x.kind).sort(),['NO_PROMPT','SUPPRESS']);
  assert.equal(p.notice,undefined);
  assert.equal(p.clearPreview,undefined);
  assert.deepEqual(now,before);
  const merged=structuredClone(p);
  mergeRecoveryControls(s.store,restored,id);
  assert.deepEqual(p,merged);
});

test('T78 a revoked and regranted category cannot use an earlier proof or raw interval',async t=>{
  const {s,id,restored,p,card,turn}=await backup(t);
  await s.enroll(['Q1']);
  await s.enroll(['Q1','Q2','Q7']);
  mergeRecoveryControls(s.store,restored,id);
  assert.deepEqual(p.categories,['Q1']);
  assert.deepEqual(p.categoryGrants,{Q1:1});
  assert.equal(scope.readableAsset(restored,card),false);
  assert.equal(scope.sameInterval(restored.messages.get(turn.user_message.message_id),scope.snapshot(
    restored,restored.accounts.get(id),s.first)),false);
  scope.setPreference(restored,restored.accounts.get(id),{enabled:true,scope_version:'v4.1',categories:['Q2'],
    scope_token:scope.preference(restored,restored.accounts.get(id),true).scope_token,
    expected_version:restored.accounts.get(id).automatic_memory_preference_version});
  assert.equal(scope.readableAsset(restored,card),false);
});

test('T78 a missing current scope, account or role cannot certify recovery',async t=>{
  const {s,id,restored,card}=await backup(t);
  for (const [collection,key] of [['memoryV41State',id],['accounts',id],['characters',card.character_id]]) {
    const current=structuredClone(s.store);
    current[collection].delete(key);
    assert.throws(()=>mergeRecoveryControls(current,restored,id),/RECOVERY_/);
  }
});

test('T78 a post-backup correction without a deletion job cannot replay the stale positive',async t=>{
  const {s,id,restored}=await backup(t);
  await s.send('我不喜欢喝咖啡了');
  assert.equal(s.store.deletionJobs.size,0);
  assert.throws(()=>mergeRecoveryControls(s.store,restored,id),/RECOVERY_PROOF_CHANGED/);
});

for (const status of ['REJECTED','MISSING','SOURCE_REVOKED']) test('T78 pending candidate cannot be confirmed after recovery from '+status,async t=>{
  const {s,id,card}=await backup(t);
  const turn=await s.send('我来聊聊');
  const restored=structuredClone(s.store);
  const candidate={candidate_id:'old',account_id:id,character_id:card.character_id,source_message_id:turn.user_message.message_id,
    state:'CANDIDATE',version:1,display_text:'synthetic',normalized_value:{object:'synthetic'}};
  restored.candidates.set('old',candidate);
  if(status==='REJECTED')s.store.candidates.set('old',{...candidate,state:status});
  if(status==='SOURCE_REVOKED') {
    s.store.candidates.set('old',{...candidate});
    s.store.messages.get(candidate.source_message_id).memory_revoked_at=new Date().toISOString();
  }
  mergeRecoveryControls(s.store,restored,id);
  assert.equal(candidate.state,'DELETED');
  assert.equal(candidate.display_text,'');
  assert.ok(restored.messages.get(candidate.source_message_id).memory_revoked_at);
});

test('T78 candidate withdrawal blocks shared raw text without destroying a permitted independent fact',async t=>{
  const {s,id,restored,turn,card}=await backup(t);
  restored.candidates.set('shared',{candidate_id:'shared',account_id:id,character_id:card.character_id,
    source_message_id:turn.user_message.message_id,state:'CANDIDATE',version:1});
  mergeRecoveryControls(s.store,restored,id);
  assert.equal(restored.messages.get(turn.user_message.message_id).memory_turn.context_blocked,true);
  assert.equal(scope.readableAsset(restored,card),true);
});

test('T78 no default connection, reversed databases, same database and mismatched pairs fail before connecting',async()=>{
  const store=(name,host='127.0.0.1')=>({pool:{options:{database:name,host,port:23456},connect:()=>assert.fail('must not connect')}});
  const src=store('qiyu_v41_123456abcdef_test'), dst=store('qiyu_v41_restore_123456abcdef_test');
  for (const [source,target,offline] of [[src,dst,false],[dst,src,true],[src,src,true],
    [src,store('qiyu_v41_restore_123456abcdee_test'),true],[store('qiyu_v41_123456abcdef_test','::1'),dst,true]]) {
    await assert.rejects(recoverMemoryV41({source,target,offline}),/RECOVERY_/);
  }
});
