'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {resolve} = require('node:path');
const {PostgresConversationSummaryRepository} = require('../src/persistence/postgres-conversation-summary-repository');
const {hasPersistedScope} = require('../src/persistence/memory-scope-exists');
const read = file => readFileSync(resolve(__dirname,'../../..',file),'utf8');
const migration = '145_memory_v41.sql';
const worker = 'qiyu_conversation_summary_worker';
const job = {job_id:'synthetic-job',account_id:'synthetic-account'};

test('C3 feedback accepts only the original complaints and independent PRAISE across OpenAPI, handler and 145',()=>{
  const api=read('contracts/openapi.yaml').split('/api/v1/messages/{messageId}/feedback:')[1].split('\n  /api/')[0];
  const tokens=s=>s.match(/[A-Z][A-Z_]+/g).sort();
  const prior=read('infra/postgres/migrations/020_development_conversation_pause_feedback.sql');
  const expected=[...tokens(prior.match(/CHECK \(type IN \(([^)]+)/)[1]),'PRAISE'].sort();
  assert.deepEqual(tokens(api.match(/type: \{ type: string, enum: \[([^\]]+)/)[1]),expected);
  assert.match(api,/SKILL/);
  assert.match(api,/Q8/);
  assert.deepEqual(tokens(read('apps/api/src/app.js').match(/const FEEDBACK_TYPES = new Set\(\[([^\]]+)/)[1]),expected);
  const sql=read('infra/postgres/migrations/'+migration);
  assert.deepEqual(tokens(sql.match(/ADD CONSTRAINT message_feedback_type_check\s+CHECK \(type IN \(([^)]+)/)[1]),expected);
});

test('C4 all schema changes live in one numbered extension after 144, disposable probes cannot install a fork',()=>{
  const sql=read('infra/postgres/migrations/'+migration);
  assert.match(sql,/144_role_creation\.sql/);
  assert.match(sql,/INSERT INTO (?:public\.)?schema_migrations\s*\(migration_id\) VALUES\s*\('145_memory_v41\.sql'\);\s*COMMIT;\s*$/);
  const check=read('development/memory-v41/candidate.sql');
  assert.doesNotMatch(check,/\b(?:CREATE|ALTER|DROP)\s+(?:TABLE|FUNCTION|TRIGGER|POLICY)/i);
  assert.match(check,/145_memory_v41\.sql/);
  const verify=read('development/memory-v41/verify-migration.sql');
  assert.match(verify,/qiyu_v41_/);
  assert.match(verify,/ROLLBACK;\s*$/);
});

function repository(meta,allowed) {
  const calls=[];
  const client={release(){},async query(q,values){
    calls.push([q,values]);
    if(q.includes('to_regclass'))return {rows:meta?[meta]:[]};
    if(q.includes('WITH next_job'))return {rows:[]};
    if(q.includes('app.v41_legacy_summary_allowed('))return {rows:[{allowed}]};
    return {rows:[]};
  }};
  return {calls,client,repo:new PostgresConversationSummaryRepository({pool:{connect:async()=>client}})};
}

test('C4 only the dedicated job/account probe may permit dispatch, never a raw scope read or foreign job',async()=>{
  for(const [meta,reply,want] of [[null,null,true],[{role:worker},true,false],
    [{role:worker,summary_guard:true},true,true],[{role:worker,summary_guard:true},false,false],
    [{role:worker,summary_guard:true},undefined,false],[{role:'unknown',summary_guard:true},true,false]]) {
    const {calls,client,repo}=repository(meta,reply);
    assert.equal(await repo.legacyDispatchAllowed(job),want);
    const query=calls.find(([q])=>q.startsWith('SELECT app.v41_legacy_summary_allowed('));
    if(meta?.role===worker && meta.summary_guard) assert.deepEqual(query?.[1],[job.job_id,job.account_id]);
    else assert.equal(query,undefined);
    assert.equal(calls.some(([q])=>/FROM public\.memory_v41_scope|SET LOCAL ROLE qiyu_app|set_config/i.test(q)),false);
    if(meta)assert.equal(await hasPersistedScope(client,job.account_id),true);
  }
});

test('C4 unscoped queue claims filter each row after 145, keep old SQL before upgrade and stop on missing authority',async()=>{
  for(const [meta,want] of [[null,'old'],[{role:worker},'stop'],[{role:worker,summary_guard:true},'filtered'],
    [{role:'other',summary_guard:true},'stop']]) {
    const {calls,repo}=repository(meta);
    await repo.claimNext();
    const claim=calls.find(([q])=>q.includes('WITH next_job'))?.[0];
    if(want==='stop')assert.equal(claim,undefined);
    if(want==='old')assert.ok(claim && !claim.includes('v41_legacy_summary_allowed'));
    if(want==='filtered')assert.match(claim??'',/app\.v41_legacy_summary_allowed\(job_id,\s*account_id\)[\s\S]+FOR UPDATE SKIP LOCKED/);
  }
});

test('C4 Q3 progress keeps both source versions after blocking the old raw turn, never rebases prior or withdrawn proof',async t=>{
  const {session}=require('./support/memory-v41-session');
  const {finishMessage}=require('../src/persistence/postgres-memory-v41');
  const scope=require('../src/domain/memory-v41-scope');
  const s=await session(t);
  await s.enroll();
  const store=s.store;
  store.account(s.accountId).memory_timezone_offset_minutes=480;
  const start=await s.send('我下周一星云一面');
  const id=start.user_message.message_id;
  const original=store.messages.get(id);
  original.source_version='1';
  const before=structuredClone(original);
  store.memoryV41Before=structuredClone(scope.state(store,s.accountId));
  await s.send('面完了，还没消息');
  const item=store.messages.get(id);
  assert.equal(item.memory_turn.context_blocked,true);
  const p=scope.state(store,s.accountId);
  const next=[...store.assets.values()].find(a=>a.state==='ACTIVE' && a.value.event?.progress==='RESULT_PENDING');
  const prior=[...store.assets.values()].find(a=>a.state==='SUPERSEDED' && a.value.event?.progress==='SCHEDULED');
  const proof=p.evidence.get(next.asset_id);
  assert.equal(proof.sources.length,2);
  assert.equal(proof.sources[1].id,id);
  assert.equal(prior.superseded_by,next.asset_id);
  store.accountId=s.accountId;
  store.memoryV41Loaded=true;
  store.client={query:async(sql,args)=>{
    assert.match(sql,/version=\$5.*memory_revoked_at IS NULL RETURNING version/);
    assert.equal(args[4],'1');
    return {rows:[{version:'2'}]};
  }};
  for(const changed of [{...item,memory_refused:true},{...item,text:'无关修订'}]){
    await finishMessage(store,changed,before);
    assert.equal(proof.sources[1].version,'1');
  }
  await finishMessage(store,item,before);
  assert.equal(proof.sources[1].version,'2');
  assert.equal(proof.sources[0].version,'1');
  assert.equal(p.evidence.get(prior.asset_id).sources[0].version,'1');
  item.source_version='2';
  assert.equal(scope.eligibleTyped(store,next),true);
});

test('C4 Q3 reloaded admission permits only the captured context-only source version and its own replacement',async t=>{
  const {session}=require('./support/memory-v41-session');
  const {finishMessage,load}=require('../src/persistence/postgres-memory-v41');
  const scope=require('../src/domain/memory-v41-scope');
  const {admitMemoryTurn}=require('../src/domain/memory-turn');
  const {prepareTurn}=require('../src/domain/memory-v41-write');
  const {progressFact}=require('../src/domain/memory-v41-progress');
  const s=await session(t);
  await s.enroll();
  const {store,accountId}=s,account=store.account(accountId);
  account.memory_timezone_offset_minutes=480;
  const start=await s.send('我下周一星云一面');
  const id=start.user_message.message_id;
  const original=store.messages.get(id);
  original.source_version='1';
  const before=structuredClone(original), p=scope.state(store,accountId);
  const prior=[...store.assets.values()].find(a=>a.value.event?.progress==='SCHEDULED');
  const c=store.conversations.get(original.conversation_id), stamp=admitMemoryTurn(account);
  const text='面完了，还没消息';
  store.memoryV41Before=structuredClone(p);
  prepareTurn(store,account,c,text,stamp);
  assert.equal(prior.state,'SUPERSEDED');
  assert.equal(original.memory_turn.context_blocked,true);
  assert.equal(p.evidence.get(prior.asset_id).stopped,'CHANGED');
  const replacement=stamp.v41.replaced;
  store.accountId=accountId;
  store.memoryV41Loaded=true;
  store.client={query:async(sql,args)=>{
    assert.match(sql,/version=\$5.*memory_revoked_at IS NULL RETURNING version/);
    assert.equal(args[4],'1');
    return {rows:[{version:'7'}]};
  }};
  await finishMessage(store,original,before);
  const proof=structuredClone(p.evidence.get(prior.asset_id));
  assert.equal(proof.sources[0].version,'1');
  const saved=structuredClone({...original,source_version:'7'});
  store.messages.set(id,saved);
  store.memoryV41State.clear();
  store.client={query:async()=>({rows:[
    {kind:'scope',payload:{grant_version:p.grant,revision:p.revision,boundary:p.boundary,categories:p.categories,
      category_grants:p.categoryGrants,paused:p.paused,lock_version:2}},
    {kind:'evidence',id:prior.asset_id,character_id:c.character_id,payload:proof}
  ]})};
  await load(store,c.conversation_id);
  const current={message_id:'progress',conversation_id:c.conversation_id,memory_turn:stamp};
  const check=(targets=replacement)=>progressFact(store,account,c,text,current,targets);
  assert.equal(check()?.root,saved);
  assert.equal(check([]),undefined);
  assert.equal(check([{asset_id:prior.asset_id,key:'other'}]),undefined);
  assert.equal(check([{asset_id:'another',key:prior.value.fact_key}]),undefined);
  const state=scope.state(store,accountId);
  assert.equal(scope.eligibleTyped(store,prior),false);
  state.paused=true;
  assert.equal(check(),undefined);
  state.paused=false;
  state.revision++;
  assert.equal(check(),undefined);
  state.revision--;
  state.modes.set(c.conversation_id,{mode:'TEMPORARY',version:1});
  assert.equal(check(),undefined);
  state.modes.delete(c.conversation_id);
  const receipt=proof.stopped;
  for(const invalid of ['CHANGED',{...receipt,reason:'WITHDRAWN'},{...receipt,context_version:'6'},
    {...receipt,revision:receipt.revision+1}]){
    proof.stopped=invalid;
    assert.equal(check(),undefined);
  }
  proof.stopped=receipt;
  assert.equal(check()?.root,saved);
  for(const change of [{source_version:'8'},{memory_revoked_at:'withdrawn'},{memory_refused:true},
    {memory_turn:{...saved.memory_turn,context_blocked:false}},{conversation_id:'other'}]){
    store.messages.set(id,{...saved,...change});
    assert.equal(check(),undefined);
  }
  store.messages.set(id,saved);
  state.categoryGrants.Q3=2;
  assert.equal(check(),undefined);
  state.categoryGrants.Q3=1;
  prior.superseded_by='already-used';
  assert.equal(check(),undefined);
});
