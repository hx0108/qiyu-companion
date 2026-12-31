'use strict';
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { Pool } = require('pg');
const { PostgresStore } = require('../src/persistence/postgres-store');
const { PostgresAssetEmbeddingRepository } = require('../src/persistence/postgres-asset-embedding-repository');
const { deterministicEmbedding } = require('../src/domain/asset-embedding-worker');
const { deleteMemory, VECTOR, RECEIPT } = require('../src/domain/memory-deletion');
const { deletionReceipt } = require('../src/domain/deletion-orchestration');
const { runMemoryDeletionCleanup } = require('../src/persistence/postgres-memory-deletion');
const { loadLedgerJobs, replayIntoStore } = require('../scripts/run-deletion-ledger-replay');

const primary = process.env.QIYU_PG_TEST_DATABASE_URL;
const backup = process.env.QIYU_MEMORY_RESTORE_TEST_DATABASE_URL;
// Optionally exercise a real logical backup in a new database. Never write
// an archive to the filesystem or restore into an existing target.
async function restoreSnapshot(source) {
  const {spawnSync} = require('node:child_process');
  const fs = require('node:fs');
  const lab = process.env.CAPACITY_LAB;
  assert.match(lab,/^\/var\/tmp\/qiyu-cap31\.[A-Za-z0-9]{8}$/);
  assert.equal(fs.realpathSync(lab),lab);
  const from = new URL(primary);
  assert.equal(from.host,'127.0.0.1:55459');
  assert.match(from.pathname,/^\/qiyu_[a-f0-9]{12}_test$/);
  assert.equal(from.search,'');
  const {rows:[server]} = await source.pool.query(
    "SELECT current_setting('data_directory') AS dir, current_setting('listen_addresses') AS host, current_database() AS db");
  assert.deepEqual(server,{dir:lab+'/run/data',host:'127.0.0.1',db:from.pathname.slice(1)});
  const env={PGHOST:from.hostname,PGPORT:from.port,PGUSER:from.username,PGPASSWORD:decodeURIComponent(from.password),
    LD_LIBRARY_PATH:lab+'/usr/lib/x86_64-linux-gnu',LC_ALL:'C'};
  function command(tool,args,input) {
    const result=spawnSync(lab+'/usr/lib/postgresql/16/bin/'+tool,args,
      {input,env,timeout:40000,maxBuffer:32*1024*1024});
    assert.equal(result.status,0,tool+' failed '+(result.error?.code || result.status));
    return result.stdout;
  }
  const archive=command('pg_dump',['-w','-Fc','-d',server.db]);
  assert.equal(archive.subarray(0,5).toString(),'PGDMP');
  const db='qiyu_restore_'+randomUUID().replaceAll('-','')+'_test';
  await source.pool.query('CREATE DATABASE '+db+' TEMPLATE template0');
  command('pg_restore',['-w','--single-transaction','--exit-on-error','-d',db],archive);
  return new URL('/'+db,from).toString();
}
function open(url) {
  const parsed = new URL(url);
  assert.equal(parsed.hostname,'127.0.0.1');
  assert.match(parsed.pathname,/^\/[a-z0-9_]+_test(?:_[a-z0-9_]+)?$/i);
  assert.equal(parsed.searchParams.has('host'),false);
  const pool = new Pool({connectionString:url,max:5,statement_timeout:10000});
  return {pool,store:new PostgresStore({pool}),embeddingRepository:new PostgresAssetEmbeddingRepository({pool})};
}

function ids() {
  return Object.fromEntries(['a','c','v','m','asset','other','pending','running'].map(k=>[k,randomUUID()]));
}

async function seed({pool},{a,c,v,m,asset,other,pending,running}) {
  await pool.query('INSERT INTO accounts(account_id) VALUES($1)',[a]);
  await pool.query('INSERT INTO account_interaction_controls(account_id) VALUES($1)',[a]);
  await pool.query("INSERT INTO required_notices(account_id,type,notice_version,displayed_at) VALUES($1,'AI_IDENTITY','test',now())",[a]);
  await pool.query('INSERT INTO characters(character_id,account_id) VALUES($1,$2)',[c,a]);
  await pool.query("INSERT INTO conversations(conversation_id,account_id,character_id,retention_expires_at) VALUES($1,$2,$3,now()+interval '1 day')",[v,a,c]);
  await pool.query("INSERT INTO messages(message_id,conversation_id,actor,content_ciphertext,retention_expires_at) VALUES($1,$2,'USER',convert_to('我喜欢喝茶','UTF8'),now()+interval '1 day')",[m,v]);
  for (const id of [asset,other]) {
    const target = id === asset;
    const value = {fact_key:target ? 'user.preference.drink:tea' : 'user.preference.drink:coffee',fact_value:'like'};
    const text = target ? '我喜欢喝茶' : '我喜欢喝咖啡';
    await pool.query(`INSERT INTO relationship_assets(asset_id,account_id,character_id,type,value_json,display_text,state,index_state,activation_actor,automatic_source_message_id,automatic_policy_version)
      VALUES ($1,$2,$3,'PREFERENCE',$4,$5,'ACTIVE','READY',$6,$7,$8)`,[id,a,c,value,text,target?'SYSTEM':'USER',target?m:null,target?'v2':null]);
    await pool.query(`INSERT INTO relationship_asset_embeddings(asset_id,account_id,character_id,embedding_model_version,embedding)
      VALUES ($1,$2,$3,'synthetic-256',$4::vector)`,[id,a,c,JSON.stringify(deterministicEmbedding(text))]);
  }
  await pool.query(`INSERT INTO asset_embedding_jobs(job_id,account_id,character_id,asset_id,asset_version,state,next_attempt_at,lease_expires_at) VALUES
    ($1,$3,$4,$5,1,'PENDING',now(),NULL),($2,$3,$4,$5,1,'PROCESSING',now(),now()+interval '5 minutes')`,[pending,running,a,c,asset]);
}

async function revoke({store},{a,asset}) {
  return store.withAccountTransaction(a,scoped=>deleteMemory({
    store:scoped,account:scoped.account(a),scope:'RELATIONSHIP_ASSET',id:asset
  }),{lockMemory:true});
}

function cleanup(db,{a},store=db.store) {
  return runMemoryDeletionCleanup({store,embeddingRepository:db.embeddingRepository,
    discoverAccounts:async(sql,values)=>(await db.pool.query(sql,values)).rows.map(r=>r.account_id).filter(id=>id===a)});
}

async function inspect({pool,store},{a,m,asset,other},expected) {
  const active=await pool.query(`SELECT s.asset_id,s.state,vector_dims(e.embedding) AS dims
    FROM relationship_assets s LEFT JOIN relationship_asset_embeddings e USING (asset_id,account_id,character_id)
    WHERE s.account_id=$1`,[a]);
  assert.equal(active.rows.length,2);
  assert.deepEqual(active.rows.find(r=>r.asset_id===other),{asset_id:other,state:'ACTIVE',dims:256});
  assert.deepEqual(active.rows.find(r=>r.asset_id===asset),{asset_id:asset,state:expected==='active'?'ACTIVE':'DELETED',dims:expected==='cleaned'?null:256});
  const jobs=await pool.query('SELECT state,lease_expires_at FROM asset_embedding_jobs WHERE account_id=$1 AND asset_id=$2',[a,asset]);
  assert.deepEqual(jobs.rows.map(row=>row.state).sort(),expected==='cleaned'?['CANCELLED','CANCELLED']:['PENDING','PROCESSING']);
  if (expected==='cleaned') assert.ok(jobs.rows.every(row=>row.lease_expires_at===null));
  return store.withAccountTransaction(a,scoped=>{
    assert.equal(scoped.account(a).revocation_epoch,expected==='active'?0:1);
    assert.equal(scoped.messages.get(m).text,'我喜欢喝茶');
    assert.equal(Boolean(scoped.messages.get(m).memory_revoked_at),expected!=='active');
    assert.equal(scoped.deletionJobs.size,expected==='active'?0:1);
    if (expected==='active') return null;
    const [job] = scoped.deletionJobs.values();
    const receipt = deletionReceipt(scoped,job);
    assert.equal(job.receipt_version,RECEIPT);
    assert.equal(receipt.state,'IN_PROGRESS');
    assert.equal(receipt.physical_cleanup_state,'NEEDS_REVIEW');
    assert.equal(receipt.progress_verified,true);
    assert.equal(receipt.completed_targets,expected==='cleaned'?1:0);
    assert.equal(receipt.pending_targets,expected==='cleaned'?1:2);
    const audit=receipt.targets.find(t=>t.target_type==='RELATIONSHIP_ASSET');
    assert.equal(audit.state,'PENDING');
    assert.equal(audit.attempts,0);
    assert.equal(audit.last_error_code,'AUDIT_BODY_REVIEW_REQUIRED');
    assert.equal(audit.provider_receipt,null);
    const vector=receipt.targets.find(t=>t.target_type===VECTOR);
    assert.equal(vector.target_ref,asset);
    assert.equal(vector.state,expected==='cleaned'?'COMPLETED':'PENDING');
    if (expected!=='cleaned') assert.equal(vector.provider_receipt,null);
    return {jobId:job.deletion_job_id,deadline:receipt.backup_deadline,proof:JSON.parse(vector.provider_receipt)};
  },{lockMemory:true});
}

async function checkAfterRestart(url,fixture,jobId) {
  const child=fork(__filename,['inspect'],{env:{QIYU_PG_TEST_DATABASE_URL:url},execArgv:[],timeout:25000,windowsHide:true});
  const exit=once(child,'exit');
  child.send({fixture,jobId});
  const [code]=await exit;
  assert.equal(code,0,'cleaned vector and pending review must survive a fresh Node process');
}

if (process.argv[2]==='inspect' && process.send) {
  process.once('message',async({fixture,jobId})=>{
    const db=open(primary);
    try {
      const evidence=await inspect(db,fixture,'cleaned');
      assert.equal(evidence.jobId,jobId);
      assert.equal(evidence.proof.checked,'POSTGRES_EMBEDDINGS_AND_JOBS');
    } finally {
      await db.pool.end();
      process.disconnect();
    }
  });
} else {
  const test=require('node:test');
  test('T20 dry-run never opens a writable target transaction or seeds a development account',async()=>{
    const ledgerJobs=[{account_id:randomUUID(),deletion_job_id:randomUUID(),scope:'RELATIONSHIP_ASSET',
      state:'IN_PROGRESS',online_disabled_at:new Date().toISOString()}];
    const targetStore={withAccountTransaction(){assert.fail('dry run opened a writable account scope');}};
    const report=await replayIntoStore({targetStore,ledgerJobs,apply:false});
    assert.equal(report.applied_count,0);
    assert.equal(report.skipped[0].reason,'DRY_RUN');
  });
  test('T20 PG vector cleanup revokes only matching jobs, retains audit review and survives process restart',
    {skip:!primary,timeout:60000},async t=>{
      const db=open(primary);
      t.after(()=>db.pool.end());
      const fixture=ids();
      await seed(db,fixture);
      await inspect(db,fixture,'active');
      const {deletion_job:job}=await revoke(db,fixture);
      await inspect(db,fixture,'revoked');
      const passes=await Promise.all([cleanup(db,fixture),cleanup(db,fixture)]);
      assert.deepEqual(passes.sort(),[0,1]);
      assert.equal(await cleanup(db,fixture),0);
      const evidence=await inspect(db,fixture,'cleaned');
      assert.equal(evidence.jobId,job.deletion_job_id);
      assert.equal(evidence.proof.vector_state,'REMOVED');
      assert.equal(evidence.proof.checked,'POSTGRES_EMBEDDINGS_AND_JOBS');
      assert.equal(evidence.proof.cancelled_jobs,2);
      assert.ok(Number.isFinite(Date.parse(evidence.proof.completed_at)));
      await checkAfterRestart(primary,fixture,evidence.jobId);
    });

  test('T20 PG interrupted receipt rolls back independently, next cleanup verifies absence',
    {skip:!primary,timeout:60000},async t=>{
      const db=open(primary);
      t.after(()=>db.pool.end());
      const fixture=ids();
      await seed(db,fixture);
      await revoke(db,fixture);
      const interrupted={withAccountTransaction:(id,work,options)=>db.store.withAccountTransaction(id,async scoped=>{
        assert.equal(await work(scoped),1);
        throw new Error('SIMULATED_RECEIPT_INTERRUPTION');
      },options)};
      await assert.rejects(cleanup(db,fixture,interrupted),/SIMULATED_RECEIPT_INTERRUPTION/);
      const lost=await db.pool.query('SELECT state,provider_receipt FROM deletion_targets WHERE account_id=$1 AND target_type=$2',[fixture.a,VECTOR]);
      assert.deepEqual(lost.rows,[{state:'PENDING',provider_receipt:null}]);
      assert.equal((await db.pool.query('SELECT 1 FROM relationship_asset_embeddings WHERE asset_id=$1',[fixture.asset])).rowCount,0);
      assert.equal(await cleanup(db,fixture),1);
      const evidence=await inspect(db,fixture,'cleaned');
      assert.equal(evidence.proof.vector_state,'VERIFIED_ABSENT');
      assert.equal(evidence.proof.cancelled_jobs,0);
    });

  test('T20 PG replays committed revocation into a separate pre-deletion database without inventing cleanup proof',
    {skip:!primary || !backup,timeout:60000},async t=>{
      assert.notEqual(new URL(primary).pathname,new URL(backup).pathname);
      const source=open(primary);
      t.after(()=>source.pool.end());
      const fixture=ids();
      await seed(source,fixture);
      const logical=process.env.QIYU_MEMORY_LAB_LOGICAL_RESTORE==='1';
      const targetUrl=logical ? await restoreSnapshot(source) : backup;
      const restored=open(targetUrl);
      t.after(()=>restored.pool.end());
      if (!logical) await seed(restored,fixture);
      else t.diagnostic('PG16 pg_dump and pg_restore completed in fresh template0 clone');
      await inspect(restored,fixture,'active');
      const {deletion_job:job}=await revoke(source,fixture);
      assert.equal(await cleanup(source,fixture),1);
      const original=await inspect(source,fixture,'cleaned');
      const ledgerJobs=(await loadLedgerJobs(source.pool)).filter(entry=>entry.account_id===fixture.a);
      assert.equal(ledgerJobs.length,1);
      assert.equal(ledgerJobs[0].deletion_job_id,job.deletion_job_id);
      assert.equal(ledgerJobs[0].state,'IN_PROGRESS');
      assert.doesNotMatch(JSON.stringify(ledgerJobs),/喜欢|REMOVED|provider_receipt/);
      const replay=apply=>replayIntoStore({ledgerJobs,apply,targetStore:restored.store});
      const preview=await replay(false);
      assert.equal(preview.applied_count,0);
      assert.equal(preview.skipped[0].reason,'DRY_RUN');
      await inspect(restored,fixture,'active');
      for (let i=0;i<2;i++) {
        const report=await replay(true);
        assert.equal(report.applied_count,1);
        assert.deepEqual(report.skipped,[]);
        const result=await inspect(restored,fixture,'revoked');
        assert.equal(result.jobId,original.jobId);
        assert.equal(result.deadline,original.deadline);
      }
      assert.equal(await cleanup(restored,fixture),1);
      const target=await inspect(restored,fixture,'cleaned');
      assert.equal(target.proof.vector_state,'REMOVED');
      assert.equal(target.proof.cancelled_jobs,2);
      await checkAfterRestart(targetUrl,fixture,original.jobId);
      assert.deepEqual(await inspect(source,fixture,'cleaned'),original);
    });
}
