'use strict';

const { randomUUID } = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const { performance } = require('node:perf_hooks');
const { setTimeout: delay } = require('node:timers/promises');
const { Pool } = require('pg');
const { createApp } = require('../src/app');
const { PostgresStore } = require('../src/persistence/postgres-store');
const { runMemoryConsolidation } = require('../src/domain/memory-v3-consolidation');
const { runAutomaticMemoryBatch } = require('../src/domain/automatic-memory-v2');

const eventTitle = '青峦设计师面试';
const planText = `我准备${eventTitle}`;
const doneText = `我完成了${eventTitle}`;
const percentile = (values, p) => values.length ? Math.round([...values].sort((a, b) => a - b)[Math.ceil(values.length * p) - 1]) : null;

function instrument(pool, trace) {
  let explainRecall = process.argv.includes('--explain-recall');
  pool.on('connect', (client) => {
    const query = client.query;
    client.query = function (...args) {
      const measurement = trace.getStore();
      if (!measurement || typeof args.at(-1) === 'function') return query.apply(this, args);
      const statement = typeof args[0] === 'string' ? args[0] : args[0]?.text;
      const started = performance.now();
      measurement.sql++;
      if (statement?.includes('recallable_memory_topics')) measurement.topicQueries++;
      if (statement?.includes('recallable_memory_thread_entries')) measurement.threadQueries++;
      const lock = statement?.includes('FROM accounts') && statement.includes('FOR UPDATE');
      const recall = statement?.includes('recallable_memory_topics') || statement?.includes('recallable_memory_thread_entries');
      const refs = statement?.includes('INSERT INTO message_memory_refs');
      if (recall && explainRecall) {
        explainRecall = false;
        return query.call(this, `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${statement}`, args[0]?.values ?? args[1]).then(({ rows }) => {
          const [plan] = rows[0]['QUERY PLAN'];
          console.log(JSON.stringify({ probe: 'recall-explain', planning_ms: plan['Planning Time'], execution_ms: plan['Execution Time'],
            estimated_cost: plan.Plan['Total Cost'], jit: plan.JIT?.Timing ?? null }));
          return query.apply(this, args);
        });
      }
      return query.apply(this, args).finally(() => {
        const elapsed = performance.now() - started;
        if (lock) {
          measurement.accountLockMs += elapsed;
          measurement.lockAcquiredAt = started + elapsed;
        }
        if ((statement === 'COMMIT' || statement === 'ROLLBACK') && measurement.lockAcquiredAt) {
          measurement.accountLockHoldMs += performance.now() - measurement.lockAcquiredAt;
          measurement.lockAcquiredAt = 0;
        }
        if (recall) measurement.recallSqlMs += elapsed;
        if (refs) measurement.refsWriteMs += elapsed;
      });
    };
  });
}

async function seed(pool, store) {
  const accountId = randomUUID();
  const roleId = randomUUID();
  const conversationId = randomUUID();
  const eventAssets = [randomUUID(), randomUUID()];
  await pool.query("INSERT INTO accounts (account_id, age_status) VALUES ($1, 'AGE_PASS')", [accountId]);
  await pool.query('INSERT INTO account_interaction_controls (account_id) VALUES ($1)', [accountId]);
  await pool.query(`INSERT INTO required_notices (account_id, type, notice_version, state, displayed_at)
    VALUES ($1, 'AI_IDENTITY', 'v3-bench', 'DISPLAYED', now())`, [accountId]);
  await pool.query('INSERT INTO characters (character_id, account_id) VALUES ($1, $2)', [roleId, accountId]);
  await pool.query(`INSERT INTO conversations (conversation_id, account_id, character_id, retention_expires_at)
    VALUES ($1, $2, $3, now() + interval '1 day')`, [conversationId, accountId, roleId]);
  const scoped = (operation) => store.withAutomaticMemoryTransaction(accountId, ({ client }) => operation(client), { write: true });
  await scoped(async (client) => {
    for (const [index, text] of [planText, doneText].entries()) {
      const messageId = randomUUID();
      await client.query(`INSERT INTO messages (message_id, conversation_id, actor, content_ciphertext, created_at, retention_expires_at)
        VALUES ($1, $2, 'USER', convert_to($3, 'UTF8'), now() - ($4 * interval '1 second'), now() + interval '1 day')`,
      [messageId, conversationId, text, 2 - index]);
      await client.query(`INSERT INTO relationship_assets (asset_id, account_id, character_id, type, value_json, display_text,
        state, activation_actor, automatic_policy_version, automatic_source_message_id, valid_until)
        VALUES ($1, $2, $3, 'PREFERENCE', jsonb_build_object('fact_key', $4::text, 'fact_value', $5::text), $5,
          'ACTIVE', 'SYSTEM', 'v2', $6, now() + interval '1 day')`,
      [eventAssets[index], accountId, roleId, `v2:recent:bench${index}`, text, messageId]);
    }
    const scheduled = await client.query("UPDATE memory_consolidation_jobs SET due_at = now() - interval '1 second' WHERE account_id = $1", [accountId]);
    if (scheduled.rowCount !== 1) throw new Error('Benchmark seed did not schedule one scoped job');
  });
  const published = await runMemoryConsolidation({ store, accountId, consolidate: async () => ({ operations: [
    { operation: 'BUILD_TOPIC_VIEW', topic_key: 'recent', asset_ids: eventAssets }, { operation: 'LINK_EVENT', asset_ids: eventAssets }
  ] }) });
  const { rows: [ready] } = await pool.query(`SELECT state, result_code, due_at <= statement_timestamp() AS due
    FROM memory_consolidation_jobs WHERE account_id = $1`, [accountId]);
  if (!published) throw new Error(`Benchmark did not claim its seed job (${JSON.stringify(ready)})`);
  if (ready?.result_code !== 'ACTIVE_TOPICS_1_EVENTS_1') throw new Error('Benchmark seed failed to publish both recall sources');
  return { accountId, conversationId };
}

async function main() {
  const url = new URL(process.env.QIYU_MEMORY_V3_BENCH_DATABASE_URL || '');
  if (url.hostname !== '127.0.0.1' || !/^\/qiyu_v3_bench_[a-z0-9]+$/.test(url.pathname)) {
    throw new Error('Requires a disposable local qiyu_v3_bench_ database');
  }
  const pool = new Pool({ connectionString: url.toString(), application_name: 'qiyu-memory-v3-bench' });
  const trace = new AsyncLocalStorage();
  instrument(pool, trace);
  const store = new PostgresStore({ pool });
  const tokens = new Map();
  process.env.QIYU_AUTOMATIC_MEMORY_V2 = 'active';
  process.env.QIYU_AUTOMATIC_MEMORY_V2_PERCENT = '100';
  delete process.env.QIYU_AUTOMATIC_MEMORY_V2_ACCOUNTS;
  process.env.QIYU_MEMORY_V3_PERCENT = '100';
  delete process.env.QIYU_MEMORY_V3_ACCOUNTS;
  const server = createApp({ store, summaryEnabled: false, trialAuth: { resolveAccessToken: async (token) => tokens.get(token) },
    replyGenerator: async (_text, context) => {
      const m = trace.getStore();
      if (m && context.user_message.includes(eventTitle)) {
        const recalled = context.automatic_assets.map((asset) => asset.display_text);
        m.latestOnly = recalled.includes(doneText) && !recalled.includes(planText);
      }
      return { provider: 'synthetic', model_version: 'synthetic', reply_text: '好的。', ai_generated: true, memory_candidate: null };
    } });
  const [route] = server.listeners('request');
  server.removeListener('request', route);
  const metrics = new Map();
  server.on('request', (req, res) => {
    const m = { sql: 0, topicQueries: 0, threadQueries: 0, accountLockMs: 0, accountLockHoldMs: 0,
      recallSqlMs: 0, refsWriteMs: 0, latestOnly: null };
    res.once('finish', () => metrics.set(req.headers['idempotency-key'], m));
    return trace.run(m, () => route.call(server, req, res));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const smoke = process.argv.includes('--smoke');
  const sampleSize = smoke ? 4 : 64;
  const results = [];
  try {
    for (let pass = 0; pass < 4; pass++) for (const concurrency of (pass % 2 ? [3, 1] : [1, 3])) {
      for (const mode of ((pass + concurrency) % 2 ? ['off', 'active'] : ['active', 'off'])) {
        process.env.QIYU_MEMORY_V3_MODE = 'active';
        const { accountId, conversationId } = await seed(pool, store);
        process.env.QIYU_MEMORY_V3_MODE = mode;
        const token = randomUUID();
        tokens.set(token, accountId);
        const samples = [];
        let sending = true;
        let extractionCalls = 0;
        let peakPending = 0;
        const sampleWorker = async () => {
          const deadline = performance.now() + 120000;
          while (performance.now() < deadline) {
            const { rows: [row] } = await pool.query(`SELECT count(*)::int AS n FROM automatic_memory_jobs WHERE account_id = $1
              AND state IN ('PENDING','PROCESSING')`, [accountId]);
            peakPending = Math.max(peakPending, row.n);
            if (!sending && !row.n) return;
            if (row.n) await runAutomaticMemoryBatch({ store, accountId, mode: 'active', extract: async () => {
              extractionCalls++;
              await delay(25);
              return { candidates: [], modelVersion: 'synthetic' };
            } });
            else await delay(25);
          }
          throw new Error('V2 background queue did not drain before the deadline');
        };
        const send = async (index) => {
          const text = index % 2 === 0 ? `聊聊${eventTitle}后来怎么样` : '今天就随便聊一会儿';
          const key = randomUUID();
          const started = performance.now();
          const response = await fetch(`${base}/conversations/${conversationId}/messages`, {
            method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'idempotency-key': key },
            body: JSON.stringify({ content: { text }, stream: false }), signal: AbortSignal.timeout(15000)
          });
          const payload = await response.json();
          if (!response.ok) throw new Error(`Benchmark HTTP ${response.status} ${payload.error?.code ?? ''}`);
          const m = metrics.get(key);
          metrics.delete(key);
          const expectedRecall = mode === 'active' && index % 2 === 0;
          if (!m || m.topicQueries !== Number(expectedRecall) || m.threadQueries !== Number(expectedRecall) ||
              (expectedRecall && m.latestOnly !== true)) {
            throw new Error('Measured request did not exercise V3 recall');
          }
          samples.push({ ms: performance.now() - started, ...m });
        };
        const started = performance.now();
        const cpu = process.cpuUsage();
        const workers = sampleWorker();
        workers.catch(() => {});
        try {
          for (let index = 0; index < sampleSize; index += concurrency) {
            await Promise.all(Array.from({ length: Math.min(concurrency, sampleSize - index) }, (_, offset) => send(index + offset)));
          }
        } finally { sending = false; await workers; }
        const cpuDelta = process.cpuUsage(cpu);
        const { rows: [queue] } = await pool.query(`SELECT count(*) FILTER (WHERE state IN ('PENDING','PROCESSING'))::int AS remaining,
          count(*) FILTER (WHERE state IN ('FAILED','CANCELLED'))::int AS failed FROM automatic_memory_jobs WHERE account_id = $1`, [accountId]);
        const { rows: [{ n: referenceCount }] } = await pool.query(`SELECT count(*)::int AS n FROM message_memory_refs r
          JOIN messages m USING (message_id) WHERE r.account_id = $1 AND m.actor = 'ASSISTANT'`, [accountId]);
        if (mode === 'active' && referenceCount !== sampleSize) throw new Error('Benchmark lost assistant memory references');
        const wallMs = performance.now() - started;
        const phase = { pass: pass + 1, concurrency, mode, samples, wallMs, extractionCalls, peakPending,
          remaining: queue.remaining, failed: queue.failed, referenceCount, rssMiB: Math.round(process.memoryUsage().rss / 1048576),
          cpuMs: Math.round((cpuDelta.user + cpuDelta.system) / 1000) };
        results.push(phase);
        console.log(JSON.stringify({ ...phase, samples: samples.length, p95_ms: percentile(samples.map((x) => x.ms), 0.95) }));
      }
    }
    const byGroup = [1, 3].flatMap((concurrency) => ['off', 'active'].map((mode) => {
      const phases = results.filter((phase) => phase.concurrency === concurrency && phase.mode === mode);
      const samples = phases.flatMap((phase) => phase.samples);
      const elapsed = phases.reduce((sum, phase) => sum + phase.wallMs, 0);
      return { concurrency, mode, requests: samples.length, p50_ms: percentile(samples.map((m) => m.ms), 0.5),
        p95_ms: percentile(samples.map((m) => m.ms), 0.95), sql_p95: percentile(samples.map((m) => m.sql), 0.95),
        account_lock_p95_ms: percentile(samples.map((m) => m.accountLockMs), 0.95),
        account_lock_hold_p95_ms: percentile(samples.map((m) => m.accountLockHoldMs), 0.95),
        recall_sql_p95_ms: percentile(samples.map((m) => m.recallSqlMs), 0.95),
        refs_write_p95_ms: percentile(samples.map((m) => m.refsWriteMs), 0.95), rps: +(samples.length * 1000 / elapsed).toFixed(2),
        max_rss_mib: Math.max(...phases.map((phase) => phase.rssMiB)), v2_remaining: phases.reduce((n, p) => n + p.remaining, 0),
        v2_failed: phases.reduce((n, p) => n + p.failed, 0), relevant_requests_with_current_stage_only: samples.filter((m) => m.latestOnly === true).length };
    }));
    const deltas = [0, 2].map((index) => ({ concurrency: byGroup[index].concurrency,
      added_p95_ms: byGroup[index + 1].p95_ms - byGroup[index].p95_ms }));
    const gatePass = deltas.every((x) => x.added_p95_ms <= 50) &&
      byGroup.every((group) => group.v2_remaining === 0 && group.v2_failed === 0);
    console.log(JSON.stringify({ scope: 'local-pg-mock-providers-recall-with-v2-worker', groups: byGroup, deltas,
      total_requests: byGroup.reduce((n, row) => n + row.requests, 0), foreground_gate_pass: gatePass }));
    if (!smoke && !gatePass) process.exitCode = 1;
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await pool.end();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
