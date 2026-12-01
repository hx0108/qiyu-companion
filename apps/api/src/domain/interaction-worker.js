'use strict';
const {randomUUID}=require('node:crypto');
const {executeJournalJob,reconcileJournalJob}=require('./interaction-journal-runner');
const {executeChainJob}=require('./interaction-chain-jobs');
const {executeRoomTurn,reconcileRoomTurnUsage}=require('./room-turn-runner');
const {reconcileJobUsage}=require('./companion-job-usage');
const {reconcileRoomCallUsage}=require('./room-call-usage');
const {reconcileRoomSummariesInStore}=require('./room-summary');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function capabilities(config={},providers={}) {
 const enabled=config.enabled===true&&config.environment==='development'&&Array.isArray(config.accountIds)&&config.accountIds.length>0&&config.accountIds.every(id=>UUID.test(id));
 const ready=provider=>enabled&&typeof provider?.generator==='function'&&typeof provider?.moderator==='function';
 return {journal:ready(providers.journal),chain:ready(providers.chain),room:ready(providers.room),roomTurnReconciliation:enabled&&config.reconcileRoomTurns===true,roomMediaReconciliation:enabled&&config.reconcileRoomCalls===true,roomSummaryReconciliation:enabled&&config.reconcileRoomSummaries===true,retention:enabled&&config.purgeExpiredInteractions===true};
}
async function scan(pool,accountId,limit,caps,now) {
 const client=await pool.connect();
 try {
  await client.query('BEGIN');await client.query('SET LOCAL ROLE qiyu_app');
  await client.query("SELECT set_config('app.account_id',$1,true)",[accountId]);
  const kinds=[caps.journal&&'JOURNAL_GENERATE',caps.chain&&'CHAIN_GENERATE'].filter(Boolean);
  const rows=[];
  if(caps.roomSummaryReconciliation){const expired=await client.query(`SELECT summary_id,room_id FROM companion_room_summaries WHERE account_id=$1 AND state='RUNNING' AND payload_json->'usage_receipt'->>'state'='RESERVED' AND (payload_json->>'lease_until')::timestamptz<=$2::timestamptz ORDER BY summary_id LIMIT $3`,[accountId,new Date(now).toISOString(),limit]);rows.push(...expired.rows.map(row=>({...row,accountId,kind:'ROOM_SUMMARY_RECONCILE'})));}
  if(caps.roomMediaReconciliation&&rows.length<limit){const expired=await client.query(`SELECT c.call_id FROM call_sessions c
   WHERE c.account_id=$1 AND to_jsonb(c)->>'kind'='ROOM' AND EXISTS (
    SELECT 1 FROM jsonb_each(COALESCE(to_jsonb(c)->'room_payload_json'->'media_usage_receipts','{}'::jsonb)) receipt
    WHERE receipt.value->>'state'='RESERVED'
     AND COALESCE(receipt.value->>'expires_at',receipt.value->'reservation'->>'expires_at')::timestamptz<=$2::timestamptz)
   ORDER BY c.call_id LIMIT $3`,[accountId,new Date(now).toISOString(),limit-rows.length]);
   rows.push(...expired.rows.map(row=>({...row,accountId,kind:'ROOM_MEDIA_RECONCILE'})));}
  // Recover paid reservations independently of current room state/epoch. A stop
  // can cancel the turn before a crashed provider worker settles its usage.
  if((caps.room||caps.roomTurnReconciliation)&&rows.length<limit){const expired=await client.query(`SELECT t.turn_id,t.room_id,t.state FROM companion_room_turns t
   WHERE t.account_id=$1 AND EXISTS (
    SELECT 1 FROM jsonb_each(COALESCE(t.payload_json->'usage_receipts','{}'::jsonb)) receipt
    WHERE receipt.value->>'state'='RESERVED'
     AND CASE WHEN jsonb_typeof(receipt.value->'expires_at')='number'
      THEN (receipt.value->>'expires_at')::numeric<=$2 ELSE false END)
   ORDER BY t.turn_id LIMIT $3`,[accountId,now,limit-rows.length]);
   rows.push(...expired.rows.map(row=>({...row,accountId,kind:'ROOM_RECONCILE'})));}

  const expiredReceipt=`EXISTS (SELECT 1 FROM jsonb_each(COALESCE(payload_json->'usage_receipts','{}'::jsonb)) receipt WHERE receipt.value->>'state'='RESERVED' AND (receipt.value->>'expires_at')::timestamptz<=$3::timestamptz)`;
  if(kinds.length&&rows.length<limit){const result=await client.query(`SELECT job_id,kind,state,lease_until,${expiredReceipt} AS usage_reconcile FROM companion_jobs
   WHERE account_id=$1 AND kind=ANY($2::text[]) AND (state='PENDING' OR (state='RUNNING' AND lease_until<=$3::timestamptz) OR ${expiredReceipt})
   ORDER BY created_at,job_id LIMIT $4`,[accountId,kinds,new Date(now).toISOString(),limit-rows.length]);rows.push(...result.rows.map(row=>({...row,accountId})));}
  if(caps.room&&rows.length<limit){const result=await client.query(`SELECT t.turn_id,t.room_id,t.state FROM companion_room_turns t
   JOIN companion_rooms r ON r.room_id=t.room_id AND r.account_id=t.account_id
   WHERE t.account_id=$1 AND r.state='ACTIVE' AND t.epoch=r.epoch
    AND NOT(t.turn_id::text=ANY($4::text[]))
    AND (t.state='PENDING' OR (t.state='LEASED' AND t.lease_until<=$2))
   ORDER BY t.turn_id LIMIT $3`,[accountId,now,limit-rows.length,rows.filter(r=>r.kind==='ROOM_RECONCILE').map(r=>r.turn_id)]);rows.push(...result.rows.map(row=>({...row,accountId,kind:'ROOM'})));}
  await client.query('COMMIT');return rows;
 }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
}
async function reconcileChain(store,item,now){
 return store.withAccountTransaction(item.accountId,s=>{
  const job=s.companionJobs.get(item.job_id);
  if(job?.kind==='CHAIN_GENERATE')reconcileJobUsage(s,job,now);
  if(job?.kind==='CHAIN_GENERATE'&&job.state==='RUNNING'&&Date.parse(job.lease_until)<=now){job.state='FAILED';job.error_code='CHAIN_LEASE_EXPIRED';job.epoch++;job.version++;job.lease_token=null;job.lease_until=null;job.updated_at=new Date(now).toISOString();}
 },{lockMemory:true,lockDailyUsage:true,companionJobScope:{jobId:item.job_id}});
}
async function runInteractionWorkerOnce({pool,store,config={},providers={},signal,now=Date.now(),executors={}}){
 const caps=capabilities(config,providers);
 if(!Object.values(caps).some(Boolean))return {enabled:false,capabilities:caps,receipts:[],stopped:false};
 const batch=config.batch??5;
 if(!Number.isInteger(batch)||batch<1||batch>20||config.accountIds.length>20)throw Object.assign(new Error('WORKER_CONFIG_INVALID'),{code:'WORKER_CONFIG_INVALID'});
 const retentionReceipts=[];
 if(caps.retention)for(const accountId of [...new Set(config.accountIds)].slice(0,batch)){
  if(signal?.aborted)break;
  try{await store.withAccountTransaction(accountId,()=>{}, {lockMemory:true,interactionRetentionScope:true});retentionReceipts.push({accountId,kind:'INTERACTION_RETENTION',state:'COMPLETED'});}
  catch{retentionReceipts.push({accountId,kind:'INTERACTION_RETENTION',state:'FAILED',error_code:'INTERACTION_RETENTION_FAILED'});}
 }
 const work=[];
 for(const accountId of [...new Set(config.accountIds)]){if(signal?.aborted||work.length===batch)break;work.push(...await scan(pool,accountId,batch-work.length,caps,now));}
 const receipts=[...retentionReceipts];
 const guarded=provider=>Object.fromEntries(['generator','moderator'].map(key=>[key,async (input,metadata)=>{
  if(signal?.aborted)throw new Error('WORKER_STOPPED');
  let value;
  try { value=await provider[key](input,{...metadata,signal}); }
  catch { throw Object.assign(new Error('INTERACTION_PROVIDER_FAILED'),{code:'INTERACTION_PROVIDER_FAILED'}); }
  if(signal?.aborted)throw new Error('WORKER_STOPPED');
  return value;
 }]));
 for(const item of work){
  if(signal?.aborted)break;
  const base={account_id:item.accountId,kind:item.kind,id:item.job_id??item.turn_id??item.call_id??item.summary_id};
  try{
   if(item.kind==='ROOM_SUMMARY_RECONCILE'){
    const settled=await store.withAccountTransaction(item.accountId,s=>reconcileRoomSummariesInStore(s,{accountId:item.accountId,now}),{lockMemory:true,lockDailyUsage:true,roomSummaryScope:{roomId:item.room_id}});
    receipts.push({...base,state:'RECONCILED',settled});continue;
   }
   if(item.kind==='ROOM_MEDIA_RECONCILE'){
    const result=await reconcileRoomCallUsage({store,accountId:item.accountId,callId:item.call_id,now});
    receipts.push({...base,state:'RECONCILED',settled:result.settled});continue;
   }
   if(item.kind==='ROOM_RECONCILE'){
    await reconcileRoomTurnUsage({store,accountId:item.accountId,roomId:item.room_id,turnId:item.turn_id,now});
    receipts.push({...base,state:'RECONCILED'});continue;
   }
   if(item.state==='RUNNING'||item.state==='LEASED'||item.usage_reconcile){
    if(item.kind==='JOURNAL_GENERATE')await reconcileJournalJob({store,accountId:item.accountId,jobId:item.job_id,now});
    else if(item.kind==='CHAIN_GENERATE')await reconcileChain(store,item,now);
    else {
     await reconcileRoomTurnUsage({store,accountId:item.accountId,roomId:item.room_id,turnId:item.turn_id,now});
     await store.withAccountTransaction(item.accountId,s=>{
      const turn=s.companionRoomTurns.get(item.turn_id);
      if(turn?.state==='LEASED'&&turn.lease_until<=now){turn.state='CANCELLED';turn.error_code='ROOM_LEASE_EXPIRED';turn.lease_token=null;turn.lease_owner=null;turn.lease_until=null;s.companionRooms.get(item.room_id).version++;}
     },{lockMemory:true,roomScope:{roomId:item.room_id,turnId:item.turn_id}});
    }
    receipts.push({...base,state:'RECONCILED'});continue;
   }
   if(item.kind==='JOURNAL_GENERATE')await (executors.journal??executeJournalJob)({store,accountId:item.accountId,jobId:item.job_id,...guarded(providers.journal)});
   else if(item.kind==='CHAIN_GENERATE'){const provider=guarded(providers.chain);await (executors.chain??executeChainJob)({store,accountId:item.accountId,jobId:item.job_id,workerId:randomUUID(),generateLine:provider.generator,moderateLine:provider.moderator});}
   else await (executors.room??executeRoomTurn)({store,accountId:item.accountId,roomId:item.room_id,...guarded(providers.room),inputModerator:typeof providers.room?.inputModerator==='function'?(input,meta)=>providers.room.inputModerator(input,{...meta,signal}):null});
   receipts.push({...base,state:'COMPLETED'});
  }catch(error){receipts.push({...base,state:'FAILED',error_code:'INTERACTION_EXECUTION_FAILED'});}
 }
 return {enabled:true,capabilities:caps,receipts,stopped:Boolean(signal?.aborted)};
}
module.exports={getInteractionWorkerCapabilities:capabilities,runInteractionWorkerOnce};
