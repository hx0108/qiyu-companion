'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{Pool}=require('pg');
const {loadCompanionJob}=require('../src/persistence/postgres-companion-jobs');
const url=process.env.QIYU_JOURNAL_RECOVERY_PG_URL;
test('journal recovery uses account and provable story scope in PostgreSQL',{skip:!url&&'isolated PostgreSQL required'},async t=>{
 const parsed=new URL(url);assert.equal(parsed.hostname,'127.0.0.1');assert.equal(parsed.port,'54387');assert.equal(parsed.pathname,'/qiyu_activities_test_journal');
 const pool=new Pool({connectionString:url});let client;t.after(async()=>{if(client){await client.query('ROLLBACK');client.release();}await pool.end();});const a=randomUUID(),b=randomUUID(),c=randomUUID(),act=randomUUID(),msg=randomUUID(),job=randomUUID();
 await pool.query('INSERT INTO accounts(account_id) VALUES($1),($2)',[a,b]);await pool.query('INSERT INTO characters(character_id,account_id) VALUES($1,$2)',[c,a]);
 await pool.query("INSERT INTO companion_activities(activity_id,account_id,character_id,type,domain,state,version,payload_json) VALUES($1,$2,$3,'STORY','FICTION','COMPLETED',1,'{}')",[act,a,c]);
 await pool.query("INSERT INTO companion_activity_messages(message_id,activity_id,account_id,character_id,domain,seq,actor,payload_json,retention_expires_at) VALUES($1,$2,$3,$4,'FICTION',1,'USER','{}',now()+interval '1 day')",[msg,act,a,c]);
 const payload={job_id:job,account_id:a,character_id:c,kind:'JOURNAL_GENERATE',domain:'FICTION',state:'PENDING',sources:[{source_type:'ACTIVITY_MESSAGE',source_id:msg}]};
 await pool.query("INSERT INTO companion_jobs(job_id,account_id,character_id,kind,state,version,epoch,payload_json) VALUES($1,$2,$3,'JOURNAL_GENERATE','PENDING',1,1,$4)",[job,a,c,payload]);
 client=await pool.connect();await client.query('BEGIN');await client.query('SET LOCAL ROLE qiyu_app');await client.query("SELECT set_config('app.account_id',$1,true)",[a]);
 const store={companionJobs:new Map()};await loadCompanionJob(client,store,a,{recovery:{domain:'FICTION',ownerId:c,activityId:act}});assert.equal(store.journalRecoveryJob.job_id,job);
 const other={companionJobs:new Map()};await loadCompanionJob(client,other,a,{recovery:{domain:'FICTION',ownerId:c,activityId:randomUUID()}});assert.equal(other.journalRecoveryJob,null);
 const foreign={companionJobs:new Map()};await loadCompanionJob(client,foreign,b,{recovery:{domain:'FICTION',ownerId:c,activityId:act}});assert.equal(foreign.journalRecoveryJob,null);
});
