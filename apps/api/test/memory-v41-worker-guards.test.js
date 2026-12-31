'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {DevelopmentStore}=require('../src/domain/store');
const {enqueueConversationSummary,runNextConversationSummaryJob}=require('../src/domain/conversation-summary-worker');
const {ConversationSummaryWorker}=require('../src/workers/conversation-summary-worker');
const {PostgresConversationSummaryRepository}=require('../src/persistence/postgres-conversation-summary-repository');
const {enqueueLifeEventExtraction,runNextLifeEventExtractionJob}=require('../src/domain/life-event-extraction-worker');
const {enqueueAutomaticMemory,runAutomaticMemoryBatch}=require('../src/domain/automatic-memory-v2');
const {admitMemoryTurn}=require('../src/domain/memory-turn');
const {dispatchPolicy}=require('../src/domain/summary-dispatch');
const id='synthetic-worker';
const reply={text:'合成摘要',provider:'local',modelVersion:'local'};

function fixture(t) {
  const overrides={QIYU_MEMORY_V41_MODE:'off',QIYU_MEMORY_V41_ACCOUNTS:id,QIYU_AUTOMATIC_MEMORY_V2:'active',
    QIYU_AUTOMATIC_MEMORY_V2_ACCOUNTS:id,QIYU_MEMORY_SUMMARY_GENERATE:'on'};
  for(const [key,value] of Object.entries(overrides)) {
    const prior=process.env[key];
    t.after(()=>{if(prior===undefined) delete process.env[key]; else process.env[key]=prior;});
    process.env[key]=value;
  }
  const store=new DevelopmentStore({accountIds:[id]});
  const account=store.account(id);
  Object.assign(account,{automatic_memory_enabled:true,automatic_memory_preference_source:'USER',automatic_memory_preference_version:1});
  store.characters.set('r',{account_id:id,character_id:'r',version:1,status:'ACTIVE'});
  const conversation={conversation_id:'c',character_id:'r',account_id:id,status:'OPEN'};
  store.conversations.set('c',conversation);
  for(let i=0;i<30;i++) {
    for(const actor of ['USER','ASSISTANT']) {
      const message_id=(actor==='USER'?'u':'a')+i;
      store.messages.set(message_id,{message_id,conversation_id:'c',actor,ai_generated:actor==='ASSISTANT',
        created_at:new Date(1000*store.messages.size).toISOString(), text:actor==='USER'?'我喜欢喝茶':'合成回复',
        memory_turn:{...admitMemoryTurn(account),source_id:'u'+i,completed:true}});
    }
  }
  store.automaticMemoryJobs=[];
  const enable=()=>{process.env.QIYU_MEMORY_V41_MODE='isolated';};
  const persist=()=>{store.memoryV41State=new Map([[id,{paused:true}]]);};
  const guard=()=>{store.memoryV41GuardedId=id;};
  return {store,account,conversation,message:store.messages.get('u0'),enable,persist,guard};
}

test('PG 范围探测兼容无附表的旧库，缺少租户权限或证据时关闭旧处理',async()=>{
  const {hasPersistedScope}=require('../src/persistence/memory-scope-exists');
  const who={role:'qiyu_app',scoped_account:id};
  for(const [metadata,proof,expected] of [
    [null,null,false],[who,{scoped:true,present:false},false],[who,{scoped:true,present:true},true],
    [who,{scoped:false,present:false},true],[who,{},true],
    [{...who,scoped_account:'other'},null,true],[{...who,role:'qiyu_conversation_summary_worker'},null,true]
  ]) {
    let scans=0;
    const client={query:async(sql,args)=>{
      if(sql.includes('to_regclass')) return {rows:metadata?[metadata]:[]};
      scans++;
      assert.match(sql,/app.current_account_id\(\)/);
      assert.deepEqual(args,[id]);
      return {rows:[proof]};
    }};
    assert.equal(await hasPersistedScope(client,id),expected);
    assert.equal(scans,proof?1:0);
  }
  await assert.rejects(hasPersistedScope({query:async()=>{throw Error('catalog unavailable');}},id),/catalog unavailable/);
});

test('PG 已预留摘要的终稿遇到范围切换时只留调用凭证，不提交内容或重新排队',async t=>{
  fixture(t);
  for (const receiptState of ['RETURNED','INVALID']) {
    const sql=[];
    const repo=new PostgresConversationSummaryRepository({pool:{connect:async()=>({release(){},async query(q){
      sql.push(q);
      if(q.includes('to_regclass')) return {rows:[{role:'qiyu_conversation_summary_worker'}]};
      if(q.includes('UPDATE conversation_summary_dispatches')) return {rows:[{call_id:'call'}]};
      if(q.includes('UPDATE conversation_summary_jobs')) return {rows:[{job_id:'j'}]};
      return {rows:[]};
    }})}});
    const job={job_id:'j',attempt_count:1,account_id:id};
    const result=await repo.complete(job,reply,1,{call_id:'call',call_number:1,provider:'local',model_version:'local'},
      {state:receiptState},async()=>reply);
    assert.equal(result.state,'CANCELLED');
    assert.equal(sql.filter(q=>q.includes('UPDATE conversation_summary_dispatches')).length,1);
    assert.equal(sql.some(q=>q.includes('INSERT INTO conversation_summaries')||q.includes('content_ciphertext')),false);
  }
});

test('PG 自动提取认领结束后开启范围，拒绝旧批次出站',async t=>{
  const f=fixture(t);
  const job={account_id:id,message_id:f.message.message_id,preference_version:1,revocation_epoch:f.account.revocation_epoch,attempts:1,mode:'active'};
  let seen=false,calls=0,state;
  f.store.client={query:async(q,params)=>{
    if(q.includes('pg_try_advisory_xact_lock')) return {rows:[{acquired:true,delay_ms:0}]};
    if(q.includes('WITH head')) return {rows:[job]};
    if(q.includes('to_regclass')) return {rows:[{role:'qiyu_app',scoped_account:id}]};
    if(q.includes('app.current_account_id()')) return {rows:[{scoped:true,present:seen}]};
    if(q.includes('result_code = $4')) state=params[2];
    return {rows:[],rowCount:1};
  }};
  f.store.withAutomaticMemoryTransaction=async(_id,fn)=>{
    const result=await fn(f.store);
    seen=true;
    return result;
  };
  await runAutomaticMemoryBatch({store:f.store,accountId:id,mode:'active',extract:async()=>{calls++;return {candidates:[]};}});
  assert.equal(calls,0);
  assert.equal(state,'CANCELLED');
});

test('范围配置回退后，带新版区间标记的来源不能进入旧后台任务',t=>{
  const f=fixture(t);
  for (const message of f.store.messages.values()) message.memory_turn.v41={readable:true,grant:0};
  assert.equal(enqueueConversationSummary(f),null);
  assert.equal(enqueueLifeEventExtraction(f),null);
  enqueueAutomaticMemory(f.store,f.account,f.message);
  assert.deepEqual(f.store.automaticMemoryJobs,[]);
});

test('旧事件在提取器真正派发前再次核对范围',async t=>{
  const f=fixture(t);
  const {VERIFY_OUTBOUND}=require('../src/domain/memory-reference-service');
  assert.ok(enqueueLifeEventExtraction(f));
  let sent=0;
  const result=await runNextLifeEventExtractionJob({...f,extractionGenerator:async input=>{
    f.persist();
    await input[VERIFY_OUTBOUND]();
    sent++;
    return {candidates:[]};
  }});
  assert.equal(result.state,'CANCELLED');
  assert.equal(sent,0);
});

for(const toggle of ['enable','persist','guard']) test('旧摘要与提取在范围生效后不再入队 '+toggle,t=>{
  const f=fixture(t);
  f[toggle]();
  assert.equal(enqueueConversationSummary(f),null);
  assert.equal(enqueueLifeEventExtraction(f),null);
  enqueueAutomaticMemory(f.store,f.account,f.message);
  assert.deepEqual(f.store.automaticMemoryJobs,[]);
});

for (const stage of ['queued','retry','inflight']) test('旧摘要遇到新的范围后不派发或不提交 '+stage,async t=>{
  const f=fixture(t);
  assert.ok(enqueueConversationSummary(f));
  let calls=0;
  const run=()=>runNextConversationSummaryJob({...f,summaryGenerator:async()=>{
    calls++;
    if(stage==='inflight') f.persist();
    return reply;
  }});
  if(stage==='retry'){
    const first=await runNextConversationSummaryJob({...f,summaryGenerator:async()=>{throw Error('synthetic');}});
    assert.equal(first.state,'RETRY_SCHEDULED');
    f.now=new Date(Date.now()+10000);
  }
  if(stage!=='inflight') f.persist();
  assert.equal((await run()).state,'CANCELLED');
  assert.equal(calls,stage==='inflight'?1:0);
  assert.equal(f.store.conversationSummaries.size,0);
});

test('专用摘要角色无法读取隔离范围时不访问旧正文',async t=>{
  fixture(t);
  const sql=[];
  const repo=new PostgresConversationSummaryRepository({pool:{connect:async()=>({release(){},async query(q){
    sql.push(q);
    if(q.includes('to_regclass')) return {rows:[{installed:true,role:'qiyu_conversation_summary_worker'}]};
    if(q.includes('UPDATE conversation_summary_jobs')) return {rows:[{job_id:'j'}]};
    if(q.includes('SELECT state,lease_expires_at')) return {rows:[{state:'PROCESSING'}]};
    if(q.includes('SELECT a.account_status')) return {rows:[{account_status:'OPEN',character_status:'ACTIVE',character_version:1,revocation_epoch:0}]};
    return {rows:[]};
  }})}});
  const job={account_id:id,job_id:'j',attempt_count:1,captured_character_version:1,captured_revocation_epoch:0};
  assert.equal((await repo.prepareDispatch(job,async()=>reply)).state,'CANCELLED');
  assert.equal(sql.some(q=>q.includes('content_ciphertext')||q.includes('summary_ciphertext')),false);
});

test('摘要派发已预留但范围已更改，保留拒绝回执且零调用',async t=>{
  const f=fixture(t);
  const job=enqueueConversationSummary(f);
  let calls=0,receipt;
  const generator=async()=>{calls++;return reply;};
  const worker=new ConversationSummaryWorker({summaryGenerator:generator,repository:{
    claimNext:async()=>job,fail:async()=>assert.fail('unexpected retry'),
    prepareDispatch:async()=>{
      f.enable();
      return {call:{call_id:'call',provider:'local'},input:{policy:dispatchPolicy(generator),pending_messages:[]},deadline:Date.now()+60000};
    },
    complete:async (_job,_generated,_latency,_call,status)=>{receipt=status;return {state:'CANCELLED'};}
  }});
  assert.equal((await worker.runOnce()).state,'CANCELLED');
  assert.equal(calls,0);
  assert.equal(receipt.state,'REJECTED');
});

for(const phase of ['queued','inflight']) test('旧事件提取受范围限制 '+phase,async t=>{
  const f=fixture(t);
  assert.ok(enqueueLifeEventExtraction(f));
  if(phase==='queued') f.persist();
  let calls=0;
  const result=await runNextLifeEventExtractionJob({...f,extractionGenerator:async()=>{
    calls++;f.persist();return {candidates:[]};
  }});
  assert.equal(result.state,'CANCELLED');
  assert.equal(calls,phase==='queued'?0:1);
});

for(const phase of ['queued','retry','inflight','nonempty','legacy']) test('自动提取在派发、重试和提交前核对范围 '+phase,async t=>{
  const f=fixture(t);
  const job={account_id:id,message_id:f.message.message_id,preference_version:1,revocation_epoch:f.account.revocation_epoch,attempts:1,mode:'active'};
  let calls=0,state;
  f.store.client={query:async (q,params)=>{
    if(q.includes('WITH head')) return {rows:[job]};
    if(q.includes('result_code = $4')) state=params[2];
    return {rowCount:1,rows:[]};
  }};
  f.store.withAccountTransaction=async (_id,fn)=>fn(f.store);
  if(phase==='queued') f.persist();
  await runAutomaticMemoryBatch({store:f.store,accountId:id,mode:'active',extract:async()=>{
    calls++;
    if(phase!=='legacy') f.persist();
    if(phase==='retry') throw Error('synthetic');
    if(phase==='nonempty') return {candidates:[{category:'preference',subject:'self',assertion:'explicit',quote:'我喜欢喝茶',topic:'茶'}]};
    return {candidates:[]};
  }});
  assert.equal(calls,phase==='queued'?0:1);
  assert.equal(state,phase==='legacy'?'COMPLETED':'CANCELLED');
  assert.equal(f.store.assets.size,0);
  assert.equal(f.store.candidates.size,0);
});
