'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{Pool}=require('pg');
const {PostgresStore}=require('../src/persistence/postgres-store');const jobs=require('../src/domain/interaction-journal-jobs');const url=process.env.QIYU_JOURNAL_PG_URL;
test('086 job transactions reload, reject double claim and isolate accounts',{skip:!url&&'dedicated PG absent'},async()=>{
 const parsed=new URL(url);assert.equal(parsed.hostname,'127.0.0.1');assert.match(parsed.pathname,/^\/qiyu_activities_test_journal/);const pool=new Pool({connectionString:url});
 try{const account=randomUUID(),character=randomUUID(),source=randomUUID();await pool.query('INSERT INTO accounts(account_id) VALUES($1)',[account]);await pool.query('INSERT INTO account_interaction_controls(account_id) VALUES($1)',[account]);await pool.query("INSERT INTO required_notices(account_id,type,notice_version,displayed_at) VALUES($1,'AI_IDENTITY','test',now())",[account]);await pool.query('INSERT INTO characters(character_id,account_id) VALUES($1,$2)',[character,account]);
 const store=new PostgresStore({pool});const resolve=()=>({account_id:account,character_id:character,domain:'PRIVATE_REAL',version:1,revocation_epoch:0,text:'synthetic'});
 const created=await store.withAccountTransaction(account,async s=>jobs.enqueueJournalJob(s,{accountId:account,characterId:character,sources:[{source_type:'MESSAGE',source_id:source}],sourceResolver:resolve}));
 // companionJobScope locks the account before loading. A rendezvous inside
 // that transaction prevents the second claimant from ever reaching it.
 let release;const barrier=new Promise(r=>release=r);
 const claim=async workerId=>{
  await barrier;
  return store.withAccountTransaction(account,s=>jobs.claimJournalJob(s,{accountId:account,jobId:created.job_id,workerId}),{companionJobScope:{jobId:created.job_id}});
 };
 const peers=[claim('a'),claim('b')];release();
 const attempts=await Promise.allSettled(peers);
 assert.equal(attempts.filter(r=>r.status==='fulfilled').length,1);
 assert.equal(attempts.find(r=>r.status==='rejected').reason.code,'JOB_NOT_PENDING');
 const winner=(await pool.query('SELECT payload_json FROM companion_jobs WHERE job_id=$1',[created.job_id])).rows[0].payload_json;
 assert.equal(winner.attempts,1);
 assert.equal(winner.lease_token,attempts.find(r=>r.status==='fulfilled').value.lease_token);
 const lease=attempts.find(r=>r.status==='fulfilled').value;
 await store.withAccountTransaction(account,async s=>jobs.commitJournalJob(s,{accountId:account,jobId:created.job_id,leaseToken:lease.lease_token,epoch:lease.epoch,paragraphs:[{kind:'FACT',text:'synthetic',source_keys:[`MESSAGE:${source}`]}],sourceResolver:resolve}),{companionJobScope:{jobId:created.job_id}});
 const row=(await pool.query('SELECT state FROM companion_jobs WHERE job_id=$1',[created.job_id])).rows[0];assert.equal(row.state,'COMPLETED');
 const durable=(await pool.query('SELECT payload_json FROM companion_jobs WHERE job_id=$1',[created.job_id])).rows[0].payload_json;
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM companion_journal_entries WHERE entry_id=$1',[durable.result_entry_id])).rows[0].n,1);
 const stale=await store.withAccountTransaction(account,s=>jobs.enqueueJournalJob(s,{accountId:account,characterId:character,sources:[{source_type:'MESSAGE',source_id:source}],sourceResolver:resolve}));
 const staleLease=await store.withAccountTransaction(account,s=>jobs.claimJournalJob(s,{accountId:account,jobId:stale.job_id,workerId:'late'}),{companionJobScope:{jobId:stale.job_id}});
 const countBefore=(await pool.query('SELECT count(*)::int AS n FROM companion_journal_entries WHERE account_id=$1',[account])).rows[0].n;
 await assert.rejects(store.withAccountTransaction(account,s=>jobs.commitJournalJob(s,{accountId:account,jobId:stale.job_id,leaseToken:staleLease.lease_token,epoch:staleLease.epoch,paragraphs:[{kind:'FACT',text:'synthetic',source_keys:[`MESSAGE:${source}`]}],sourceResolver:()=>({...resolve(),version:2})}),{lockMemory:true,companionJobScope:{jobId:stale.job_id}}),/JOURNAL_SOURCE_INVALID/);
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM companion_journal_entries WHERE account_id=$1',[account])).rows[0].n,countBefore);
 assert.equal((await pool.query('SELECT state FROM companion_jobs WHERE job_id=$1',[stale.job_id])).rows[0].state,'RUNNING');
 const {invalidateJournalSources}=require('../src/persistence/postgres-journal-invalidation');
 const redact=await pool.connect();try{await redact.query('BEGIN');await redact.query('SET LOCAL ROLE qiyu_app');await redact.query("SELECT set_config('app.account_id',$1,true)",[account]);await invalidateJournalSources(redact,account,[{source_type:'MESSAGE',source_id:source}]);await redact.query('COMMIT');}finally{redact.release();}
 const redacted=(await pool.query('SELECT payload_json FROM companion_journal_entries WHERE entry_id=$1',[durable.result_entry_id])).rows[0].payload_json;
 assert.equal(redacted.paragraphs[0].text,null);assert.equal(redacted.state,'NEEDS_REVIEW');assert.equal(redacted.version,2);
 const c=await pool.connect();try{await c.query('BEGIN');await c.query('SET LOCAL ROLE qiyu_app');await c.query("SELECT set_config('app.account_id',$1,true)",[randomUUID()]);assert.equal((await c.query('SELECT * FROM companion_jobs WHERE job_id=$1',[created.job_id])).rows.length,0);await c.query('ROLLBACK');}finally{c.release();}
 }finally{await pool.end();}
});
