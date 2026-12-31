'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { PostgresAssetEmbeddingRepository } = require('../src/persistence/postgres-asset-embedding-repository');
const { deterministicEmbedding, DEVELOPMENT_EMBEDDING_MODEL_VERSION } = require('../src/domain/asset-embedding-worker');

// Keep repository statements and SET LOCAL ROLE intact. Savepoints make the
// integration test disposable even if a worker transaction succeeds.
function nestedPool(client) {
  return { async connect() {
    return {
      async query(sql, params) {
        if (sql === 'BEGIN') return client.query('SAVEPOINT embedding_worker');
        if (sql === 'COMMIT') {
          await client.query('RESET ROLE');
          return client.query('RELEASE SAVEPOINT embedding_worker');
        }
        if (sql === 'ROLLBACK') return client.query('ROLLBACK TO SAVEPOINT embedding_worker');
        return client.query(sql, params);
      },
      release() {}
    };
  } };
}

async function verifyEmbeddingIsolation(pool) {
  const sql = readFileSync(resolve(__dirname, '../../../development/memory-v41/verify-embedding.sql'), 'utf8');
  const parts = sql.split('-- end of shared fixture');
  assert.equal(parts.length, 2);
  assert.match(parts[0], /^BEGIN;$/m);
  const client = await pool.connect();
  try {
    await client.query(parts[0]);
    const repository = new PostgresAssetEmbeddingRepository({ pool:nestedPool(client) });
    const {rows:[ids]} = await client.query(
      "SELECT current_setting('fixture.j2')::uuid AS job_id, current_setting('fixture.a2')::uuid AS account_id");
    for (const mode of ['legacy','scope-on-success','scope-on-error']) {
      await client.query('SAVEPOINT scenario');
      const calls = [];
      const outcome = await repository.runOnce({
        modelVersion:DEVELOPMENT_EMBEDDING_MODEL_VERSION,
        embeddingProvider:async text => {
          calls.push(text);
          if (mode !== 'legacy') {
            await client.query('INSERT INTO memory_v41_scope(account_id) VALUES ($1)',[ids.account_id]);
          }
          if (mode === 'scope-on-error') throw new Error('synthetic-private-detail');
          return deterministicEmbedding(text);
        }
      });
      assert.deepEqual(calls,['fixture-2']);
      assert.equal(outcome.job_id,ids.job_id);
      const legacy = mode === 'legacy';
      assert.equal(outcome.state,legacy ? 'COMPLETED' : 'CANCELLED');
      const {rows} = await client.query(
        'SELECT j.state,j.attempt_count::integer AS attempts,j.last_error,a.index_state,e.asset_id IS NOT NULL AS indexed ' +
        'FROM asset_embedding_jobs j JOIN relationship_assets a USING(asset_id) ' +
        'LEFT JOIN relationship_asset_embeddings e USING(asset_id) ORDER BY j.next_attempt_at');
      assert.deepEqual(rows,[
        {state:'PENDING',attempts:0,last_error:null,index_state:'PENDING',indexed:false},
        {state:outcome.state,attempts:1,last_error:legacy ? null : 'EMBEDDING_SOURCE_UNAVAILABLE',
          index_state:legacy ? 'READY' : 'PENDING',indexed:legacy}
      ]);
      assert.deepEqual(await repository.runOnce({
        modelVersion:DEVELOPMENT_EMBEDDING_MODEL_VERSION,
        embeddingProvider:async () => { calls.push('unexpected replay'); return []; }
      }),{state:'IDLE'});
      assert.deepEqual(calls,['fixture-2']);
      await client.query('ROLLBACK TO SAVEPOINT scenario');
      await client.query('RELEASE SAVEPOINT scenario');
    }
  } finally {
    try { await client.query('ROLLBACK'); } finally { client.release(); }
  }
}

module.exports = { verifyEmbeddingIsolation };
