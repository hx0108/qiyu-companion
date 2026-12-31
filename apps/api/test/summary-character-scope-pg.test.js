'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const { PostgresConversationSummaryRepository } = require('../src/persistence/postgres-conversation-summary-repository');
const { ConversationSummaryWorker } = require('../src/workers/conversation-summary-worker');
const { captureScope, dispatchPolicy, invokeSummary } = require('../src/domain/summary-dispatch');
const { reconcileSummaryCharge } = require('../src/persistence/postgres-summary-charge');
const url = process.env.QIYU_SUMMARY_SCOPE_PG_URL;
function pgTest(name,work) {
  test(name,{skip:!url},async t=>{
  const parsed = new URL(url);
  assert.equal(parsed.hostname, '127.0.0.1');
  assert.match(parsed.pathname, /^\/qiyu_character_scope_test_/);
  const pool = new Pool({ connectionString: url });
  try {
    const repo = new PostgresConversationSummaryRepository({pool});
    await work({pool,repo,t});
  } finally { await pool.end(); }
  });
}

const answer = {text:'用户喜欢喝茶。',provider:'local',modelVersion:'fixture',usage:{input_tokens:7,output_tokens:4}};
const generate = async()=>answer;
async function seed(pool,{legacy=false,count=60,generator=generate,account}={}) {
  const [c,v,j] = Array.from({length:3},randomUUID);
  const a = account || randomUUID();
  if (!account) await pool.query('INSERT INTO accounts(account_id) VALUES($1)', [a]);
  const {rows:[character]} = await pool.query('INSERT INTO characters(character_id,account_id) VALUES($1,$2) RETURNING version', [c,a]);
  await pool.query("INSERT INTO conversations(conversation_id,account_id,character_id,retention_expires_at) VALUES($1,$2,$3,now()+interval '1 day')", [v,a,c]);
  const messages=Array.from({length:count},(_,i)=>({message_id:randomUUID(),actor:i%2?'ASSISTANT':'USER',text:'合成消息'+i}));
  await pool.query(`INSERT INTO messages(message_id,conversation_id,actor,content_ciphertext,retention_expires_at,created_at,ai_generated)
    SELECT (item->>'message_id')::uuid,$1,item->>'actor',convert_to(item->>'text','UTF8'),now()+interval '1 day',
      now()-interval '1 hour'+idx*interval '1 second',(item->>'actor')='ASSISTANT'
    FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS x(item,idx)`,[v,JSON.stringify(messages)]);
  const source = messages.slice(0,60);
  const scope = legacy ? null : captureScope(dispatchPolicy(generator),c,source,null,true);
  await pool.query(`INSERT INTO conversation_summary_jobs(job_id,account_id,conversation_id,source_to_id,captured_revocation_epoch,
    state,captured_character_version,summary_scope,allow_previous_summary) VALUES($1,$2,$3,$4,0,'PENDING',$5,$6,true)`,
    [j,a,v,source.at(-1).message_id,legacy?null:character.version,scope]);
  return {a,c,v,j,messages};
}

pgTest('real summary worker cancels archive-restore output and commits unchanged scope',async({pool,repo})=>{
    for (const changed of [true, false]) {
      const {a,c,v,j} = await seed(pool);
      const job = await repo.claimNext(a); assert.equal(job.job_id,j);
      const {call,input} = await repo.prepareDispatch(job,generate);
      const {generated,receipt} = await invokeSummary(job,input,call,generate);
      if(changed) {
        await pool.query("UPDATE characters SET status='ARCHIVED' WHERE character_id=$1",[c]);
        await pool.query("UPDATE characters SET status='ACTIVE' WHERE character_id=$1",[c]);
      }
      const result = await repo.complete(job,generated,10,call,receipt,generate);
      assert.equal(result.state,changed?'CANCELLED':'COMPLETED');
      assert.equal(Number((await pool.query('SELECT count(*) FROM conversation_summaries WHERE conversation_id=$1',[v])).rows[0].count),changed?0:1);
      assert.equal((await repo.complete(job,generated,10,call,receipt,generate)).state,'STALE');
      assert.equal((await pool.query('SELECT input_tokens FROM operation_metrics WHERE account_id=$1',[a])).rows.length,1);
    }
});

pgTest('legacy jobs are cancelled and changed sources are rejected immediately before dispatch',async({pool,repo})=>{
  const old = await seed(pool,{legacy:true});
  assert.equal(await repo.claimNext(old.a),null);
  assert.equal((await pool.query('SELECT state FROM conversation_summary_jobs WHERE job_id=$1',[old.j])).rows[0].state,'CANCELLED');
  const {a,messages} = await seed(pool);
  const job = await repo.claimNext(a);
  await pool.query('UPDATE messages SET memory_refused=true WHERE message_id=$1',[messages[0].message_id]);
  assert.equal((await repo.prepareDispatch(job,generate)).state,'CANCELLED');
  assert.equal((await pool.query('SELECT call_id FROM conversation_summary_dispatches WHERE account_id=$1',[a])).rows.length,0);
});

pgTest('two consumers race for one range, leave locks released during generation, then catch up in order',async({pool,repo})=>{
  const {a,v,messages} = await seed(pool,{count:120});
  const ranges=[];
  const summaryGenerator=async input=>{
    await pool.query('SELECT account_id FROM accounts WHERE account_id=$1 FOR UPDATE NOWAIT',[a]);
    ranges.push([input.messages[0].message_id,input.messages.at(-1).message_id,input.previousSummary]);
    return answer;
  };
  const one=new ConversationSummaryWorker({repository:repo,summaryGenerator});
  const two=new ConversationSummaryWorker({repository:new PostgresConversationSummaryRepository({pool}),summaryGenerator});
  const lease=Promise.withResolvers();
  const gate=Promise.withResolvers();
  const hold=async input=>{lease.resolve();await gate.promise;return summaryGenerator(input);};
  one.summaryGenerator=hold;
  const first=one.runOnce(a);
  await Promise.race([lease.promise,first.then(result=>assert.fail('first worker exited before dispatch '+result.state))]);
  try { assert.equal((await two.runOnce(a)).state,'IDLE'); } finally { gate.resolve(); }
  assert.equal((await first).state,'COMPLETED');
  assert.equal((await two.runOnce(a)).state,'COMPLETED');
  assert.equal((await two.runOnce(a)).state,'IDLE');
  assert.deepEqual(ranges,[[messages[0].message_id,messages[59].message_id,null],[messages[60].message_id,messages[119].message_id,answer.text]]);
  assert.equal((await pool.query("SELECT summary_id FROM conversation_summaries WHERE conversation_id=$1 AND state='ACTIVE'",[v])).rows.length,1);
  assert.equal((await pool.query('SELECT call_id FROM conversation_summary_dispatches WHERE account_id=$1',[a])).rows.length,2);
});

pgTest('expired lease is recoverable only before dispatch, unknown charges cannot be replayed',async({pool,repo})=>{
  const {a,j} = await seed(pool);
  const expire=()=>pool.query("UPDATE conversation_summary_jobs SET lease_expires_at=now()-interval '1 minute' WHERE job_id=$1",[j]);
  const first=await repo.claimNext(a);
  await expire();
  const next=await repo.claimNext(a);
  assert.equal((await repo.fail(first.job_id,'late',0,first.attempt_count)).state,'STALE');
  assert.equal((await repo.prepareDispatch(first,generate)).state,'STALE');
  const plan=await repo.prepareDispatch(next,generate);
  assert.equal(plan.state,'DISPATCHED');
  await expire();
  const recovered=await repo.claimNext(a);
  assert.equal((await repo.prepareDispatch(recovered,generate)).state,'RECONCILIATION_REQUIRED');
  assert.equal(await repo.claimNext(a),null);
  const {generated,receipt}=await invokeSummary(next,plan.input,plan.call,generate);
  assert.equal((await repo.complete(next,generated,12,plan.call,receipt,generate)).state,'CANCELLED');
  assert.equal((await pool.query('SELECT state FROM conversation_summary_dispatches WHERE job_id=$1',[j])).rows[0].state,'RETURNED');
  assert.equal((await pool.query('SELECT summary_id FROM conversation_summaries WHERE account_id=$1',[a])).rows.length,0);
});

pgTest('two conversations share one daily budget and a timeout leaves the debit unknown',async({pool,repo,t})=>{
  let calls=0;
  const generator = Object.assign(async()=>{calls++;throw Object.assign(new Error('synthetic'),{code:'QWEN_TIMEOUT'});},
    {provider:'qwen',modelVersion:'fixture',routeId:'fixture'});
  for (const [key,value] of Object.entries({QIYU_MEMORY_SUMMARY_POLICY_VERSION:'test-v1',QIYU_MEMORY_SUMMARY_DAILY_CALL_LIMIT:'1'})) {
    const original=process.env[key];
    t.after(()=>{if(original===undefined)delete process.env[key];else process.env[key]=original;});
    process.env[key]=value;
  }
  const {a}=await seed(pool,{generator});
  await seed(pool,{generator,account:a});
  const worker=new ConversationSummaryWorker({repository:repo,summaryGenerator:generator});
  const result=await Promise.all([worker.runOnce(a),worker.runOnce(a)]);
  assert.deepEqual(result.map(r=>r.state).sort(),['BUDGET_EXHAUSTED','RECONCILIATION_REQUIRED']);
  assert.equal(calls,1);
  assert.deepEqual((await pool.query('SELECT state,charged_micros FROM conversation_summary_dispatches WHERE account_id=$1',[a])).rows,
    [{state:'UNKNOWN',charged_micros:null}]);
});

pgTest('two Node processes cannot dispatch a shared summary lease twice',async({pool,repo})=>{
  const {fork} = require('node:child_process');
  const {once} = require('node:events');
  const {a} = await seed(pool);
  const child = fork(require.resolve('./fixtures/summary-race-worker.cjs'),[a],{
    env:{QIYU_SUMMARY_SCOPE_PG_URL:url},execArgv:[],windowsHide:true,timeout:20000
  });
  const exit=once(child,'exit');
  const message=()=>Promise.race([once(child,'message').then(([state])=>state),exit.then(([code])=>'EXIT_'+code)]);
  try {
    assert.equal(await message(),'DISPATCHED');
    const rival=new ConversationSummaryWorker({repository:repo,summaryGenerator:generate});
    assert.equal((await rival.runOnce(a)).state,'IDLE');
    const response=message();
    child.send('RELEASE');
    assert.equal(await response,'COMPLETED');
    assert.equal((await exit)[0],0);
  } finally {
    if (child.connected) child.disconnect();
  }
  assert.equal((await pool.query('SELECT call_id FROM conversation_summary_dispatches WHERE account_id=$1',[a])).rows.length,1);
});

pgTest('verified amounts are idempotent, refunds are cumulative and one supplier receipt cannot bill two calls',async({pool,repo,t})=>{
  for (const [key,value] of Object.entries({QIYU_MEMORY_SUMMARY_POLICY_VERSION:'test-v1',QIYU_MEMORY_SUMMARY_DAILY_CALL_LIMIT:'2'})) {
    const original=process.env[key];
    t.after(()=>{if(original===undefined)delete process.env[key];else process.env[key]=original;});
    process.env[key]=value;
  }
  const generator = Object.assign(async()=>({...answer,provider:'qwen'}),{provider:'qwen',modelVersion:'fixture',routeId:'fixture'});
  const {a}=await seed(pool,{generator});
  await seed(pool,{generator,account:a});
  const worker=new ConversationSummaryWorker({repository:repo,summaryGenerator:generator});
  for (let i=0;i<2;i++) assert.equal((await worker.runOnce(a)).state,'COMPLETED');
  const {rows:calls}=await pool.query('SELECT call_id FROM conversation_summary_dispatches WHERE account_id=$1',[a]);
  const bill={pool,callId:calls[0].call_id,provider:'qwen',providerRequestId:randomUUID(),chargedMicros:65};
  assert.deepEqual((await Promise.all([reconcileSummaryCharge(bill),reconcileSummaryCharge(bill)])).map(x=>x.state).sort(),['RECONCILED','UNCHANGED']);
  assert.deepEqual(await reconcileSummaryCharge({...bill,refundedMicros:15}),{state:'RECONCILED',netMicros:50});
  await assert.rejects(reconcileSummaryCharge(bill),/SUMMARY_STATEMENT_CONFLICT/);
  await assert.rejects(reconcileSummaryCharge({...bill,callId:calls[1].call_id}),/SUMMARY_RECEIPT_REUSED/);
  await assert.rejects(repo.withWorkerScope(client=>client.query('UPDATE conversation_summary_dispatches SET charged_micros=0 WHERE call_id=$1',[bill.callId])),{code:'42501'});
  assert.equal(Number((await pool.query('SELECT sum(charged_micros-refunded_micros) AS net FROM conversation_summary_dispatches WHERE account_id=$1',[a])).rows[0].net),50);
});
