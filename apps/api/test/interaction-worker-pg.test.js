'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{Pool}=require('pg');
const {PostgresStore}=require('../src/persistence/postgres-store');
const {runInteractionWorkerOnce}=require('../src/domain/interaction-worker');
const {enqueueJournalJob,claimJournalJob}=require('../src/domain/interaction-journal-jobs');
const {journalSourceResolver}=require('../src/domain/interaction-journal-sources');
const {createRoom,acceptRoomInput}=require('../src/domain/room-service');
const url=process.env.QIYU_JOURNAL_PG_URL;
test('real PG bounded worker completes grounded journal and one room speaker, then reconciles expiry',{skip:!url&&'dedicated PG absent'},async()=>{
 const parsed=new URL(url);assert.equal(parsed.hostname,'127.0.0.1');assert.match(parsed.pathname,/^\/qiyu_activities_test_journal/);const pool=new Pool({connectionString:url}),store=new PostgresStore({pool});
 try{
 const account=randomUUID(),ids=[randomUUID(),randomUUID()],conversation=randomUUID(),message=randomUUID();
 await pool.query('INSERT INTO accounts(account_id) VALUES($1)',[account]);await pool.query('INSERT INTO account_interaction_controls(account_id) VALUES($1)',[account]);await pool.query("INSERT INTO required_notices(account_id,type,notice_version,displayed_at) VALUES($1,'AI_IDENTITY','test',now())",[account]);
 for(const id of ids){await pool.query('INSERT INTO characters(character_id,account_id,active_persona_version) VALUES($1,$2,1)',[id,account]);await pool.query("INSERT INTO persona_versions(character_id,account_id,version,state,persona_json) VALUES($1,$2,1,'STABLE','{}')",[id,account]);}
 await pool.query("INSERT INTO conversations(conversation_id,account_id,character_id,retention_expires_at) VALUES($1,$2,$3,now()+interval '1 day')",[conversation,account,ids[0]]);
 await pool.query("INSERT INTO messages(message_id,conversation_id,actor,content_ciphertext,retention_expires_at) VALUES($1,$2,'USER',convert_to('synthetic evidence','UTF8'),now()+interval '1 day')",[message,conversation]);
 const enqueue=s=>enqueueJournalJob(s,{accountId:account,characterId:ids[0],sources:[{source_type:'MESSAGE',source_id:message}],sourceResolver:journalSourceResolver(s,{accountId:account,characterId:ids[0]})});
 const job=await store.withAccountTransaction(account,enqueue,{lockMemory:true});
 const room=await store.withAccountTransaction(account,s=>{const r=createRoom(s,{accountId:account,characterIds:ids});acceptRoomInput(s,{accountId:account,roomId:r.room_id,clientActionId:'worker-input',text:'synthetic question'});return r;},{lockMemory:true});
 let journalCalls=0,roomCalls=0;
 const providers={journal:{generator:async()=>{journalCalls++;return [{kind:'FACT',text:'synthetic evidence',source_keys:[`MESSAGE:${message}`]}];},moderator:async()=>({allowed:true})},room:{generator:async()=>{roomCalls++;return {text:'synthetic room answer',usage:{input_tokens:10}};},moderator:async()=>({allowed:true})}};
 const config={enabled:true,environment:'development',accountIds:[account],batch:2};
 const disabled=await runInteractionWorkerOnce({pool,store,config});assert.equal(disabled.enabled,false);
 const result=await runInteractionWorkerOnce({pool,store,config,providers});assert.deepEqual(result.receipts.map(x=>x.state),['COMPLETED','COMPLETED']);assert.equal(journalCalls,1);assert.equal(roomCalls,1);
 assert.equal((await pool.query('SELECT state FROM companion_jobs WHERE job_id=$1',[job.job_id])).rows[0].state,'COMPLETED');
 const turn=(await pool.query('SELECT payload_json FROM companion_room_turns WHERE room_id=$1',[room.room_id])).rows[0].payload_json;assert.equal(turn.index,1);assert.equal(turn.state,'PENDING');
 const stale=await store.withAccountTransaction(account,enqueue,{lockMemory:true});await store.withAccountTransaction(account,s=>claimJournalJob(s,{accountId:account,jobId:stale.job_id,workerId:'expired',now:0,leaseMs:1000}),{lockMemory:true,companionJobScope:{jobId:stale.job_id}});
 const reconciled=await runInteractionWorkerOnce({pool,store,config:{...config,batch:1},providers:{journal:providers.journal}});assert.equal(reconciled.receipts[0].state,'RECONCILED');assert.equal(journalCalls,1);
 const {createGame,applyGameAction}=require('../src/domain/interaction-games');
 const {applyChainUserLineAndEnqueue}=require('../src/domain/interaction-chain-jobs');
 const chain=await store.withAccountTransaction(account,s=>{
  const activity=createGame(s,{accountId:account,characterId:ids[0],type:'CHAIN',contentId:'chain-dev-v1'});
  applyGameAction(s,{accountId:account,activityId:activity.activity_id,expectedVersion:1,idempotencyKey:'start',action:'START'});
  return applyChainUserLineAndEnqueue(s,{accountId:account,activityId:activity.activity_id,expectedVersion:2,idempotencyKey:'line',action:'USER_LINE',payload:{round:0,text:'synthetic line'}});
 },{lockMemory:true});
 const chainResult=await runInteractionWorkerOnce({pool,store,config,providers:{chain:{generator:async()=>({text:'synthetic character line'}),moderator:async()=>({allowed:true})}}});
 assert.equal(chainResult.receipts.length,1);assert.equal(chainResult.receipts[0].state,'COMPLETED');
 assert.equal((await pool.query('SELECT state FROM companion_jobs WHERE job_id=$1',[chain.job.job_id])).rows[0].state,'COMPLETED');
 const orphan=await store.withAccountTransaction(account,enqueue,{lockMemory:true});
 const {reserveJobUsage}=require('../src/domain/companion-job-usage');
 const {cancelJournalJob}=require('../src/domain/interaction-journal-jobs');
 const yesterday=new Date(Date.now()-86400000);
 const receipt=await store.withAccountTransaction(account,s=>{
  const lease=claimJournalJob(s,{accountId:account,jobId:orphan.job_id,workerId:'crashed',now:yesterday.getTime(),leaseMs:1000});
  const j=s.companionJobs.get(orphan.job_id);reserveJobUsage(s,j,lease.lease_token,{text:'synthetic'},lease.lease_until,yesterday);
  cancelJournalJob(s,{accountId:account,jobId:j.job_id,expectedVersion:j.version});return j.usage_receipts[lease.lease_token];
 },{lockMemory:true,lockDailyUsage:true,companionJobScope:{jobId:orphan.job_id}});
 const recovered=await runInteractionWorkerOnce({pool,store,config,providers:{journal:providers.journal}});assert.equal(recovered.receipts[0].state,'RECONCILED');
 const old=(await pool.query('SELECT reserved_input_tokens,billed_input_tokens FROM daily_chat_usage WHERE account_id=$1 AND usage_date=$2',[account,receipt.reservation.usage_date])).rows[0];assert.equal(Number(old.reserved_input_tokens),0);assert.equal(Number(old.billed_input_tokens),receipt.reservation.reservation_tokens);
 assert.equal((await pool.query('SELECT state FROM companion_jobs WHERE job_id=$1',[orphan.job_id])).rows[0].state,'CANCELLED');
 }finally{await pool.end();}
});
