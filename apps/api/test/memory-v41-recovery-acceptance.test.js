'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {session}=require('./support/memory-v41-session');
const {DevelopmentStore}=require('../src/domain/store');
const {enqueueAssetEmbedding,runNextAssetEmbeddingJob,replayAssetEmbeddingDeadLetter}=require('../src/domain/asset-embedding-worker');
const {enqueueConversationSummary,runNextConversationSummaryJob}=require('../src/domain/conversation-summary-worker');

function flags(t,values){
  for(const [key,value] of Object.entries(values)){
    const before=process.env[key];
    process.env[key]=value;
    t.after(()=>{if(before===undefined)delete process.env[key];else process.env[key]=before;});
  }
}

// Start with a genuine pre-upgrade asset and queued job, then let the same
// account enter V4.1 while the job is queued, returning or failing.
async function pending(t){
  const s=await session(t);
  process.env.QIYU_MEMORY_V41_MODE='off';
  await s.preference({enabled:true});
  await s.send('我喜欢喝茶');
  const {store}=s;
  const [job]=store.assetEmbeddingJobs.values();
  assert.ok(job);
  const asset=store.assets.get(job.asset_id);
  const activate=async()=>{
    process.env.QIYU_MEMORY_V41_MODE='isolated';
    await s.enroll();
    const row=(await s.api('relationship-assets')).assets.find(r=>r.asset_id===asset.asset_id);
    await s.api('relationship-assets/'+row.asset_id+'/usage',{action:'SUPPRESS',expected_version:row.version,
      expected_control_revision:row.control_revision});
  };
  const run=(embeddingProvider,now=new Date(Date.now()+1000))=>runNextAssetEmbeddingJob({
    store,embeddingProvider,modelVersion:'synthetic-transport',expectedDimensions:2,now});
  return {s,store,asset,job,activate,run};
}

test('T44/T81 previously queued embedding cannot dispatch, retry, or regenerate a scoped source after suppression',async t=>{
  const {s,store,asset,job,activate,run}=await pending(t);
  await activate();
  let calls=0;
  const provider=async()=>{calls++;throw Object.assign(Error('synthetic-private-detail'),{code:'QWEN_TIMEOUT'});};
  const outcomes=[];
  for(let n=0;n<3;n++)outcomes.push((await run(provider,new Date(Date.now()+1000+n*60000))).state);
  assert.equal(calls,0);
  assert.deepEqual(outcomes,['CANCELLED','IDLE','IDLE']);
  assert.equal(enqueueAssetEmbedding({store,asset}),null);
  assert.equal(store.assetEmbeddings.size,0);
  assert.doesNotMatch(JSON.stringify(store.assetEmbeddingJobs.get(job.job_id)),/synthetic-private-detail|喜欢喝茶/);
  await s.send('我爱喝什么？',await s.open());
  assert.doesNotMatch(JSON.stringify(s.context()),/喝茶/);
});

for(const phase of ['success','timeout','malformed'])test('T44 an in-flight legacy embedding cannot publish or retry after scope activation: '+phase,async t=>{
  const {store,asset,job,activate,run}=await pending(t);
  let calls=0;
  const provider=async()=>{
    calls++;
    await activate();
    if(phase==='timeout')throw Object.assign(Error('synthetic-private-detail'),{code:'QWEN_TIMEOUT'});
    return phase==='malformed'?[NaN]:[1,0];
  };
  assert.equal((await run(provider)).state,'CANCELLED');
  assert.equal((await run(provider,new Date(Date.now()+900000))).state,'IDLE');
  assert.equal(calls,1);
  assert.notEqual(store.assets.get(asset.asset_id).index_state,'READY');
  assert.equal(store.assetEmbeddings.size,0);
  assert.doesNotMatch(JSON.stringify(store.assetEmbeddingJobs.get(job.job_id)),/synthetic-private-detail|喜欢喝茶/);
});

test('T44 an account leaving the allowlist cannot resurrect an old embedding dead letter',async t=>{
  const {store,asset,job,activate,run}=await pending(t);
  const fail=async()=>{throw Error('fixture transport unavailable');};
  for(let n=0;n<5;n++)await run(fail,new Date(Date.now()+1000+n*60000));
  assert.equal(store.assetEmbeddingDeadLetters.size,1);
  await activate();
  process.env.QIYU_MEMORY_V41_MODE='off';
  assert.equal(replayAssetEmbeddingDeadLetter({store,jobId:job.job_id,reviewerId:'fixture',reasonHash:'0'.repeat(64)}).state,'SOURCE_REVOKED');
  assert.equal(enqueueAssetEmbedding({store,asset}),null);
  assert.equal((await run(fail,new Date(Date.now()+900000))).state,'IDLE');
  assert.equal([...store.assetEmbeddingDeadLetters.values()][0].replay_count,0);
});

test('T44/T81 a stalled worker and live backlog keep local recall, boundaries and suppression intact during index timeouts',async t=>{
  const {s,store,job,activate,run}=await pending(t);
  const created=new Date(+new Date(job.created_at)+10);
  const pendingCount=48;
  for(let i=0;i<pendingCount;i++){
    const row={asset_id:'legacy-'+i,account_id:'acct_dev_bob',character_id:'fixture-bob',type:'development_note',
      display_text:'unrelated fixture '+i,origin:'USER_CONFIRMED',state:'ACTIVE',version:1,index_state:'PENDING'};
    store.assets.set(row.asset_id,row);
    assert.ok(enqueueAssetEmbedding({store,asset:row,now:created}));
  }
  const stalled=Promise.withResolvers();
  const running=run(()=>stalled.promise);
  assert.equal(store.assetEmbeddingJobs.get(job.job_id).state,'PROCESSING');
  try {
    await activate();
    await s.send('我喜欢喝咖啡');
    store.assets.set('hard',{asset_id:'hard',account_id:s.accountId,character_id:s.role.character_id,
      version:1,state:'ACTIVE',index_state:'PENDING',origin:'USER_CONFIRMED',type:'boundary',
      display_text:'不称呼绰号',value:{text:'不称呼绰号'}});
    store.loadMemoryV3Recall=async({signal})=>new Promise((_,reject)=>
      signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
    for(const text of ['我喜欢喝什么？','我爱喝什么？']){
      const {assistant_message:reply}=await s.send(text,await s.open());
      assert.ok(s.context().memory_decision.failures.includes('INDEX_TIMEOUT'));
      assert.match(s.sent().join(' '),/咖啡/);
      assert.ok(s.sent().includes('不称呼绰号'));
      assert.doesNotMatch(JSON.stringify(s.context()),/喝茶|unrelated fixture/);
      assert.doesNotMatch(reply.text,/已保存|已记住|记下了/);
      const refs=await s.api('messages/'+reply.message_id+'/memory-references');
      assert.ok(refs.references.some(r=>r.id==='hard'));
      assert.doesNotMatch(JSON.stringify(refs),/喝茶|unrelated fixture/);
    }
    assert.equal([...store.assetEmbeddingJobs.values()].filter(j=>j.state==='PENDING').length,pendingCount);
  } finally {
    stalled.resolve([1,0]);
    assert.equal((await running).state,'CANCELLED');
  }
  const calls=[];
  const ready=async text=>{calls.push(text);return [0,1];};
  for(let i=0;i<pendingCount;i++)assert.equal((await run(ready)).state,'COMPLETED');
  assert.equal((await run(ready)).state,'IDLE');
  assert.equal(calls.length,pendingCount);
  assert.ok(calls.every(v=>v.startsWith('unrelated fixture ')));
  assert.equal(store.assetEmbeddings.has(job.asset_id),false);
});

// A deployed legacy summary queue is a separate side-effect path. Rebuild
// its durable rows in a fresh process-local store, without copying promises,
// generator state or active work from the original consumer.
function summaryQueue(t,generate){
  flags(t,{QIYU_MEMORY_V41_MODE:'off',QIYU_MEMORY_SUMMARY_GENERATE:'on',
    QIYU_MEMORY_SUMMARY_POLICY_VERSION:'fixture',QIYU_MEMORY_SUMMARY_DAILY_CALL_LIMIT:'4'});
  const start=new Date('2026-10-01T00:01:00Z');
  const fresh=()=>new DevelopmentStore({accountIds:['legacy-caller']});
  const store=fresh();
  const conversation={account_id:'legacy-caller',conversation_id:'chat',character_id:'ch',status:'OPEN'};
  store.characters.set('ch',{account_id:'legacy-caller',status:'ACTIVE',version:1});
  store.conversations.set('chat',conversation);
  for(let i=0;i<60;i++)store.messages.set('m'+i,{message_id:'m'+i,conversation_id:'chat',
    actor:i%2?'ASSISTANT':'USER',text:'合成内容'+i,created_at:new Date(+start-(60-i)*1000).toISOString(),version:1});
  const calls=[];
  const summaryGenerator=Object.assign(async input=>{
    calls.push(input.callId);
    return generate(input);
  },{provider:'synthetic',modelVersion:'fixture',routeId:'offline'});
  const enqueue=target=>enqueueConversationSummary({store:target,account:target.account('legacy-caller'),
    conversation:target.conversations.get('chat'),summaryGenerator,now:start});
  const job=enqueue(store);
  assert.ok(job);
  const restart=source=>{
    const target=fresh();
    for(const key of ['accounts','characters','conversations','messages','conversationSummaries',
      'conversationSummaryJobs','conversationSummaryDispatches','conversationSummaryDeadLetters']){
      target[key]=structuredClone(source[key]);
    }
    return target;
  };
  const at=ms=>new Date(+start+ms);
  const run=(target,ms=0,clock)=>runNextConversationSummaryJob({store:target,summaryGenerator,now:at(ms),clock});
  return {store,job,calls,at,run,enqueue,restart};
}

test('T44 restart after dispatch but before receipt quarantines an expired lease and ignores the late result',async t=>{
  const stalled=Promise.withResolvers();
  const q=summaryQueue(t,()=>stalled.promise);
  let elapsed=0;
  const outstanding=q.run(q.store,0,()=>q.at(elapsed));
  const recovered=q.restart(q.store);
  assert.equal(q.calls.length,1);
  const [call]=q.calls;
  assert.equal(recovered.conversationSummaryDispatches.get(call).state,'DISPATCHED');
  elapsed=301000;
  try {
    assert.equal((await q.run(recovered,elapsed)).state,'RECONCILIATION_REQUIRED');
    assert.equal(q.enqueue(recovered).job_id,q.job.job_id);
    assert.equal((await q.run(q.restart(recovered),86400000)).state,'IDLE');
    assert.equal(recovered.conversationSummaryJobs.get(q.job.job_id).last_error,'SUMMARY_RECONCILIATION_REQUIRED');
    assert.equal(recovered.conversationSummaryDispatches.get(call).charged_micros,null);
    assert.equal(recovered.conversationSummaries.size,0);
    assert.deepEqual(q.calls,[call]);
  } finally {
    stalled.resolve({text:'合成摘要',provider:'synthetic',modelVersion:'fixture',providerRequestId:'late-fixture'});
    assert.equal((await outstanding).state,'CANCELLED');
  }
  assert.equal(q.store.conversationSummaries.size,0);
});

test('T44 restart after provider timeout cannot replay an unknown outcome or log the diagnostic',async t=>{
  const q=summaryQueue(t,()=>{throw Object.assign(Error('synthetic-private-detail'),{code:'QWEN_TIMEOUT'});});
  assert.equal((await q.run(q.store)).state,'RECONCILIATION_REQUIRED');
  const recovered=q.restart(q.store);
  assert.equal(q.enqueue(recovered).job_id,q.job.job_id);
  assert.equal((await q.run(recovered,86400000)).state,'IDLE');
  const pending=recovered.conversationSummaryJobs.get(q.job.job_id);
  const receipt=recovered.conversationSummaryDispatches.get(q.calls[0]);
  assert.equal(q.calls.length,1);
  assert.equal(receipt.state,'UNKNOWN');
  assert.equal(receipt.charged_micros,null);
  assert.ok(pending.exhausted_at);
  assert.equal(pending.last_error,'SUMMARY_RECONCILIATION_REQUIRED');
  assert.doesNotMatch(JSON.stringify({pending,receipt}),/synthetic-private-detail|合成内容/);
  assert.equal(recovered.conversationSummaries.size,0);
});

test('T44/T81 two explicit invalid receipts exhaust the single safe retry across restarts even with spare budget',async t=>{
  const q=summaryQueue(t,({callId})=>({text:'',provider:'synthetic',modelVersion:'fixture',providerRequestId:callId}));
  assert.equal((await q.run(q.store)).state,'RETRY_SCHEDULED');
  const recovered=q.restart(q.store);
  assert.equal((await q.run(recovered,3000)).state,'CANCELLED');
  const next=q.restart(recovered);
  assert.equal((await q.run(next,900000)).state,'IDLE');
  assert.equal(q.calls.length,2);
  assert.equal(new Set(q.calls).size,2);
  const receipts=[...next.conversationSummaryDispatches.values()];
  assert.equal(new Set(receipts.map(r=>r.input_key)).size,1);
  assert.deepEqual(receipts.map(r=>[r.call_number,r.state]),[[1,'INVALID'],[2,'INVALID']]);
  assert.equal(next.conversationSummaries.size,0);
});
