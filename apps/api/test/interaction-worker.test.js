'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {runInteractionWorkerOnce,getInteractionWorkerCapabilities}=require('../src/domain/interaction-worker');
const account='11111111-1111-4111-8111-111111111111';
const config={enabled:true,environment:'development',accountIds:[account],batch:2};
const provider={generator:async()=>({}),moderator:async()=>({allowed:true})};
test('summary recovery is explicit, bounded and runs without a model provider',async()=>{
 const queries=[];const p={connect:async()=>({query:async(sql,values)=>{queries.push({sql,values});return {rows:sql.includes('SELECT summary_id')?[{summary_id:'summary',room_id:'room'}]:[]};},release(){}})};
 const store={companionRoomSummaries:new Map()};let transactions=0;
 store.withAccountTransaction=async(id,operation,options)=>{transactions++;assert.equal(id,account);assert.deepEqual(options.roomSummaryScope,{roomId:'room'});assert.equal(options.lockDailyUsage,true);return operation(store);};
 const result=await runInteractionWorkerOnce({pool:p,store,config:{...config,batch:1,reconcileRoomSummaries:true}});
 assert.equal(transactions,1);assert.equal(result.receipts[0].kind,'ROOM_SUMMARY_RECONCILE');assert.equal(result.receipts[0].settled,0);
 assert.equal(queries.find(q=>q.sql.includes('SELECT summary_id')).values[2],1);
 assert.equal(queries.some(q=>q.sql.includes('SELECT job_id')),false);
});
function pool(rows){const queries=[];return {queries,connect:async()=>({query:async(sql,values)=>{queries.push({sql,values});return {rows:sql.includes('SELECT job_id')?rows:[]};},release(){}})};}
test('default off and absent providers never scan; capabilities require development allowlist',async()=>{
 const p=pool([]);assert.equal((await runInteractionWorkerOnce({pool:p})).enabled,false);assert.equal(p.queries.length,0);
 assert.deepEqual(getInteractionWorkerCapabilities({...config,environment:'production'},{journal:provider}),{journal:false,chain:false,room:false,roomTurnReconciliation:false,roomMediaReconciliation:false,roomSummaryReconciliation:false,retention:false});
 assert.equal(getInteractionWorkerCapabilities(config,{journal:provider}).journal,true);
});
test('room turn reconciliation scans without a model provider and does not generate',async()=>{
 const p=pool([]);const result=await runInteractionWorkerOnce({pool:p,store:{},config:{...config,reconcileRoomTurns:true}});
 assert.equal(result.capabilities.roomTurnReconciliation,true);assert.equal(result.capabilities.room,false);assert.ok(p.queries.some(q=>q.sql.includes('usage_receipts')&&q.sql.includes('companion_room_turns')));assert.equal(p.queries.some(q=>q.sql.includes('SELECT job_id')),false);
});
test('bounded allowlist scan uses qiyu_app RLS and emits only metadata without recursively draining',async()=>{
 const p=pool([{job_id:'j',kind:'JOURNAL_GENERATE',state:'PENDING'},{job_id:'c',kind:'CHAIN_GENERATE',state:'PENDING'}]);let count=0;
 const result=await runInteractionWorkerOnce({pool:p,store:{},config,providers:{journal:provider,chain:provider},executors:{journal:async()=>{count++;},chain:async()=>{count++;throw Error('secret content');}}});
 assert.equal(count,2);assert.equal(result.receipts[0].state,'COMPLETED');assert.equal(result.receipts[1].error_code,'INTERACTION_EXECUTION_FAILED');assert.doesNotMatch(JSON.stringify(result),/secret/);
 assert.ok(p.queries.some(x=>x.sql==='SET LOCAL ROLE qiyu_app'));assert.ok(p.queries.some(x=>x.sql.includes("set_config('app.account_id'")&&x.values[0]===account));
 assert.equal(p.queries.filter(x=>x.sql.includes('SELECT job_id')).length,1);
});
test('stop prevents subsequent work and aborts late provider result before commit',async()=>{
 const controller=new AbortController(),p=pool([{job_id:'j',kind:'JOURNAL_GENERATE',state:'PENDING'},{job_id:'j2',kind:'JOURNAL_GENERATE',state:'PENDING'}]);let invoked=0;
 const result=await runInteractionWorkerOnce({pool:p,store:{},config,signal:controller.signal,providers:{journal:{...provider,generator:async()=>{controller.abort();return 'late';}}},executors:{journal:async({generator})=>{invoked++;await generator({});assert.fail('late output must not commit');}}});
 assert.equal(invoked,1);assert.equal(result.stopped,true);assert.equal(result.receipts[0].state,'FAILED');
});
test('expired journal lease is reconciled without invoking any generator',async()=>{
 const p=pool([{job_id:'j',kind:'JOURNAL_GENERATE',state:'RUNNING'}]);const job={job_id:'j',account_id:account,kind:'JOURNAL_GENERATE',state:'RUNNING',lease_until:new Date(0).toISOString(),epoch:1,version:2};const store={companionJobs:new Map([['j',job]])};store.withAccountTransaction=async(a,fn)=>fn(store);
 const result=await runInteractionWorkerOnce({pool:p,store,config,providers:{journal:provider},now:1000});assert.equal(result.receipts[0].state,'RECONCILED');assert.equal(job.state,'FAILED');assert.equal(job.epoch,2);
});

test('batch over hard cap rejects before any PG scan',async()=>{const p=pool([]);await assert.rejects(runInteractionWorkerOnce({pool:p,store:{},config:{...config,batch:21},providers:{journal:provider}}),/WORKER_CONFIG_INVALID/);assert.equal(p.queries.length,0);});

test('explicit media reconciliation needs no provider and scans only bounded allowlisted calls',async()=>{
 const queries=[];const p={connect:async()=>({query:async(sql,values)=>{queries.push({sql,values});return {rows:sql.includes('SELECT c.call_id')?[{call_id:'ended-call'}]:[]};},release(){}})};
 const call={kind:'ROOM',call_id:'ended-call',account_id:account,state:'ENDED',media_usage_receipts:{}};const store={callSessions:new Map([['ended-call',call]])};store.withAccountTransaction=async(a,fn,options)=>{assert.equal(a,account);assert.equal(options.roomCallScope.callId,'ended-call');return fn(store);};
 const result=await runInteractionWorkerOnce({pool:p,store,config:{...config,batch:1,reconcileRoomCalls:true}});assert.equal(result.capabilities.roomMediaReconciliation,true);assert.equal(result.receipts[0].kind,'ROOM_MEDIA_RECONCILE');assert.equal(result.receipts[0].settled,0);const scan=queries.find(q=>q.sql.includes('SELECT c.call_id'));assert.equal(scan.values[0],account);assert.equal(scan.values[2],1);assert.doesNotMatch(scan.sql,/c\.state\s*=/);assert.equal(queries.some(q=>q.sql.includes('SELECT job_id')),false);
});

test('retention-only worker uses bounded account transactions without provider execution',async()=>{
 const p=pool([]),seen=[];const second='22222222-2222-4222-8222-222222222222';
 const store={withAccountTransaction:async(id,fn,options)=>{seen.push(id);assert.equal(options.lockMemory,true);assert.equal(options.interactionRetentionScope,true);return fn({});}};
 const result=await runInteractionWorkerOnce({pool:p,store,config:{...config,accountIds:[account,second],batch:1,purgeExpiredInteractions:true}});
 assert.deepEqual(seen,[account]);assert.equal(result.receipts[0].kind,'INTERACTION_RETENTION');assert.equal(result.receipts[0].state,'COMPLETED');assert.equal(p.queries.some(q=>q.sql.includes('SELECT job_id')||q.sql.includes('SELECT t.turn_id')),false);
});
