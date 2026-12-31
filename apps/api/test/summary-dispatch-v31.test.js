'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { DevelopmentStore } = require('../src/domain/store');
const { enqueueConversationSummary, runNextConversationSummaryJob, replayConversationSummaryDeadLetter } = require('../src/domain/conversation-summary-worker');
const { createQwenConversationSummaryGenerator } = require('../src/providers/qwen-adapter');
const { dispatchPolicy } = require('../src/domain/summary-dispatch');

test('T19 production summary requires the approved feature and binding as well as a purpose and budget',()=>{
  const supplier={provider:'qwen',modelVersion:'fixture',routeId:'fixture'};
  const approved={QIYU_MEMORY_SUMMARY_POLICY_VERSION:'fixture-v1',QIYU_MEMORY_SUMMARY_DAILY_CALL_LIMIT:'1'};
  assert.equal(dispatchPolicy(supplier,{}),null);
  assert.equal(dispatchPolicy(supplier,{...approved,QIYU_MEMORY_SUMMARY_DAILY_CALL_LIMIT:'0'}),null);
  assert.equal(dispatchPolicy(supplier,{...approved,NODE_ENV:'production'}),null);
  assert.equal(dispatchPolicy(supplier,{...approved,NODE_ENV:'production',QIYU_PROVIDER_CONFIG_JSON:'{}'}),null);
  assert.equal(dispatchPolicy(supplier,approved).limit,1);
});

const answer = { text:'合成摘要', provider:'qwen', modelVersion:'fixture', providerRequestId:'receipt-1', usage:{prompt_tokens:18, completion_tokens:4} };
function fixture(t, generate, limit = 2) {
  for (const [key,value] of Object.entries({ QIYU_MEMORY_SUMMARY_POLICY_VERSION:'test-v1', QIYU_MEMORY_SUMMARY_DAILY_CALL_LIMIT:String(limit) })) {
    const original = process.env[key];
    t.after(() => { if (original === undefined) delete process.env[key]; else process.env[key] = original; });
    process.env[key] = value;
  }
  const store = new DevelopmentStore({accountIds:['account']});
  const account = store.account('account');
  const conversation = { account_id:'account', conversation_id:'chat', character_id:'ch', status:'OPEN' };
  store.conversations.set('chat',conversation);
  store.characters.set('ch',{ account_id:'account', status:'ACTIVE',version:1 });
  const now = new Date('2026-10-01T00:01:00Z');
  for (let i=0;i<60;i++) store.messages.set('m'+i,{ message_id:'m'+i, conversation_id:'chat', actor:i%2?'ASSISTANT':'USER',
    text:'合成'+i, created_at:new Date(now.getTime()-(60-i)*1000).toISOString(), version:1 });
  const summaryGenerator = Object.assign(generate, {provider:'qwen',modelVersion:'fixture',routeId:'fixture'});
  const enqueue = () => enqueueConversationSummary({store,account,conversation,summaryGenerator,now});
  const job = enqueue();
  const run = (time=now,clock) => runNextConversationSummaryJob({store,summaryGenerator,now:time,clock});
  return {store,account,conversation,job,enqueue,run,now,summaryGenerator};
}

test('T19 legacy snapshots, source changes, role substitution and revoked purpose cannot dispatch or replay',async t=>{
  let calls=0;
  for (const change of ['missing-role','missing-scope','revision','other-role','policy','route','purpose']) {
    const {store,job,conversation,run,summaryGenerator,now}=fixture(t, async()=>{ calls++;return answer; });
    const current={...job};
    if(change==='missing-role') delete current.captured_character_version;
    if(change==='missing-scope') delete current.summary_scope;
    if(change==='revision') store.messages.get('m0').version++;
    if(change==='other-role') {
      store.characters.set('other',{...store.characters.get('ch')});
      conversation.character_id='other';
    }
    if(change==='policy') process.env.QIYU_MEMORY_SUMMARY_POLICY_VERSION='changed';
    if(change==='route') summaryGenerator.routeId='changed';
    if(change==='purpose') delete process.env.QIYU_MEMORY_SUMMARY_POLICY_VERSION;
    store.conversationSummaryJobs.set(job.job_id,current);
    assert.equal((await run()).state,'CANCELLED',change);
    assert.equal(calls,0);
    store.conversationSummaryJobs.set(job.job_id,{...current, exhausted_at:now.toISOString(),attempt_count:8});
    store.conversationSummaryDeadLetters.set('dlq',{job_id:job.job_id,replay_count:0});
    assert.equal(replayConversationSummaryDeadLetter({store,jobId:job.job_id,now,summaryGenerator}).state,'SOURCE_REVOKED',change);
  }
});

test('T19 late charged response cannot publish after cancellation or override a new lease',async t=>{
  for (const action of ['new-lease','expiry','policy']) {
    const {store,job,run,now}=fixture(t,async({callId})=>{
      assert.ok(callId);
      assert.equal(store.conversationSummaryDispatches.get(callId).state,'DISPATCHED');
      if(action==='new-lease') store.conversationSummaryJobs.set(job.job_id,{...store.conversationSummaryJobs.get(job.job_id),attempt_count:2});
      if(action==='policy') process.env.QIYU_MEMORY_SUMMARY_POLICY_VERSION='new-version';
      return answer;
    });
    let ticks=0;
    const result=await run(now,()=>new Date(now.getTime()+(action==='expiry' && ++ticks>1?301000:0)));
    assert.equal(result.state,'CANCELLED',action);
    assert.equal(store.conversationSummaries.size,0);
    if(action==='new-lease') assert.equal(store.conversationSummaryJobs.get(job.job_id).state,'PROCESSING');
    const [receipt]=store.conversationSummaryDispatches.values();
    assert.equal(receipt.state,'RETURNED');
    assert.equal(receipt.provider_request_id,'receipt-1');
    assert.equal(receipt.input_tokens,18);
    assert.equal(receipt.charged_micros,null);
    assert.doesNotMatch(JSON.stringify(receipt),/合成/);
  }
});

test('T19 unknown provider charge stops retries and hides diagnostic text',async t=>{
  let calls=0;
  const {store,job,run,now}=fixture(t,async()=>{ calls++;throw Object.assign(new Error('敏感诊断'),{code:'QWEN_TIMEOUT'}); });
  assert.equal((await run()).state,'RECONCILIATION_REQUIRED');
  assert.equal((await run(new Date(now.getTime()+900000))).state,'IDLE');
  assert.equal(calls,1);
  assert.equal(store.conversationSummaryJobs.get(job.job_id).last_error,'SUMMARY_RECONCILIATION_REQUIRED');
  assert.equal([...store.conversationSummaryDispatches.values()][0].state,'UNKNOWN');
});

test('T19 invalid output may spend at most one additional call and daily cap survives retries',async t=>{
  for(const limit of [1,2]){
    let calls=0;
    const {run,store,now}=fixture(t,async()=>({...answer,text:'',providerRequestId:'receipt-'+(++calls)}),limit);
    assert.equal((await run()).state,'RETRY_SCHEDULED');
    assert.equal((await run(new Date(+now+3000))).state,limit===1?'BUDGET_EXHAUSTED':'CANCELLED');
    assert.equal(calls,limit);
    assert.equal(store.conversationSummaryDispatches.size,limit);
    assert.equal((await run(new Date(+now+60000))).state,'IDLE');
  }
});

test('summary adapter never retries a network error inside a single reserved call',async()=>{
  let requests=0;
  const generate=createQwenConversationSummaryGenerator({QIYU_LLM_PROVIDER:'qwen',QWEN_API_KEY:'synthetic'},{
    fetchImpl:async()=>{ requests++;throw new Error('no network'); }
  });
  await assert.rejects(generate({messages:[{message_id:'m',actor:'USER',text:'合成'}]}),{code:'QWEN_NETWORK_ERROR'});
  assert.equal(requests,1);
});
