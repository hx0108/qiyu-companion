'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{Pool}=require('pg');
const {PostgresStore}=require('../src/persistence/postgres-store');
const {createGame,applyGameAction}=require('../src/domain/interaction-games');
const {applyChainUserLineAndEnqueue,executeChainJob,invalidateChainJobs,enqueueChainJob}=require('../src/domain/interaction-chain-jobs');
const url=process.env.QIYU_ROOMS_PG_URL;
test('088 real PG CHAIN transaction boundaries, replay, failure budget and cancel race',{skip:!url&&'dedicated local PG required'},async()=>{
 const parsed=new URL(url);assert.equal(parsed.hostname,'127.0.0.1');assert.equal(parsed.pathname,'/qiyu_activities_test_rooms');
 const pool=new Pool({connectionString:url}),store=new PostgresStore({pool}),accountId=randomUUID();
 try{
 await pool.query('INSERT INTO accounts(account_id) VALUES($1)',[accountId]);await pool.query('INSERT INTO account_interaction_controls(account_id) VALUES($1)',[accountId]);await pool.query("INSERT INTO required_notices(account_id,type,notice_version,displayed_at) VALUES($1,'AI_IDENTITY','test',now())",[accountId]);
 const setup=async()=>{
  const characterId=randomUUID();await pool.query('INSERT INTO characters(character_id,account_id) VALUES($1,$2)',[characterId,accountId]);
  await pool.query("INSERT INTO persona_versions(character_id,account_id,version,persona_json) VALUES($1,$2,1,'{}'::jsonb)",[characterId,accountId]);
  return store.withAccountTransaction(accountId,s=>{
   const a=createGame(s,{accountId,characterId,type:'CHAIN',contentId:'chain-dev-v1'});
   applyGameAction(s,{accountId,activityId:a.activity_id,expectedVersion:1,idempotencyKey:'start',action:'START'});
   const command={accountId,activityId:a.activity_id,expectedVersion:2,idempotencyKey:'user',action:'USER_LINE',payload:{round:0,text:'synthetic user'}};
   const result=applyChainUserLineAndEnqueue(s,command);return {...result,command};
  },{lockMemory:true});
 };
 const first=await setup();let calls=0;
 const execute=(fixture,generateLine,extra={})=>executeChainJob({store,accountId,jobId:fixture.job.job_id,workerId:'synthetic-worker',generateLine,moderateLine:async()=>({allowed:true}),...extra});
 const done=await execute(first,async()=>{calls++;const row=(await pool.query('SELECT state FROM companion_jobs WHERE job_id=$1',[first.job.job_id])).rows[0];assert.equal(row.state,'RUNNING');return {text:'synthetic character'};});
 assert.equal(done.state,'COMPLETED');assert.equal(calls,1);
 assert.deepEqual(await execute(first,async()=>{throw Error('must not regenerate');}),done);
 const replay=await store.withAccountTransaction(accountId,s=>applyChainUserLineAndEnqueue(s,first.command),{lockMemory:true,activityScope:{activityId:first.command.activityId,clientActionId:'user'},companionJobScope:{activityId:first.command.activityId}});assert.equal(replay.job.job_id,first.job.job_id);
 const actions=(await pool.query('SELECT count(*) AS n FROM companion_activity_actions WHERE activity_id=$1',[first.command.activityId])).rows[0];assert.equal(Number(actions.n),3);
 const second=await setup();let release,started;const entered=new Promise(r=>{started=r;});const wait=new Promise(r=>{release=r;});
 const running=execute(second,async()=>{started();await wait;return {text:'late'};});await entered;
 await store.withAccountTransaction(accountId,s=>{const a=s.companionActivities.get(second.command.activityId);applyGameAction(s,{accountId,activityId:a.activity_id,expectedVersion:a.version,idempotencyKey:'cancel',action:'CANCEL'});invalidateChainJobs(s,{accountId,activityId:a.activity_id});},{lockMemory:true,activityScope:{activityId:second.command.activityId},companionJobScope:{activityId:second.command.activityId}});
 release();await assert.rejects(running,{code:'JOB_LEASE_LOST'});
 const cancelled=(await pool.query('SELECT state FROM companion_jobs WHERE job_id=$1',[second.job.job_id])).rows[0];assert.equal(cancelled.state,'CANCELLED');
 const third=await setup();let failures=0;
 for(let i=0;i<3;i++)await assert.rejects(execute(third,async()=>{failures++;throw Error('synthetic provider failure');}),/synthetic provider failure/);
 await assert.rejects(execute(third,async()=>{failures++;return {text:'should not call'};}),{code:'CHAIN_RETRIES_EXHAUSTED'});assert.equal(failures,3);
 const failed=(await pool.query('SELECT payload_json FROM companion_jobs WHERE job_id=$1',[third.job.job_id])).rows[0].payload_json;assert.equal(failed.state,'FAILED');assert.equal(failed.error_code,'CHAIN_RETRIES_EXHAUSTED');assert.equal(failed.attempts,3);
 await store.withAccountTransaction(accountId,s=>{const c=s.characters.get(first.activity.character_id);c.status='ARCHIVED';c.active_slot=null;c.version++;},{lockMemory:true});
 const fourth=await setup();let unblock,notify;const announced=new Promise(r=>{notify=r;}),blocked=new Promise(r=>{unblock=r;});
 const archivedRun=execute(fourth,async()=>{notify();await blocked;return {text:'archive late'};});await announced;
 await store.withAccountTransaction(accountId,s=>{const c=s.characters.get(fourth.activity.character_id);c.status='ARCHIVED';c.active_slot=null;c.version++;},{lockMemory:true});
 unblock();await assert.rejects(archivedRun,{code:'JOB_LEASE_LOST'});
 assert.equal((await pool.query('SELECT state FROM companion_jobs WHERE job_id=$1',[fourth.job.job_id])).rows[0].state,'CANCELLED');
 const fifth=await setup();await assert.rejects(execute(fifth,async()=>({text:'denied'}),{moderateLine:async()=>({allowed:false})}),{code:'CHAIN_OUTPUT_REJECTED'});
 assert.equal((await pool.query('SELECT state FROM companion_jobs WHERE job_id=$1',[fifth.job.job_id])).rows[0].state,'FAILED');
 const checkpoint=(await pool.query('SELECT payload_json FROM companion_activities WHERE activity_id=$1',[fifth.command.activityId])).rows[0].payload_json.checkpoint_json;assert.equal(checkpoint.turns.length,1);
 await store.withAccountTransaction(accountId,s=>{
  const a=s.companionActivities.get(fifth.command.activityId);applyGameAction(s,{accountId,activityId:a.activity_id,expectedVersion:a.version,idempotencyKey:'pause',action:'PAUSE'});
 },{lockMemory:true,activityScope:{activityId:fifth.command.activityId}});
 await store.withAccountTransaction(accountId,s=>{
  const a=s.companionActivities.get(fifth.command.activityId);applyGameAction(s,{accountId,activityId:a.activity_id,expectedVersion:a.version,idempotencyKey:'resume',action:'RESUME'});enqueueChainJob(s,{accountId,activityId:a.activity_id});
 },{lockMemory:true,activityScope:{activityId:fifth.command.activityId},companionJobScope:{activityId:fifth.command.activityId}});
 let resumedCalls=0;await assert.rejects(execute(fifth,async()=>{resumedCalls++;return {text:'must not regenerate'};}),{code:'CHAIN_RESULT_UNKNOWN'});assert.equal(resumedCalls,0);
 const resumed=(await pool.query('SELECT state,payload_json FROM companion_jobs WHERE job_id=$1',[fifth.job.job_id])).rows[0];assert.equal(resumed.state,'FAILED');assert.equal(resumed.payload_json.error_code,'CHAIN_RESULT_UNKNOWN');
 }finally{await pool.end();}
});
