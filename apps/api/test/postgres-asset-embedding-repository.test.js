'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { PostgresAssetEmbeddingRepository } = require('../src/persistence/postgres-asset-embedding-repository');
const { deterministicEmbedding } = require('../src/domain/asset-embedding-worker');

function poolFor(handler) {
  const calls = [];
  const client = {
    async query(sql, values = []) {
      const call = { sql: String(sql), values };
      calls.push(call);
      return handler(call);
    },
    release() { calls.push({ sql: 'RELEASE', values: [] }); }
  };
  return { calls, async connect() { return client; } };
}

test('embedding worker claims with SKIP LOCKED under its dedicated role and commits only the claimed active version', async () => {
  const job = {
    job_id: 'embjob-1', account_id: 'account-1', character_id: 'character-1', asset_id: 'asset-1',
    asset_version: 2, attempt_count: 1, display_text: '用户喜欢雨天', asset_state: 'ACTIVE', asset_version_current: 2
  };
  const pool = poolFor(({ sql }) => {
    if (sql.startsWith('WITH candidate')) return { rows: [job] };
    if (sql.startsWith('INSERT INTO relationship_asset_embeddings')) return { rows: [{ asset_id: job.asset_id }] };
    return { rows: [] };
  });
  const repository = new PostgresAssetEmbeddingRepository({ pool, leaseSeconds: 45 });

  const outcome = await repository.runOnce({ embeddingProvider: deterministicEmbedding, modelVersion: 'deterministic-char-ngram-256-v1' });

  assert.deepEqual(outcome, { state: 'COMPLETED', job_id: 'embjob-1', asset_id: 'asset-1', model_version: 'deterministic-char-ngram-256-v1' });
  assert.equal(pool.calls.filter((call) => call.sql === 'SET LOCAL ROLE qiyu_asset_embedding_worker').length, 2);
  const claim = pool.calls.find((call) => call.sql.startsWith('WITH candidate'));
  assert.match(claim.sql, /FOR UPDATE SKIP LOCKED/);
  assert.match(claim.sql, /FROM candidate WHERE job\.job_id = candidate\.job_id/);
  assert.match(claim.sql, /SELECT asset\.display_text FROM relationship_assets AS asset/);
  assert.doesNotMatch(claim.sql, /ON asset\.asset_id = job\.asset_id/);
  assert.deepEqual(claim.values, [45]);
  const write = pool.calls.find((call) => call.sql.startsWith('INSERT INTO relationship_asset_embeddings'));
  assert.match(write.sql, /job\.lease_expires_at > CURRENT_TIMESTAMP/);
  assert.match(write.sql, /asset\.state = 'ACTIVE'/);
  assert.match(write.sql, /asset\.version = job\.asset_version/);
  assert.equal(pool.calls.filter((call) => call.sql === 'COMMIT').length, 2);
});

test('idle embedding worker cleans only vectors and jobs whose source asset is revoked or superseded', async () => {
  const pool = poolFor(() => ({ rows: [] }));
  const repository = new PostgresAssetEmbeddingRepository({ pool });
  const outcome = await repository.runOnce({ embeddingProvider: deterministicEmbedding, modelVersion: 'deterministic-char-ngram-256-v1' });

  assert.deepEqual(outcome, { state: 'IDLE' });
  const cleanup = pool.calls.find((call) => call.sql.startsWith('UPDATE asset_embedding_jobs AS job'));
  assert.match(cleanup.sql, /job\.state = 'PENDING'/);
  assert.match(cleanup.sql, /asset\.state <> 'ACTIVE'/);
  const deleteVectors = pool.calls.find((call) => call.sql.startsWith('DELETE FROM relationship_asset_embeddings'));
  assert.match(deleteVectors.sql, /asset\.version <> embedding\.version/);
});

test('embedding worker migration forces RLS and removes API mutation grants', () => {
  const migration = readFileSync(path.resolve(__dirname, '../../../infra/postgres/migrations/043_asset_embedding_worker_boundary.sql'), 'utf8');
  assert.match(migration, /CREATE ROLE qiyu_asset_embedding_worker NOLOGIN NOINHERIT BYPASSRLS/);
  assert.match(migration, /ALTER TABLE asset_embedding_jobs FORCE ROW LEVEL SECURITY/);
  assert.match(migration, /USING hnsw \(\(embedding::vector\(256\)\) vector_cosine_ops\)/);
  assert.match(migration, /REVOKE ALL ON asset_embedding_jobs, asset_embedding_dead_letters FROM qiyu_app/);
  assert.match(migration, /REVOKE INSERT, UPDATE, DELETE ON relationship_asset_embeddings FROM qiyu_app/);
  assert.match(migration, /GRANT SELECT, INSERT ON asset_embedding_jobs TO qiyu_app/);
  assert.match(migration, /GRANT SELECT, UPDATE ON asset_embedding_jobs TO qiyu_asset_embedding_worker/);
});

test('derived index-state progress does not create a new relationship-memory version', () => {
  const migration = readFileSync(path.resolve(__dirname, '../../../infra/postgres/migrations/044_asset_index_state_version_boundary.sql'), 'utf8');
  assert.match(migration, /CREATE OR REPLACE FUNCTION app\.touch_relationship_asset_row\(\)/);
  assert.match(migration, /NEW\.version := OLD\.version;/);
  assert.match(migration, /DROP TRIGGER IF EXISTS relationship_assets_touch_version/);
  assert.match(migration, /NOT EXISTS \(\s*SELECT 1 FROM relationship_asset_embeddings/);
});

const authorized={role:'qiyu_asset_embedding_worker',embedding_guard:true};
function controlledQueue({metadata=authorized,allowed=()=>true,written=true}={}){
  const job={job_id:'fixture-job',account_id:'legacy',character_id:'role',asset_id:'asset',
    asset_version:1,asset_version_current:1,asset_state:'ACTIVE',attempt_count:2,display_text:'fixture'};
  const pool=poolFor(({sql,values})=>{
    if(sql.includes("to_regclass('public.memory_v41_scope')"))return {rows:metadata?[metadata]:[]};
    if(sql.startsWith('WITH candidate'))return {rows:[job]};
    if(sql.startsWith('SELECT app.v41_legacy_embedding_allowed')){
      assert.deepEqual(values,[job.job_id,job.account_id,job.attempt_count]);
      assert.match(sql,/attempt_count\s*=\s*\$3/);
      return {rows:[{allowed:allowed()}]};
    }
    if(sql.startsWith('SELECT job_id, account_id, asset_id, attempt_count'))return {rows:[job]};
    if(sql.startsWith('INSERT INTO relationship_asset_embeddings'))return {rows:written?[{asset_id:job.asset_id}]:[]};
    return {rows:[]};
  });
  const repository=new PostgresAssetEmbeddingRepository({pool});
  return {calls:pool.calls,run:embeddingProvider=>repository.runOnce({modelVersion:'offline',expectedDimensions:2,embeddingProvider})};
}

test('T44 pre-145 queue never invokes a missing guard, while 145 filters the head before taking its lease',async()=>{
  for(const metadata of [null,authorized]){
    const q=controlledQueue({metadata});
    assert.equal((await q.run(async()=>[1,0])).state,'COMPLETED');
    const claim=q.calls.find(c=>c.sql.startsWith('WITH candidate')).sql;
    const insert=q.calls.find(c=>c.sql.startsWith('INSERT INTO relationship_asset_embeddings')).sql;
    const check='app.v41_legacy_embedding_allowed(';
    assert.equal(claim.split('FOR UPDATE SKIP LOCKED')[0].includes(check),!!metadata);
    assert.equal(insert.includes(check),!!metadata);
    if(!metadata)assert.ok(!q.calls.some(c=>c.sql.startsWith('SELECT '+check)));
  }
});

test('T81 scope table without a proven dedicated permission never claims or sends legacy embedding material',async()=>{
  for(const metadata of [{...authorized,embedding_guard:false},{...authorized,role:'qiyu_app'},{}]){
    const q=controlledQueue({metadata});
    let sent=0;
    await q.run(async()=>{sent++;return [1,0];});
    assert.equal(sent,0);
    assert.ok(!q.calls.some(c=>c.sql.startsWith('WITH candidate')));
  }
});

test('T44 legacy commit rejection removes revoked vectors without deleting a newer valid result',async()=>{
  for(const metadata of [null,authorized]){
    const q=controlledQueue({metadata,written:false});
    assert.equal((await q.run(async()=>[1,0])).state,'CANCELLED');
    const cleanup=q.calls.find(c=>c.sql.startsWith('DELETE FROM relationship_asset_embeddings'));
    assert.ok(cleanup);
    assert.deepEqual(cleanup.values,['asset','legacy']);
    assert.match(cleanup.sql,/asset\.version <> embedding\.version/);
    assert.match(cleanup.sql,/asset\.deleted_at IS NOT NULL/);
    assert.ok(!q.calls.some(c=>c.sql.includes("SET index_state = 'READY'")));
    if(metadata){
      const check=q.calls.find(c=>c.sql.startsWith('SELECT app.v41_legacy_embedding_allowed'));
      assert.match(check.sql,/asset\.version = asset_embedding_jobs\.asset_version/);
      assert.match(check.sql,/asset\.deleted_at IS NULL/);
    }
  }
});

for(const change of ['before-dispatch','before-commit','before-retry'])test('T44/T81 recheck PG embedding scope '+change,async()=>{
  let allowed=change!=='before-dispatch',sent=0;
  const q=controlledQueue({allowed:()=>allowed});
  const result=await q.run(async()=>{
    sent++;
    allowed=false;
    if(change==='before-retry')throw Object.assign(Error('untrusted-details'),{code:'QWEN_TIMEOUT'});
    return [1,0];
  });
  assert.equal(result.state,'CANCELLED');
  assert.equal(sent,change==='before-dispatch'?0:1);
  assert.ok(!q.calls.some(c=>/INSERT INTO relationship_asset_embeddings|SET index_state = 'READY'|SET state = 'PENDING'/.test(c.sql)));
  const cancelled=q.calls.find(c=>c.sql.includes("SET state = 'CANCELLED'")&&c.sql.includes('attempt_count'));
  assert.ok(cancelled);
  assert.doesNotMatch(JSON.stringify(cancelled.values),/untrusted-details/);
});
