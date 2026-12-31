'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { Pool } = require('pg');
const { PostgresStore } = require('../src/persistence/postgres-store');
const { runNextMemoryConsolidation } = require('../src/domain/memory-v3-consolidation');

const enabled = process.env.QIYU_MEMORY_V3_TIMED_TEST === '1';

test('V3 background scheduler honors the debounce and serializes competing workers', { skip: !enabled, timeout: 320000 }, async (t) => {
  const url = new URL(process.env.QIYU_MEMORY_V3_TEST_DATABASE_URL || '');
  assert.equal(url.hostname, '127.0.0.1', 'Timed fixture only accepts a local disposable database');
  const businessPool = new Pool({ connectionString: url.toString() });
  const schedulerPools = [1, 2].map(() => new Pool({ connectionString: url.toString(), max: 1 }));
  const store = new PostgresStore({ pool: businessPool });
  const accounts = Array.from({ length: 6 }, () => ({ accountId: randomUUID(), characterId: randomUUID(), assetId: randomUUID() }));
  const env = { QIYU_MEMORY_V3_MODE: 'active', QIYU_MEMORY_V3_ACCOUNTS: accounts.map((item) => item.accountId).join(',') };
  const previousEnv = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(async () => {
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await Promise.all([businessPool.end(), ...schedulerPools.map((pool) => pool.end())]);
  });

  for (const { accountId, characterId, assetId } of accounts) {
    await businessPool.query(`INSERT INTO accounts (account_id,automatic_memory_enabled,automatic_memory_preference_source,automatic_memory_preference_version)
      VALUES ($1,true,'USER',1)`, [accountId]);
    await businessPool.query('INSERT INTO characters (account_id, character_id) VALUES ($1, $2)', [accountId, characterId]);
    const conversationId = randomUUID(), source = randomUUID();
    await businessPool.query(`INSERT INTO conversations(conversation_id,account_id,character_id,retention_expires_at)
      VALUES ($1,$2,$3,now()+interval '1 day')`,[conversationId,accountId,characterId]);
    await businessPool.query(`INSERT INTO messages(message_id,conversation_id,actor,content_ciphertext,retention_expires_at,memory_turn)
      SELECT $1,$2,'USER',convert_to('我喜欢做陶艺','UTF8'),now()+interval '1 day',
        jsonb_build_object('source_id',$1::uuid,'completed',true,'automatic_version',1,'revocation_epoch',revocation_epoch)
      FROM accounts WHERE account_id=$3`,[source,conversationId,accountId]);
    await store.withAutomaticMemoryTransaction(accountId, ({ client }) => client.query(`INSERT INTO relationship_assets
      (asset_id, account_id, character_id, type, value_json, display_text, state, activation_actor, automatic_policy_version,automatic_source_message_id)
      VALUES ($1, $2, $3, 'PREFERENCE', '{"fact_key":"v2:interest:bench","fact_value":"陶艺"}', '我喜欢做陶艺', 'ACTIVE', 'SYSTEM', 'v2',$4)`,
    [assetId, accountId, characterId,source]), { write: true });
  }
  const ids = accounts.map((item) => item.accountId);
  const jobs = async () => (await businessPool.query(`SELECT state, result_code, attempts,
    extract(epoch FROM (due_at - first_dirty_at))::int AS debounce_seconds
    FROM memory_consolidation_jobs WHERE account_id = ANY($1::uuid[])`, [ids])).rows;
  const pending = await jobs();
  assert.equal(pending.length, accounts.length);
  assert.ok(pending.every((row) => row.state === 'PENDING' && row.debounce_seconds === 60));

  const calls = [];
  let inFlight = 0;
  let peak = 0;
  const consolidate = async (sources) => {
    peak = Math.max(peak, ++inFlight);
    calls.push(sources[0].asset_id);
    try {
      await delay(80);
      return { operations: [{ operation: 'BUILD_TOPIC_VIEW', topic_key: 'interests', asset_ids: [sources[0].asset_id] }],
        usage: { prompt_tokens: 100, completion_tokens: 30 } };
    } finally { inFlight--; }
  };
  const tick = () => Promise.all(schedulerPools.map((pool) => runNextMemoryConsolidation({ pool, store, consolidate })));
  assert.deepEqual(await tick(), [false, false]);
  assert.equal(calls.length, 0, 'no provider call before the real debounce');
  const deadline = Date.now() + 300000;
  let finished = [];
  while (Date.now() < deadline) {
    await delay(5000);
    await tick();
    finished = await jobs();
    if (finished.every(({ state }) => state === 'COMPLETED')) break;
  }
  assert.ok(finished.length === accounts.length && finished.every((row) => row.result_code === 'ACTIVE_TOPICS_1' && row.attempts === 1));
  assert.equal(calls.length, accounts.length);
  assert.equal(new Set(calls).size, accounts.length);
  assert.equal(peak, 1);

  const { rows: timings } = await businessPool.query(`SELECT extract(epoch FROM (t.updated_at - j.first_dirty_at)) * 1000 AS visible_ms,
    j.input_tokens, j.output_tokens FROM memory_topic_views t JOIN memory_consolidation_jobs j USING (account_id, character_id)
    WHERE t.account_id = ANY($1::uuid[]) ORDER BY visible_ms`, [ids]);
  assert.equal(timings.length, accounts.length);
  assert.ok(timings.every((row) => Number(row.visible_ms) >= 60000 && Number(row.visible_ms) <= 300000));
  assert.ok(timings.every((row) => row.input_tokens === 100 && row.output_tokens === 30));
  t.diagnostic(JSON.stringify({ samples: timings.length, visible_p95_ms: Math.round(Number(timings.at(-1).visible_ms)),
    provider_calls: calls.length, peak_concurrency: peak, provider: 'mock', interval_ms: 5000 }));

  // An expired lease after a call could mean the provider was already charged.
  await businessPool.query(`UPDATE memory_consolidation_jobs SET state = 'PROCESSING', lease_id = $2,
    lease_expires_at = now() - interval '1 second' WHERE account_id = $1`, [ids[0], randomUUID()]);
  await tick();
  assert.equal(calls.length, accounts.length);
  assert.ok((await jobs()).some((row) => row.state === 'FAILED' && row.result_code === 'PROVIDER_OUTCOME_UNKNOWN'));
});
