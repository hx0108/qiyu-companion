'use strict';
const test=require('node:test'); const assert=require('node:assert/strict'); const {randomUUID}=require('node:crypto'); const {Pool}=require('pg'); const {PostgresStore}=require('../src/persistence/postgres-store');
const url=process.env.QIYU_CHARACTER_SCOPE_PG_URL;
test('real PG character slot mapping and memory source lifecycle', {skip:!url},async()=>{
 const parsed=new URL(url); assert.equal(parsed.hostname,'127.0.0.1'); assert.match(parsed.pathname,/^\/qiyu_character_scope_test_/);
 const pool=new Pool({connectionString:url}); const store=new PostgresStore({pool}); const a=randomUUID(),c=randomUUID(),v=randomUUID(),m=randomUUID();
 try {
 await pool.query("INSERT INTO accounts(account_id,age_status) VALUES($1,'AGE_PASS')",[a]);
 await pool.query('INSERT INTO account_interaction_controls(account_id) VALUES($1)',[a]);
 await pool.query("INSERT INTO required_notices(account_id,type,notice_version,displayed_at) VALUES($1,'AI_IDENTITY','test',now())",[a]);
 await pool.query('INSERT INTO characters(character_id,account_id) VALUES($1,$2)',[c,a]);
 await pool.query("INSERT INTO conversations(conversation_id,account_id,character_id,retention_expires_at) VALUES($1,$2,$3,now()+interval '1 day')",[v,a,c]);
 await pool.query("INSERT INTO messages(message_id,conversation_id,actor,content_ciphertext,retention_expires_at) VALUES($1,$2,'USER',convert_to('我喜欢喝茶','UTF8'),now()+interval '1 day')",[m,v]);
 await pool.query("INSERT INTO automatic_memory_jobs(message_id,account_id,preference_version,revocation_epoch,mode) VALUES($1,$2,0,0,'active')",[m,a]);
 await pool.query("INSERT INTO conversation_summary_jobs(job_id,account_id,conversation_id,source_to_id,captured_revocation_epoch,state,next_attempt_at) VALUES($1,$2,$3,$4,0,'PENDING',now())",[randomUUID(),a,v,m]);
 const load=()=>store.withAutomaticMemoryTransaction(a,tx=>tx.loadSource(m));
 const first=await load(); assert.ok(first); const version=first.conversations.get(v).character_version;
 const access={accountId:a,conversationId:v,characterId:c,revocationEpoch:0,characterVersion:version};
 assert.equal(await store.checkRealtimeAccess(access),true);
 const mediaId=randomUUID();
 await store.withAccountTransaction(a,s=>s.mediaJobs.set(mediaId,{job_id:mediaId,account_id:a,character_id:c,conversation_id:v,type:'IMAGE_GENERATION',state:'PENDING',attempts:1,character_version:version}));
 await store.withAccountTransaction(a,s=>{assert.equal(s.mediaJobs.get(mediaId).character_version,version);s.mediaJobs.get(mediaId).state='RUNNING';});
 assert.equal(Number((await pool.query('SELECT character_version FROM media_jobs WHERE job_id=$1',[mediaId])).rows[0].character_version),version);

 await store.withAccountTransaction(a,s=>{assert.equal(s.characters.get(c).active_slot,1);s.characters.get(c).status='ARCHIVED';s.characters.get(c).version++;},{lockMemory:true});
 assert.equal(await load(),undefined);
 await assert.rejects(store.checkRealtimeAccess(access),{code:'RESOURCE_NOT_FOUND'});
 await store.withAccountTransaction(a,s=>{assert.equal(s.characters.get(c).active_slot,null);s.characters.get(c).status='ACTIVE';s.characters.get(c).version++;},{lockMemory:true});
 assert.equal((await pool.query('SELECT state FROM automatic_memory_jobs WHERE message_id=$1',[m])).rows[0].state,'CANCELLED');
 assert.equal((await pool.query('SELECT state FROM conversation_summary_jobs WHERE account_id=$1',[a])).rows[0].state,'CANCELLED');
 const restored=await load();assert.ok(restored.conversations.get(v).character_version>version);
 await assert.rejects(store.checkRealtimeAccess(access),{code:'REALTIME_CONTEXT_CHANGED'});
 assert.equal(await store.checkRealtimeAccess({...access,characterVersion:restored.conversations.get(v).character_version}),true);
 await store.withAccountTransaction(a,async s=>{
   let calls=0;
   const job=s.mediaJobs.get(mediaId);
   await require('../src/domain/image-job-advance').advanceImageJob(s,s.account(a),job,{imageGenerator:{async query(){calls++;throw new Error('must not call provider');}}});
   assert.equal(calls,0);assert.equal(job.state,'FAILED');assert.equal(job.failure_code,'CHARACTER_SCOPE_CHANGED');
 });
 assert.equal((await pool.query('SELECT state FROM media_jobs WHERE job_id=$1',[mediaId])).rows[0].state,'FAILED');

 await store.withAccountTransaction(a,s=>assert.equal(s.characters.get(c).active_slot,1));
 const validId=randomUUID();
 await store.withAccountTransaction(a,s=>s.mediaJobs.set(validId,{job_id:validId,account_id:a,character_id:c,conversation_id:v,type:'IMAGE_GENERATION',state:'COMPLETED',attempts:1,character_version:s.characters.get(c).version}));
 assert.equal((await pool.query('SELECT state FROM media_jobs WHERE job_id=$1',[validId])).rows[0].state,'COMPLETED');
 const raceId=randomUUID();
 await store.withAccountTransaction(a,s=>s.mediaJobs.set(raceId,{job_id:raceId,account_id:a,character_id:c,conversation_id:v,type:'IMAGE_GENERATION',state:'RUNNING',attempts:1,character_version:s.characters.get(c).version}));
 let loaded, resume;
 const ready=new Promise(resolve=>{loaded=resolve;});
 const barrier=new Promise(resolve=>{resume=resolve;});
 const publishing=store.withAccountTransaction(a,async s=>{loaded();await barrier;s.mediaJobs.get(raceId).state='COMPLETED';});
 const rejected=assert.rejects(publishing,{code:'CHARACTER_SCOPE_CHANGED'});
 await ready;
 try { await store.withAccountTransaction(a,s=>{s.characters.get(c).status='ARCHIVED';s.characters.get(c).version++;},{lockMemory:true}); }
 finally { resume(); }
 await rejected;
 assert.equal((await pool.query('SELECT state FROM media_jobs WHERE job_id=$1',[raceId])).rows[0].state,'RUNNING');

 }finally{await pool.end();}
});
