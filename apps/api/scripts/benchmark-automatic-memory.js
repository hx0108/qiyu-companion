'use strict';

// Synthetic local PostgreSQL probe only. Run against an explicitly disposable
// migrated database with sufficient unused daily chat quota.
const { performance } = require('node:perf_hooks');
const { AsyncLocalStorage } = require('node:async_hooks');
const { setTimeout: delay } = require('node:timers/promises');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const pg = require('pg');
const { createApp } = require('../src/app');
const { PostgresStore } = require('../src/persistence/postgres-store');
const { PostgresRepository } = require('../src/persistence/postgres-repository');
const { runAutomaticMemoryJob } = require('../src/domain/automatic-memory-v2');

const percentile = (values, p) => Math.round([...values].sort((a, b) => a - b)[Math.ceil(values.length * p) - 1]);
const sampleInputs = {
  1: ['我喜欢做烘焙', '窗外在下雨', '我偏爱无糖酸奶', '上午的快递还没到'],
  3: ['我喜欢陶艺', '楼道的灯刚亮起来了', '我喜欢听巴萨诺瓦', '外面有人在扫街']
};
function fullRealInputs() {
  const development = require('../../../development/eval/automatic-memory-v2-development-bank');
  const positives = [...development.filter(({ family }) => family === 'positive').map(({ expected }) => expected[0].quote),
    '我偏爱热豆浆', '我喜欢旧地图'];
  const negatives = [
    '楼下的门响了一下', '刚才屋里有点暗', '现在公交车到站了', '窗户刚被风吹开了',
    '那张纸刚掉到地上', '今天门口的路灯亮了', '电梯刚到了这一层', '这杯水还有一点温度',
    '楼下刚停了一辆车', '窗台刚飞来一只麻雀', '走廊的声音刚停下', '外面刚下了几滴雨',
    '刚听见远处有汽笛声', '刚才的电梯已经下去了', '旁边的门铃响了', '屏幕上的进度条走完了',
    '楼道里有人经过', '今天的云遮住了太阳', '花盆旁边落了一片叶子', '桌上的时钟刚走过整点',
    '刚才有一辆自行车经过', '这盏台灯已经打开了'
  ];
  if (positives.length !== 22 || negatives.length !== 22 || new Set([...positives, ...negatives]).size !== 44) {
    throw new Error('full real Qwen benchmark requires exactly 44 distinct synthetic inputs');
  }
  return {
    1: positives.slice(0, 11).flatMap((text, index) => [text, negatives[index]]),
    3: positives.slice(11).flatMap((text, index) => [text, negatives[index + 11]])
  };
}

async function main() {
  const url = new URL(process.env.QIYU_PG_TEST_DATABASE_URL || '');
  if (!['127.0.0.1', 'localhost', '::1'].includes(url.hostname) || !/^\/qiyu_auto_/.test(url.pathname)) throw new Error('requires disposable local qiyu_auto_ database');
  const pool = new pg.Pool({ connectionString: url.toString(), application_name: 'qiyu-memory-bench-api' });
  const trace = new AsyncLocalStorage();
  pool.on('connect', (client) => instrumentQueries(client, trace));
  const store = new PostgresStore({ pool });
  const full = process.argv.includes('--full');
  const scheduled = process.argv.includes('--scheduler');
  const realSample = process.argv.includes('--real-qwen-sample');
  const realFull = process.argv.includes('--real-qwen-full');
  const real = realFull || realSample;
  const inputs = realFull ? fullRealInputs() : realSample ? sampleInputs : null;
  const accountCount = realSample ? 3 : 6;
  if (realSample && realFull) throw new Error('choose one real Qwen benchmark size');
  const reversePhases = process.argv.includes('--reverse-phases');
  if (scheduled && !full) throw new Error('--scheduler requires --full');
  if (real && !scheduled) throw new Error('real Qwen requires --full --scheduler');
  const workerMode = full || process.argv.includes('--worker');
  const tokens = new Map();
  if (workerMode) process.env.QIYU_AUTOMATIC_MEMORY_V2 = 'active';
  if (workerMode) {
    process.env.QIYU_AUTOMATIC_MEMORY_V2_PERCENT = '100';
    delete process.env.QIYU_AUTOMATIC_MEMORY_V2_ACCOUNTS;
  }
  const server = createApp({
    store, trialAuthEnabled: full && !scheduled, summaryEnabled: !scheduled,
    trialAuth: full ? { resolveAccessToken: async (token) => tokens.get(token) || null } : null,
    replyGenerator: async () => ({ provider: 'synthetic', model_version: 'synthetic', reply_text: '好的。', ai_generated: true, memory_candidate: null })
  });
  const sqlResults = new Map();
  const [handler] = server.listeners('request');
  server.removeListener('request', handler);
  server.on('request', (req, res) => {
    if (req.method !== 'POST' || !/^\/api\/v1\/conversations\/[^/]+\/messages$/.test(req.url)) {
      return handler.call(server, req, res);
    }
    const metrics = { calls: 0, elapsedMs: 0, lockQueryMs: 0, memoryJobInserts: 0 };
    res.once('finish', () => sqlResults.set(req.headers['idempotency-key'], metrics));
    return trace.run(metrics, () => handler.call(server, req, res));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  let key = 0;
  async function request(path, body, token = 'dev-alice-token', recordSql) {
    const idempotencyKey = `synthetic-bench-${Date.now()}-${++key}`;
    const response = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'idempotency-key': idempotencyKey }, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await response.json();
    if (!response.ok) throw new Error(`synthetic benchmark HTTP ${response.status}: ${data.error?.code}`);
    if (recordSql) {
      const metrics = sqlResults.get(idempotencyKey);
      if (!metrics?.calls) throw new Error('chat SQL metrics missing');
      recordSql(metrics);
    }
    sqlResults.delete(idempotencyKey);
    return data;
  }
  let scheduler;
  let observerPool;
  let lockMonitor;
  try {
    scheduler = scheduled ? startScheduler(url.toString(), inputs, accountCount) : null;
    if (scheduler) await scheduler.ready;
    if (full) {
      observerPool = new pg.Pool({ connectionString: url.toString(), application_name: 'qiyu-memory-bench-observer', max: 3 });
      lockMonitor = startLockMonitor(observerPool);
      const started = performance.now();
      const apiCpuStart = process.cpuUsage();
      const runCohort = async (index, sync) => {
        const token = randomUUID();
        const accountId = randomUUID();
        const client = await pool.connect();
        const repository = new PostgresRepository(client);
        try {
          await repository.beginAccountScope(accountId);
          await repository.seedDevelopmentAccount(accountId, randomUUID());
          await repository.commit();
        } catch (error) {
          await repository.rollback();
          throw error;
        } finally {
          client.release();
        }
        tokens.set(token, accountId);
        const scopedRequest = (path, body, recordSql) => request(path, body, token, recordSql);
        const conversation = await newBenchmarkConversation(scopedRequest);
        const phaseSize = inputs?.[1].length || 22;
        const reversed = realFull && index >= 3 ? !reversePhases : reversePhases;
        const run = await benchmarkWorker({ pool: observerPool, store, request: scopedRequest, conversation, phaseSize, scheduler, inputs, sync, reversePhases: reversed });
        console.log(JSON.stringify({ cohort: index + 1, requests: phaseSize * 4, completed: run.visible.length, assets: run.assets }));
        return run;
      };
      const runs = [];
      const concurrentAccounts = scheduled ? 3 : 1;
      for (let index = 0; index < accountCount; index += concurrentAccounts) {
        const sync = synchronizePhases(concurrentAccounts, lockMonitor.setPhase);
        const results = await Promise.allSettled(Array.from({ length: concurrentAccounts }, (_, offset) =>
          runCohort(index + offset, sync).catch((error) => { sync.abort(error); throw error; })));
        const failed = results.find((result) => result.status === 'rejected');
        if (failed) throw failed.reason;
        runs.push(...results.map((result) => result.value));
      }
      const all = runs.flatMap((run) => run.phases);
      const phases = [1, 3].flatMap((concurrency) => [false, true].map((enabled) => {
        const group = all.filter((phase) => phase.concurrency === concurrency && phase.enabled === enabled);
        const samples = group.flatMap((phase) => phase.samples);
        const sql = group.flatMap((phase) => phase.sql);
        const wall = group.reduce((total, phase) => total + phase.wallMs, 0);
        return { concurrency, enabled, requests: samples.length, chat_p50_ms: percentile(samples, 0.5),
          chat_p95_ms: percentile(samples, 0.95), per_account_requests_per_second_including_drain: Math.round(samples.length * 100000 / wall) / 100,
          postgres_sql: summarizeSql(sql) };
      }));
      const visible = runs.flatMap((run) => run.visible);
      const missedAssets = runs.reduce((sum, run) => sum + run.missedAssets, 0);
      const unexpectedAssets = runs.reduce((sum, run) => sum + run.unexpectedAssets, 0);
      const apiCpu = process.cpuUsage(apiCpuStart);
      if (scheduler && scheduler.calls !== visible.length) throw new Error('scheduled Worker provider count did not match completed tasks');
      await lockMonitor.stop();
      console.log(JSON.stringify({ scenario: real
        ? `${accountCount * inputs[1].length * 4} local PostgreSQL HTTP requests, mocked chat, real Qwen memory extraction through one SSH bridge`
        : '528 local PostgreSQL HTTP requests with simulated Worker model, six isolated accounts',
        worker_entrypoint: scheduled, concurrent_accounts: concurrentAccounts, simulated_extraction_latency_ms: real ? undefined : scheduled ? 1000 : 25,
        phases, reverse_phases: reversePhases, counterbalanced_cohorts: realFull,
        synchronized_account_phases: true, postgres_locks: lockMonitor.report(),
        assets: runs.reduce((sum, run) => sum + run.assets, 0), extraction_calls: visible.length,
        missed_expected_assets: real ? missedAssets : undefined,
        unexpected_assets: real ? unexpectedAssets : undefined,
        completion_p50_ms: percentile(visible, 0.5), completion_p95_ms: percentile(visible, 0.95),
        peak_observed_pending: Math.max(...runs.map((run) => run.peakPending)), total_wall_ms: Math.round(performance.now() - started),
        api_node_cpu_ms: Math.round((apiCpu.user + apiCpu.system) / 1000),
        api_node_peak_observed_rss_mib: Math.max(...runs.map((run) => run.rssMiB)),
        worker_cpu_ms: scheduler?.cpuMs, worker_peak_observed_rss_mib: scheduler?.rssMiB,
        worker_account_locks: scheduler?.workerLocks(),
        real_qwen: real ? scheduler.providerStats() : undefined }));
      if (real && (missedAssets || unexpectedAssets)) process.exitCode = 1;
      return;
    }
    const conversations = (await request('/conversations')).conversations;
    let conversation = conversations.find((item) => item.status === 'OPEN');
    if (!conversation) {
      let character = (await request('/characters')).characters.find((item) => item.status === 'ACTIVE');
      if (!character) {
        const notice = (await request('/required-notices')).notices[0];
        await request(`/required-notices/${notice.notice_id}/displayed`, { notice_version: notice.notice_version });
        await request('/age/declarations', { date_of_birth: '1990-01-01', confirmed_18_plus: true });
        character = (await request('/characters', { name: '自动记忆压测角色' })).character;
      }
      conversation = (await request('/conversations', { character_id: character.character_id })).conversation;
    }
    if (workerMode) {
      const run = await benchmarkWorker({ pool, store, request: (path, body, recordSql) => request(path, body, 'dev-alice-token', recordSql), conversation });
      console.log(JSON.stringify({ scenario: 'local PostgreSQL HTTP + concurrent Worker, simulated 25ms extraction',
        phases: run.phases.map(({ samples, sql, wallMs, ...phase }) => ({ ...phase, requests: samples.length,
          chat_p50_ms: percentile(samples, 0.5), chat_p95_ms: percentile(samples, 0.95), phase_wall_ms: Math.round(wallMs),
          postgres_sql: summarizeSql(sql) })),
        extraction_calls: run.visible.length, assets: run.assets, peak_observed_pending: run.peakPending,
        completion_p50_ms: percentile(run.visible, 0.5), completion_p95_ms: percentile(run.visible, 0.95),
        node_cpu_ms: run.cpuMs, node_end_rss_mib: run.rssMiB }));
      return;
    }
    const samples = { off: [], on: [] };
    for (let index = 0; index < 12; index += 1) {
      for (const enabled of (index % 2 ? [true, false] : [false, true])) {
        await request('/privacy/automatic-memory', { enabled });
        const start = performance.now();
        await request(`/conversations/${conversation.conversation_id}/messages`, { content: { text: '你好' } });
        samples[enabled ? 'on' : 'off'].push(performance.now() - start);
      }
    }
    const p95 = (array) => [...array].sort((a, b) => a - b)[Math.ceil(array.length * 0.95) - 1];
    console.log(JSON.stringify({ scenario: 'local PostgreSQL, mock model, sequential nonmatching text', samples_per_mode: 12, p95_off_ms: Math.round(p95(samples.off)), p95_on_ms: Math.round(p95(samples.on)), incremental_target_ms: 50, p95_difference_ms: Math.round(p95(samples.on) - p95(samples.off)) }));
  } finally {
    try { if (scheduler) await scheduler.stop(); }
    finally {
      if (lockMonitor) await lockMonitor.stop();
      if (observerPool) await observerPool.end();
      await new Promise((resolve) => server.close(resolve));
      await pool.end();
    }
  }
}

async function newBenchmarkConversation(request) {
  const notice = (await request('/required-notices')).notices[0];
  await request(`/required-notices/${notice.notice_id}/displayed`, { notice_version: notice.notice_version });
  await request('/age/declarations', { date_of_birth: '1990-01-01', confirmed_18_plus: true });
  const { character } = await request('/characters', { name: '自动记忆压测角色' });
  return (await request('/conversations', { character_id: character.character_id })).conversation;
}

function instrumentQueries(client, trace) {
  const query = client.query;
  client.query = function (...args) {
    const metrics = trace.getStore();
    if (!metrics) return query.apply(this, args);
    const statement = typeof args[0] === 'string' ? args[0] : args[0]?.text;
    const accountLock = /^SELECT account_id FROM accounts WHERE account_id = .+ FOR UPDATE$/.test(statement);
    if (/\bINSERT INTO automatic_memory_jobs\b/i.test(statement)) metrics.memoryJobInserts += 1;
    metrics.calls += 1;
    const started = performance.now();
    const record = () => {
      const elapsed = performance.now() - started;
      metrics.elapsedMs += elapsed;
      if (accountLock) metrics.lockQueryMs += elapsed;
    };
    const last = args.length - 1;
    if (typeof args[last] === 'function') {
      const callback = args[last];
      args[last] = (...values) => { record(); callback(...values); };
      return query.apply(this, args);
    }
    const result = query.apply(this, args);
    return typeof result?.finally === 'function' ? result.finally(record) : result;
  };
}

function summarizeSql(samples) {
  return {
    samples: samples.length,
    queries_per_message_p50: percentile(samples.map(({ calls }) => calls), 0.5),
    queries_per_message_p95: percentile(samples.map(({ calls }) => calls), 0.95),
    client_sql_elapsed_p95_ms: percentile(samples.map(({ elapsedMs }) => elapsedMs), 0.95),
    account_lock_query_p95_ms: percentile(samples.map(({ lockQueryMs }) => lockQueryMs), 0.95),
    memory_job_inserts: samples.reduce((total, { memoryJobInserts }) => total + memoryJobInserts, 0)
  };
}

function synchronizePhases(participants, setPhase) {
  let waiters = [];
  let failure;
  return {
    arrive(phase) {
      if (failure) return Promise.reject(failure);
      return new Promise((resolve, reject) => {
        waiters.push({ resolve, reject });
        if (waiters.length !== participants) return;
        setPhase(phase);
        const ready = waiters;
        waiters = [];
        for (const waiter of ready) waiter.resolve();
      });
    },
    abort(error) {
      failure = error;
      for (const waiter of waiters) waiter.reject(error);
      waiters = [];
    }
  };
}

function startLockMonitor(pool) {
  const intervalMs = 20;
  const groups = new Map();
  let phase;
  let stopped = false;
  let errors = 0;
  const scan = (async () => {
    while (!stopped) {
      const activePhase = phase;
      if (activePhase) {
        try {
          const { rows } = await pool.query(`
            SELECT a.application_name AS waiter, a.wait_event,
              CASE WHEN a.query LIKE 'SELECT account_id FROM accounts WHERE account_id = % FOR UPDATE'
                THEN 'account_row' ELSE 'other' END AS path,
              COALESCE(b.application_name, 'unknown') AS blocker
            FROM pg_stat_activity a
            LEFT JOIN LATERAL unnest(pg_blocking_pids(a.pid)) AS blocking(pid) ON true
            LEFT JOIN pg_stat_activity b ON b.pid = blocking.pid
            WHERE a.datname = current_database() AND a.wait_event_type = 'Lock'
              AND a.application_name IN ('qiyu-memory-bench-api', 'qiyu-memory-bench-worker')`);
          if (activePhase === phase) {
            const group = groups.get(activePhase);
            group.samples += 1;
            if (rows.length) group.samples_with_locks += 1;
            for (const { waiter, wait_event, path, blocker } of rows) {
              const key = `${waiter} <- ${blocker}: ${path}/${wait_event}`;
              group.lock_observations[key] = (group.lock_observations[key] || 0) + 1;
            }
          }
        } catch {
          errors += 1;
        }
      }
      await delay(intervalMs);
    }
  })();
  return {
    setPhase(value) {
      phase = value;
      if (value && !groups.has(value)) groups.set(value, { samples: 0, samples_with_locks: 0, lock_observations: {} });
    },
    async stop() { stopped = true; await scan; },
    report() { return { interval_floor_ms: intervalMs, sampling_errors: errors, by_phase: Object.fromEntries(groups) }; }
  };
}

async function benchmarkWorker({ pool, store, request, conversation, phaseSize = 12, scheduler = null, inputs, sync, reversePhases = false }) {
  const { rows: [owner] } = await pool.query('SELECT account_id FROM conversations WHERE conversation_id = $1', [conversation.conversation_id]);
  const accountId = owner.account_id;
  const prefix = randomUUID().slice(0, 8);
  const path = `/conversations/${conversation.conversation_id}/messages`;
  let extractionCalls = 0;
  let peakPending = 0;
  const visible = [];
  const metrics = [];
  const cpu = process.cpuUsage();
  for (const concurrency of [1, 3]) {
    const samples = { off: [], on: [] };
    const modes = concurrency === 1 ? [false, true] : [true, false];
    if (reversePhases) modes.reverse();
    for (const enabled of modes) {
      await request('/privacy/automatic-memory', { enabled });
      const starts = new Map();
      const sql = [];
      const completed = new Set();
      let sending = true;
      let failed = false;
      const label = `${prefix}${concurrency}${enabled ? 'on' : 'off'}`;
      const inputTexts = inputs ? inputs[concurrency] : Array.from({ length: phaseSize }, (_, index) =>
        index % 2 ? `你好 ${label}${index}` : `我喜欢阅读题材${label}${index}`);
      const inspect = async () => {
        const result = await pool.query(`
          SELECT convert_from(m.content_ciphertext, 'UTF8') AS text, j.state, j.result_code, j.available_at <= NOW() AS due
          FROM automatic_memory_jobs j JOIN messages m ON m.message_id = j.message_id
          WHERE j.account_id = $1 AND convert_from(m.content_ciphertext, 'UTF8') = ANY($2::text[])`, [accountId, inputTexts]);
        peakPending = Math.max(peakPending, result.rows.filter(({ state }) => ['PENDING', 'PROCESSING'].includes(state)).length);
        for (const row of result.rows) {
          if (['FAILED', 'CANCELLED'].includes(row.state)) {
            throw new Error(`benchmark worker ended in ${row.state}: ${row.result_code}`);
          }
          if (row.state !== 'COMPLETED' || completed.has(row.text)) continue;
          completed.add(row.text);
          visible.push(performance.now() - starts.get(row.text));
        }
        return result.rows.some(({ state, due }) => due && state === 'PENDING');
      };
      const consume = async () => {
        const deadline = performance.now() + 120000;
        while (!failed && (sending || completed.size < starts.size)) {
          if (performance.now() > deadline) throw new Error('benchmark worker did not complete within 120 seconds');
          if (scheduler) {
            if (scheduler.exited) throw new Error('scheduled Worker exited during benchmark');
            await inspect();
            await delay(50);
            continue;
          }
          if (!await inspect()) {
            await delay(15);
            continue;
          }
          const state = await runAutomaticMemoryJob({ store, accountId, mode: 'active', async extract(quote) {
            extractionCalls += 1;
            await delay(25);
            const topic = /题材([a-z0-9]+)$/i.exec(quote)?.[1];
            return { candidates: topic ? [{ category: 'interest', subject: 'self', assertion: 'explicit', quote, topic }] : [], modelVersion: 'synthetic' };
          } });
          if (state === 'IDLE') await delay(15);
        }
      };
      await sync?.arrive(`${concurrency}:${enabled ? 'on' : 'off'}`);
      const started = performance.now();
      const producer = async () => {
        try {
          for (let offset = 0; offset < phaseSize; offset += concurrency) {
            await Promise.all(Array.from({ length: Math.min(concurrency, phaseSize - offset) }, async (_, n) => {
              const index = offset + n;
              const text = inputTexts[index];
              const start = performance.now();
              starts.set(text, start);
              await request(path, { content: { text } }, (metrics) => sql.push(metrics));
              samples[enabled ? 'on' : 'off'].push(performance.now() - start);
            }));
          }
        } catch (error) {
          failed = true;
          throw error;
        } finally { sending = false; }
      };
      const results = await Promise.allSettled([producer(), enabled ? consume() : Promise.resolve()]);
      const rejected = results.find((result) => result.status === 'rejected');
      if (rejected) throw rejected.reason;
      metrics.push({ concurrency, enabled, samples: samples[enabled ? 'on' : 'off'], sql, wallMs: performance.now() - started });
      await sync?.arrive(null);
    }
  }
  const assets = (await request('/relationship-assets')).assets.filter((asset) => inputs
    ? asset.automatic_policy_version === 'v2'
    : asset.display_text.includes(prefix));
  const expected = inputs ? Object.values(inputs).flatMap((texts) => texts.filter((_, index) => index % 2 === 0)) : [];
  const missedAssets = expected.filter((text) => !assets.some((asset) => asset.display_text === text)).length;
  const unexpectedAssets = inputs ? assets.length - (expected.length - missedAssets) : 0;
  if ((!scheduler && extractionCalls !== phaseSize * 2) || visible.length !== phaseSize * 2 || (!inputs && assets.length !== phaseSize)) {
    throw new Error('unexpected worker throughput or persisted asset count');
  }
  const used = process.cpuUsage(cpu);
  return { phases: metrics, visible, assets: assets.length, missedAssets, unexpectedAssets, peakPending,
    cpuMs: Math.round((used.user + used.system) / 1000), rssMiB: Math.round(process.memoryUsage().rss / 1048576) };
}

function startScheduler(connectionString, inputs, accountCount) {
  const real = Boolean(inputs);
  const realSetup = real ? `
    const { createQwenBridge } = require(${JSON.stringify(require.resolve('./automatic-memory-benchmark-qwen-bridge'))});
    const { readFileSync } = require('node:fs');
    const source = readFileSync(${JSON.stringify(require.resolve('../src/providers/qwen-adapter'))}).toString('base64');
    const allowed = new Set(${JSON.stringify(Object.values(inputs).flat())});
    const positives = new Map(${JSON.stringify(Object.values(inputs).flatMap((texts) => texts.filter((_, index) => index % 2 === 0)).map((text, index) => [text, index + 1]))});
    const bridge = createQwenBridge({ adapterSource: source, inputs: [...allowed], usesPerInput: ${accountCount} });
    bridge.ready.then(() => process.send?.('bridge_ready'), () => process.send?.('bridge_failed'));
    const counts = new Map();
    let activeProviderCalls = 0;
    async function forwardSynthetic(data) {
      const quote = data.current_message;
      const context = data.recent_context;
      if (!allowed.has(quote) || !Array.isArray(context) || !context.every(({ actor, text }) =>
          (actor === 'USER' && allowed.has(text)) || (actor === 'ASSISTANT' && text === '好的。'))) {
        return new Response('', { status: 400 });
      }
      const count = (counts.get(quote) || 0) + 1;
      if (count > ${accountCount}) {
        process.send?.({ providerFailure: 'QWEN_PROBE_BUDGET_EXHAUSTED' });
        return new Response('', { status: 429 });
      }
      counts.set(quote, count);
      process.send?.('extraction');
      process.send?.({ activeProviderCalls: ++activeProviderCalls });
      try {
        const result = await bridge.extract({ text: quote, context });
        if (!Array.isArray(result.candidates) || result.candidates.length > 5) throw new Error('QWEN_INVALID_CANDIDATES');
        process.send?.({ provider: true, latencyMs: result.latencyMs, bridgeMs: result.bridgeMs, usage: result.usage,
          model: result.modelVersion, emptyPositiveCase: result.candidates.length === 0 ? positives.get(quote) : undefined });
        return Response.json({ model: result.modelVersion, usage: result.usage,
          choices: [{ message: { content: JSON.stringify({ candidates: result.candidates }) } }] });
      } catch (error) {
        process.send?.({ providerFailure: error.message });
        return new Response('', { status: 502 });
      } finally {
        activeProviderCalls -= 1;
      }
    }
  ` : '';
  const program = `
    const { setTimeout: delay } = require('node:timers/promises');
    ${realSetup}
    const { Client } = require(${JSON.stringify(require.resolve('pg'))});
    const query = Client.prototype.query;
    Client.prototype.query = function (...args) {
      const result = query.apply(this, args);
      if (typeof args[0] !== 'string' || !args[0].startsWith('SELECT account_id FROM accounts WHERE account_id = $1 FOR UPDATE')) return result;
      if (!args[0].endsWith('NOWAIT')) {
        process.send?.('memory_lock_blocking');
        return result;
      }
      return result.catch((error) => {
        if (error.code === '55P03') process.send?.('memory_lock_yielded');
        throw error;
      });
    };
    global.fetch = async (_url, options) => {
      let body;
      try { body = JSON.parse(options.body); } catch { return new Response('', { status: 503 }); }
      if (body.input !== undefined && body.model === 'text-embedding-v4') {
        return Response.json({ id: 'mock-embedding', model: body.model, data: [{ embedding: [1, ...Array(1023).fill(0)] }], usage: { total_tokens: 8 } });
      }
      let data;
      try { data = JSON.parse(body.messages.at(-1).content); } catch { return new Response('', { status: 503 }); }
      const quote = data.current_message;
      if (typeof quote !== 'string') return new Response('', { status: 503 });
      ${real ? 'return forwardSynthetic(data);' : ''}
      process.send?.('extraction');
      await delay(1000, undefined, { signal: options.signal });
      const topic = /题材([a-z0-9]+)$/i.exec(quote)?.[1];
      const candidates = topic ? [{ category: 'interest', subject: 'self', assertion: 'explicit', quote, topic }] : [];
      return Response.json({ id: 'mock-scheduler', model: 'mock-scheduler', usage: { prompt_tokens: 8, completion_tokens: 8 },
        choices: [{ message: { content: JSON.stringify({ candidates }) } }] });
    };
    process.on('message', (message) => {
      if (message !== 'stop') return;
      ${real ? 'bridge.close();' : ''}
      process.emit('SIGINT');
      process.disconnect();
    });
    process.on('disconnect', () => {
      ${real ? 'bridge.close();' : ''}
      process.emit('SIGINT');
    });
    setInterval(() => {
      const cpu = process.cpuUsage();
      if (process.connected) process.send({ cpuMs: Math.round((cpu.user + cpu.system) / 1000), rssMiB: Math.round(process.memoryUsage().rss / 1048576) }, () => {});
    }, 1000).unref();
    require(${JSON.stringify(require.resolve('./run-workers'))});
  `;
  const child = spawn(process.execPath, ['-e', program], {
    env: { ...process.env, PGAPPNAME: 'qiyu-memory-bench-worker',
      DATABASE_URL: connectionString, QIYU_PERSISTENCE: 'postgres', QIYU_LLM_PROVIDER: 'qwen',
      QWEN_API_KEY: 'synthetic-only', QWEN_BASE_URL: 'https://synthetic.invalid/compatible-mode/v1' },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc']
  });
  let calls = 0;
  let cpuMs = 0;
  let rssMiB = 0;
  let exited = false;
  let lockYields = 0;
  let blockingLocks = 0;
  let providerPeak = 0;
  const providerSamples = [];
  let setReady;
  let failReady;
  const ready = real ? new Promise((resolve, reject) => { setReady = resolve; failReady = reject; }) : Promise.resolve();
  child.on('message', (message) => {
    if (message === 'extraction') calls += 1;
    else if (message === 'memory_lock_yielded') lockYields += 1;
    else if (message === 'memory_lock_blocking') blockingLocks += 1;
    else if (message === 'bridge_ready') setReady();
    else if (message === 'bridge_failed') failReady(new Error('QWEN_BENCHMARK_BRIDGE_START_FAILED'));
    else if (message?.provider) providerSamples.push(message);
    else if (/^QWEN_[A-Z_]+$/.test(message?.providerFailure)) console.error(JSON.stringify({ provider_failure: message.providerFailure }));
    else if (Number.isInteger(message?.activeProviderCalls)) providerPeak = Math.max(providerPeak, message.activeProviderCalls);
    else if (Number.isFinite(message?.cpuMs) && Number.isFinite(message?.rssMiB)) {
      cpuMs = Math.max(cpuMs, message.cpuMs);
      rssMiB = Math.max(rssMiB, message.rssMiB);
    }
  });
  const exit = new Promise((resolve) => {
    const stopped = (code) => {
      exited = true;
      failReady?.(new Error('BENCHMARK_WORKER_EXITED_BEFORE_BRIDGE_READY'));
      resolve(code);
    };
    child.once('exit', stopped);
    child.once('error', () => stopped(null));
  });
  return {
    ready,
    get calls() { return calls; },
    get cpuMs() { return cpuMs; },
    get rssMiB() { return rssMiB; },
    get exited() { return exited; },
    workerLocks() { return { nowait_yields: lockYields, blocking_lock_attempts: blockingLocks }; },
    providerStats() {
      return {
        attempted: calls, succeeded: providerSamples.length,
        peak_in_flight: providerPeak,
        latency_p95_ms: percentile(providerSamples.map(({ latencyMs }) => latencyMs), 0.95),
        bridge_roundtrip_p95_ms: percentile(providerSamples.map(({ bridgeMs }) => bridgeMs), 0.95),
        bridge_overhead_p95_ms: percentile(providerSamples.map(({ latencyMs, bridgeMs }) => bridgeMs - latencyMs), 0.95),
        models: [...new Set(providerSamples.map(({ model }) => model))],
        empty_positive_cases: providerSamples.flatMap(({ emptyPositiveCase }) => emptyPositiveCase ? [emptyPositiveCase] : []),
        prompt_tokens: providerSamples.reduce((total, { usage }) => total + (usage?.prompt_tokens || 0), 0),
        completion_tokens: providerSamples.reduce((total, { usage }) => total + (usage?.completion_tokens || 0), 0)
      };
    },
    async stop() {
      if (child.connected) child.send('stop', () => {});
      const timeout = setTimeout(() => child.kill(), 15000);
      try {
        if (await exit !== 0) throw new Error('scheduled Worker did not stop cleanly');
      } finally { clearTimeout(timeout); }
    }
  };
}
main().catch((error) => { console.error(error.message); process.exitCode = 1; });
