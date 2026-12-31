'use strict';

const { randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const { createApp } = require('../src/app');
const { parseDevFlags } = require('../src/development/dev-flags');
const { PostgresStore } = require('../src/persistence/postgres-store');
const { runAutomaticMemoryBatch } = require('../src/domain/automatic-memory-v2');
const { runMemoryConsolidation } = require('../src/domain/memory-v3-consolidation');
const { createQwenAutomaticMemoryExtractor, createQwenMemoryConsolidator, createQwenReplyGenerator,
  createQwenStreamingReplyGenerator } = require('../src/providers/qwen-adapter');

const operations = new Set(['send', 'drain', 'snapshot', 'preference', 'confirm', 'delete_conversation', 'delete_asset', 'revise_asset', 'references', 'fixture_role_switch']);

function validateScenario(scenario) {
  if (!scenario?.id?.startsWith('eval-dev-') || !Array.isArray(scenario.steps) || !scenario.steps.length ||
      scenario.steps.some((step) => !operations.has(step.op) || typeof step.id !== 'string' || !step.id ||
        !/^[a-z0-9_-]+$/u.test(step.account || 'a') || !/^[a-z0-9_-]+$/u.test(step.role || 'main')) ||
      new Set(scenario.steps.map(({ id }) => id)).size !== scenario.steps.length) {
    throw new TypeError('Expected a separately authored rehearsal scenario with supported, uniquely named steps');
  }
}

async function rehearseEvaluation({ databaseUrl, scenarios, fixtureFetch }) {
  const database = new URL(databaseUrl);
  if (!['127.0.0.1', '[::1]'].includes(database.hostname) || !/^\/qiyu_v3_eval_[a-f0-9]+$/u.test(database.pathname)) {
    throw new Error('Use an empty loopback database named qiyu_v3_eval_<hex>');
  }
  if (!Array.isArray(scenarios) || !scenarios.length || typeof fixtureFetch !== 'function') {
    throw new TypeError('Rehearsal requires development scenarios and an injected supplier fixture');
  }
  scenarios.forEach(validateScenario);
  const pool = new Pool({ connectionString: databaseUrl });
  const store = new PostgresStore({ pool });
  const auth = new Map();
  const flags = { QIYU_MEMORY_V3_MODE: 'active', QIYU_MEMORY_V3_WRITE: 'on', QIYU_MEMORY_V3_RECALL: 'on',
    QIYU_MEMORY_V31_MODE: 'active', QIYU_MEMORY_V31_PERCENT: '100', QIYU_MEMORY_V31_ACCOUNTS: '',
    QIYU_MEMORY_V31_TURN: 'on', QIYU_MEMORY_V31_RANKING: 'on',
    QIYU_MEMORY_V3_ACCOUNTS: '', QIYU_MEMORY_V3_PERCENT: '100', QIYU_AUTOMATIC_MEMORY_V2: 'active',
    QIYU_AUTOMATIC_MEMORY_V2_ACCOUNTS: '', QIYU_AUTOMATIC_MEMORY_V2_PERCENT: '100' };
  const previous = Object.fromEntries(Object.keys(flags).map((key) => [key, process.env[key]]));
  const env = { QIYU_LLM_PROVIDER: 'qwen', QWEN_API_KEY: 'rehearsal-only', QWEN_BASE_URL: 'https://memory-eval.invalid/v1' };
  const requests = [];
  const adapter = (phase) => ({ fetchImpl: async (_url, options) => {
    const body = JSON.parse(options.body);
    requests.push({ phase, stream: body.stream });
    return fixtureFetch(phase, body);
  } });
  const extract = createQwenAutomaticMemoryExtractor(env, adapter('extract'));
  const consolidate = createQwenMemoryConsolidator(env, adapter('consolidate'));
  const server = createApp({ store, summaryEnabled: false, trialAuth: { resolveAccessToken: (token) => auth.get(token) },
    devFlags: parseDevFlags({ QIYU_DEV_FLAGS: 'MEMORY_REFERENCES' }),
    replyGenerator: createQwenReplyGenerator(env, adapter('reply')),
    streamingReplyGenerator: createQwenStreamingReplyGenerator(env, adapter('reply')) });
  try {
    const { rows: [initial] } = await pool.query(`SELECT (SELECT count(*)::int FROM accounts) AS accounts,
      (SELECT count(*) = 3 FROM schema_migrations WHERE migration_id IN
        ('079_memory_v3_batch_coverage.sql', '138_memory_summary_scope.sql', '142_confirmed_v2_event_sources.sql')) AS migrated`);
    if (initial.accounts !== 0 || !initial.migrated) throw new Error('Expected a migrated, empty rehearsal database');
    Object.assign(process.env, flags);
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    const evidence = [];
    for (const scenario of scenarios) {
      const cursor = requests.length;
      const steps = await runScenario({ scenario, pool, store, auth, base, extract, consolidate });
      evidence.push({ id: scenario.id, steps, provider_requests: requests.slice(cursor) });
    }
    return { mode: 'MOCK', schedule: 'ADVANCED_IN_DISPOSABLE_DB', cases: evidence };
  } finally {
    if (server.listening) await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
    await pool.end();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
}

async function runScenario({ scenario, pool, store, auth, base, extract, consolidate }) {
  const accounts = new Map();
  const conversations = new Map();
  const sends = new Map();
  const confirmations = new Map();
  const evidence = [];
  const authorized = (account) => ({ authorization: `Bearer ${account.token}` });
  async function request(account, path, method = 'GET', body) {
    const response = await fetch(`${base}/api/v1${path}`, { method, signal: AbortSignal.timeout(10000),
      headers: { ...authorized(account), 'content-type': 'application/json', 'idempotency-key': randomUUID() },
      body: body === undefined ? undefined : JSON.stringify(body) });
    const data = response.status === 204 ? null : await response.json();
    if (!response.ok) throw Object.assign(new Error(`${method} ${path}: HTTP ${response.status} ${data?.error?.code || ''}`),
      { status: response.status, code: data?.error?.code });
    return data;
  }
  async function readReferences(account, messageId) {
    const path = `/messages/${messageId}`;
    try {
      const result = await request(account, `${path}/memory-references`);
      return { reference_state: 'RECORDED', ...result };
    } catch (error) {
      if (error.status !== 404 || error.code !== 'RESOURCE_NOT_FOUND') throw error;
      const { message } = await request(account, path);
      if (message?.message_id !== messageId || message.actor !== 'ASSISTANT') throw error;
      return { reference_state: 'NOT_RECORDED', references: [] };
    }
  }
  async function removeWithPreview(account, path) {
    const { impact_version } = await request(account, path + '/deletion-impact');
    if (!impact_version) throw new Error('Missing deletion impact version');
    return request(account, path, 'DELETE', { impact_version });
  }
  async function identity(accountKey, roleKey) {
    if (!accounts.has(accountKey)) {
      const account = { id: randomUUID(), token: randomUUID(), roles: new Map(), activeRole: null };
      await pool.query("INSERT INTO accounts (account_id, age_status) VALUES ($1, 'AGE_PASS')", [account.id]);
      await pool.query('INSERT INTO account_interaction_controls (account_id) VALUES ($1)', [account.id]);
      await pool.query(`INSERT INTO required_notices (account_id, type, notice_version, state, displayed_at)
        VALUES ($1, 'AI_IDENTITY', 'v3-eval', 'DISPLAYED', now())`, [account.id]);
      auth.set(account.token, account.id);
      accounts.set(accountKey, account);
    }
    const account = accounts.get(accountKey);
    if (!account.roles.has(roleKey)) {
      const id = randomUUID();
      await pool.query('INSERT INTO characters (account_id, character_id, status) VALUES ($1, $2, $3)',
        [account.id, id, account.activeRole ? 'ARCHIVED' : 'ACTIVE']);
      account.activeRole ??= id;
      account.roles.set(roleKey, id);
    }
    return [account, account.roles.get(roleKey)];
  }
  async function findAsset(account, roleId, sendId) {
    const source = sends.get(sendId);
    if (!source) throw new Error('Unknown evidence step');
    const { assets } = await request(account, '/relationship-assets');
    const confirmation = confirmations.get(sendId);
    const matches = assets.filter((asset) => asset.character_id === roleId &&
      (confirmation ? asset.source_candidate_id === confirmation.candidate_id : asset.automatic_source_message_id === source.user_id));
    if (matches.length !== 1) throw new Error(`Expected one live asset for ${sendId}, got ${matches.length}`);
    return matches[0];
  }
  for (const step of scenario.steps) {
    const [account, roleId] = await identity(step.account || 'a', step.role || 'main');
    let result;
    if (step.op === 'fixture_role_switch') {
      const prior = account.activeRole;
      await store.withAutomaticMemoryTransaction(account.id, async ({ client }) => {
        await client.query("UPDATE characters SET status = 'ARCHIVED' WHERE account_id = $1 AND character_id = $2", [account.id, prior]);
        await client.query("UPDATE characters SET status = 'ACTIVE' WHERE account_id = $1 AND character_id = $2", [account.id, roleId]);
      }, { write: true });
      account.activeRole = roleId;
      result = { source: 'ISOLATED_DB_FIXTURE', previous_role_id: prior, active_role_id: roleId };
    } else if (step.op === 'send') {
      if (account.activeRole !== roleId) throw new Error('Switch the rehearsal fixture to the requested role before sending');
      const key = JSON.stringify([account.id, roleId, step.conversation || 'original']);
      if (!conversations.has(key)) {
        const { conversation } = await request(account, '/conversations', 'POST', { character_id: roleId });
        conversations.set(key, conversation.conversation_id);
      }
      const conversationId = conversations.get(key);
      const posted = await request(account, `/conversations/${conversationId}/messages`, 'POST', {
        content: { text: step.text }, stream: step.stream === true });
      const assistant = step.stream ? await readStream(base, authorized(account), posted, (path) => request(account, path)) : posted.assistant_message;
      if (!assistant?.message_id || !posted.user_message?.message_id) throw new Error('Message did not produce a persisted reply');
      const { reference_state, references } = await readReferences(account, assistant.message_id);
      result = { conversation_id: conversationId, user_id: posted.user_message.message_id, assistant, reference_state, references };
      sends.set(step.id, result);
    } else if (step.op === 'drain') {
      const extraction = await runAutomaticMemoryBatch({ store, accountId: account.id, mode: 'active', extract });
      await store.withAutomaticMemoryTransaction(account.id, ({ client }) => client.query(`UPDATE memory_consolidation_jobs
        SET due_at = statement_timestamp() WHERE account_id = $1 AND state = 'PENDING' AND result_code IS NULL`, [account.id]), { write: true });
      let cycles = 0;
      while (cycles < 25 && await runMemoryConsolidation({ store, accountId: account.id, consolidate })) cycles++;
      const { rows: jobs } = await store.withAutomaticMemoryTransaction(account.id, ({ client }) => client.query(`SELECT state, result_code, completed_batches
        FROM memory_consolidation_jobs WHERE account_id = $1 ORDER BY character_id`, [account.id]));
      result = { extraction, cycles, jobs };
    } else if (step.op === 'preference') {
      result = await request(account, '/privacy/automatic-memory', 'POST', { enabled: step.enabled });
    } else if (step.op === 'confirm') {
      const source = sends.get(step.source);
      if (!source || account.activeRole !== roleId || confirmations.has(step.source)) throw new Error('Invalid rehearsal confirmation target');
      const { candidates } = await request(account, '/memory-candidates?character_id=' + roleId);
      const matches = candidates.filter(item => item.source_message_id === source.user_id && item.character_id === roleId &&
        item.state === 'CANDIDATE' && item.display_text === step.text);
      if (matches.length !== 1) throw new Error(`Expected one exact pending candidate for ${step.source}, got ${matches.length}`);
      const [item] = matches;
      result = await request(account, '/memory-candidates/' + item.candidate_id + '/confirm', 'POST', { expected_version: item.version });
      if (result.candidate?.state !== 'CONFIRMED' || result.asset?.source_candidate_id !== item.candidate_id ||
          result.asset?.origin !== 'USER_CONFIRMED') throw new Error('Explicit confirmation did not create the expected asset');
      confirmations.set(step.source, result.candidate);
    } else if (step.op === 'snapshot') {
      const scope = `?character_id=${roleId}&limit=50`;
      const { threads } = await request(account, `/memory-threads${scope}`);
      const details = await Promise.all(threads.map(({ thread_id }) => request(account, `/memory-threads/${thread_id}${scope}`)));
      const { assets } = await request(account, '/relationship-assets');
      const { candidates } = await request(account, '/memory-candidates');
      const { topics } = await request(account, `/memory-topics?character_id=${roleId}`);
      const preference = await request(account, '/privacy/automatic-memory');
      result = { threads: details, assets: assets.filter((item) => item.character_id === roleId),
        candidates: candidates.filter((item) => item.character_id === roleId), topics, preference };
    } else if (step.op === 'delete_conversation') {
      result = await removeWithPreview(account, `/conversations/${sends.get(step.source).conversation_id}`);
    } else if (step.op === 'references') {
      result = await readReferences(account, sends.get(step.source).assistant.message_id);
    } else {
      const asset = await findAsset(account, roleId, step.source);
      result = step.op === 'delete_asset' ? await removeWithPreview(account, `/relationship-assets/${asset.asset_id}`) :
        await request(account, `/relationship-assets/${asset.asset_id}`, 'PATCH', { expected_version: asset.version, display_text: step.text });
    }
    evidence.push({ id: step.id, op: step.op, result });
  }
  return evidence;
}

async function readStream(base, headers, posted, get) {
  const url = new URL(posted.stream.stream_url, base);
  if (url.origin !== base) throw new Error('SSE stream left the rehearsal server');
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(10000) });
  if (!response.ok || !response.headers.get('content-type')?.includes('text/event-stream')) throw new Error('Invalid SSE response');
  const frames = (await response.text()).split(/\r?\n\r?\n/u);
  const completed = frames.filter((frame) => /^event: message.completed$/mu.test(frame));
  if (completed.length !== 1 || !frames.some((frame) => /^event: message.chunk$/mu.test(frame)) ||
      frames.some((frame) => /^event: message\.(failed|cancelled|replaced)$/mu.test(frame))) throw new Error('SSE did not complete exactly once');
  const final = JSON.parse(completed[0].match(/^data: (.+)$/mu)[1]);
  return (await get(`/messages/${final.message_id}`)).message;
}

module.exports = { rehearseEvaluation };
