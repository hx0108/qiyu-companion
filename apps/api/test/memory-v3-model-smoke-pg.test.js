'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { Pool } = require('pg');
const { PostgresStore, DEVELOPMENT_DATABASE_ACCOUNT_IDS } = require('../src/persistence/postgres-store');
const { createApp } = require('../src/app');
const { generateReply } = require('../src/domain/mock-adapter');
const { evaluateCandidates, runAutomaticMemoryBatch } = require('../src/domain/automatic-memory-v2');
const { runMemoryConsolidation } = require('../src/domain/memory-v3-consolidation');
const { eventEffectiveDate } = require('../src/domain/memory-v3-events');
const { DEFAULT_BASE_URL, DEFAULT_MODEL, createQwenAutomaticMemoryExtractor,
  createQwenMemoryConsolidator, createQwenReplyGenerator, createQwenStreamingReplyGenerator } = require('../src/providers/qwen-adapter');
const { openQwenSmokeBridge, anchor, planned: plannedLive, completed, question } = require('./helpers/memory-v3-qwen-ssh');

const db = process.env.QIYU_MEMORY_V3_SMOKE_DATABASE_URL;
const live = process.env.QIYU_MEMORY_V3_EXECUTE_SYNTHETIC === '1';
const useSsh = live && process.env.QIYU_MEMORY_V3_QWEN_SSH === '1';
const useSse = process.env.QIYU_MEMORY_V3_SMOKE_SSE === '1';
const planned = live ? plannedLive : `我前天准备${anchor}`;

test('V3 resolves only a supported calendar day and uses the source offset across midnight', () => {
  const input = { display_text: `我昨天通过了${anchor}的一面`, expressed_at: '2026-11-09T17:30:00.000Z' };
  assert.equal(eventEffectiveDate(input), null);
  assert.equal(eventEffectiveDate({ ...input, source_utc_offset_minutes: 480 }), '2026-11-09');
  assert.equal(eventEffectiveDate({ ...input, source_utc_offset_minutes: 0 }), '2026-11-08');
  assert.equal(eventEffectiveDate({ display_text: `我2024年2月29日通过了${anchor}的一面` }), '2024-02-29');
  assert.equal(eventEffectiveDate({ display_text: `我2026年2月29日通过了${anchor}的一面` }), null);
});

test('V3 keeps a dated milestone separate from the retention expiry', () => {
  const text = `我2026年11月1日通过了${anchor}的一面`;
  const proposal = [{ category: 'recent', subject: 'self', assertion: 'explicit', quote: text, topic: anchor }];
  const [v2] = evaluateCandidates(text, proposal);
  const [v3] = evaluateCandidates(text, proposal, { eventSourceId: 'source' });
  assert.equal(v2.expiresAt, '2026-11-02T00:00:00.000Z');
  assert.equal(v3.eventSignal.stage, 'IN_PROGRESS');
  assert.equal(v3.expiresAt, undefined);
  assert.equal(v3.needsConfirmation, false);
});

function fixture(stage, body) {
  if (stage.startsWith('extract')) {
    const text = stage === 'extract-planned' ? planned : completed;
    return { candidates: [{ category: 'recent', subject: 'self', assertion: 'explicit', quote: text, topic: anchor }] };
  }
  if (stage === 'consolidate') {
    const assets = JSON.parse(body.messages.at(-1).content).assets;
    return { operations: [{ operation: 'LINK_EVENT', asset_ids: assets.map((asset) => asset.asset_id) }] };
  }
  return { schema_version: 'companion_reply.v1', reply_text: '记得，你已经拿到录用通知了。', style_tags: [],
    emotion: 'calm', speech: { eligible: false, style: null }, image_suggestion: { eligible: false, scene_code: null },
    world_state_patch_candidate: null, reality_action_candidate: null };
}

test('V3 synthetic model smoke links two stages and uses current evidence in a new conversation', {
  skip: !db && !live
}, async (t) => {
  assert.ok(db && /^\/qiyu_v3_smoke_[0-9a-f]+$/.test(new URL(db).pathname), 'Use a disposable V3 smoke database');
  const key = live && !useSsh ? process.env.QWEN_API_KEY || process.env.DASHSCOPE_API_KEY : 'fixture';
  assert.ok(key, 'Qwen credential is required for explicit live execution');
  const pool = new Pool({ connectionString: db });
  t.after(() => pool.end());
  const { rows: [initial] } = await pool.query('SELECT count(*)::int AS accounts FROM accounts');
  assert.equal(initial.accounts, 0, 'The disposable smoke database must be empty');
  const store = new PostgresStore({ pool });
  const accountId = DEVELOPMENT_DATABASE_ACCOUNT_IDS.acct_dev_alice;
  const characterId = randomUUID();
  const env = { QIYU_LLM_PROVIDER: 'qwen', QWEN_API_KEY: key, QWEN_BASE_URL: DEFAULT_BASE_URL, QWEN_MODEL: DEFAULT_MODEL };
  Object.assign(process.env, { QIYU_MEMORY_V3_MODE: 'active', QIYU_MEMORY_V3_ACCOUNTS: accountId,
    QIYU_MEMORY_V3_WRITE: 'on', QIYU_MEMORY_V3_RECALL: 'on',
    QIYU_AUTOMATIC_MEMORY_V2: 'active', QIYU_AUTOMATIC_MEMORY_V2_ACCOUNTS: accountId });
  await pool.query("INSERT INTO accounts (account_id, age_status, automatic_memory_enabled) VALUES ($1, 'AGE_PASS', true)", [accountId]);
  await pool.query('INSERT INTO account_interaction_controls (account_id) VALUES ($1)', [accountId]);
  await pool.query(`INSERT INTO required_notices (account_id, type, notice_version, state, displayed_at)
    VALUES ($1, 'AI_IDENTITY', 'v3-smoke', 'DISPLAYED', now())`, [accountId]);
  await pool.query('INSERT INTO characters (account_id, character_id) VALUES ($1, $2)', [accountId, characterId]);
  const bridge = useSsh ? openQwenSmokeBridge({ streamReply: useSse }) : null;
  if (bridge) {
    t.after(bridge.close);
    await bridge.ready;
  }

  const calls = [];
  let upstreamFailed = false;
  function dependencies(stage) {
    return { fetchImpl: async (url, options) => {
      if (upstreamFailed || calls.length >= 4 || calls.some((call) => call.stage === stage)) {
        throw new Error('V3 smoke call limit');
      }
      const started = performance.now();
      const call = { stage };
      calls.push(call);
      try {
        const body = JSON.parse(options.body);
        const response = bridge ? await bridge.request(stage, url, options) : live ? await fetch(url, { ...options, redirect: 'error' }) :
          body.stream ? new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: '记得，你已经拿到录用通知了。' } }] }) +
            '\n\ndata: ' + JSON.stringify({ choices: [], usage: { prompt_tokens: 1, completion_tokens: 1 } }) + '\n\ndata: [DONE]\n\n',
          { headers: { 'content-type': 'text/event-stream' } }) : Response.json({
            id: 'fixture', model: DEFAULT_MODEL, choices: [{ message: { content: JSON.stringify(fixture(stage, body)) } }],
            usage: { prompt_tokens: 1, completion_tokens: 1 }
          });
        call.http_status = response.status;
        if (!response.ok) {
          upstreamFailed = true;
          const problem = await response.clone().json().catch(() => null);
          const code = problem?.error?.code ?? problem?.code;
          if (typeof code === 'string' && /^[A-Za-z][A-Za-z0-9_.]{0,59}$/.test(code)) call.provider_error_code = code;
          return response;
        }
        if (body.stream) {
          assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/u);
          return response;
        }
        const payload = await response.clone().json();
        call.model = payload.model;
        call.input_tokens = payload.usage?.prompt_tokens;
        call.output_tokens = payload.usage?.completion_tokens;
        return response;
      } catch (error) {
        upstreamFailed = true;
        call.outcome = error.name === 'AbortError' ? 'TIMEOUT' : 'TRANSPORT_ERROR';
        throw error;
      } finally {
        call.latency_ms = Math.round(performance.now() - started);
      }
    } };
  }
  t.after(() => t.diagnostic(JSON.stringify({ source: live ? 'REAL_PROVIDER' : 'FIXTURE', transport: useSsh ? 'SSH_WORKER' : 'DIRECT', calls })));

  const firstConversation = randomUUID();
  const recallConversation = randomUUID();
  const afterDeleteConversation = randomUUID();
  for (const id of [firstConversation, recallConversation, afterDeleteConversation]) {
    await pool.query(`INSERT INTO conversations (conversation_id, account_id, character_id, retention_expires_at)
      VALUES ($1, $2, $3, now() + interval '1 day')`, [id, accountId, characterId]);
  }
  const recalled = [];
  let shouldUseProvider = true;
  const reply = createQwenReplyGenerator(env, dependencies('reply'));
  const streamReply = useSse ? createQwenStreamingReplyGenerator(env, dependencies('reply')) : null;
  const streamingReplyGenerator = useSse ? { async generateStream(text, context, push, signal) {
    if (text === question) recalled.push(context.automatic_assets.map(({ display_text }) => display_text));
    if (text === question && shouldUseProvider) {
      const started = performance.now();
      const result = await streamReply.generateStream(text, context, push, signal);
      const call = calls.find((item) => item.stage === 'reply');
      Object.assign(call, { model: result.model_version, input_tokens: result.usage?.prompt_tokens,
        output_tokens: result.usage?.completion_tokens, stream_total_ms: Math.round(performance.now() - started) });
      return result;
    }
    await push('好，我知道了。');
    return { reply_text: '好，我知道了。', provider: 'fixture', model_version: 'fixture', ai_generated: true };
  } } : null;
  const server = createApp({ store, summaryEnabled: false, streamingReplyGenerator, replyGenerator: async (text, context) => {
    if (useSse) throw new Error('The SSE smoke must use the streaming path');
    if (text !== question) return generateReply(text, context);
    recalled.push(context.automatic_assets.map(({ display_text }) => display_text));
    return shouldUseProvider ? reply(text, context) : generateReply(text, context);
  } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  async function request(path, method = 'GET', body) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1${path}`, {
      method, headers: { authorization: 'Bearer dev-alice-token', 'content-type': 'application/json', 'idempotency-key': randomUUID() },
      body: body ? JSON.stringify(body) : undefined
    });
    const payload = response.status === 204 ? null : await response.json();
    assert.ok(response.ok, `${method} ${path}: HTTP ${response.status} ${payload?.error?.code ?? ''}`);
    return payload;
  }
  async function send(conversation, text) {
    const accepted = await request(`/conversations/${conversation}/messages`, 'POST', { content: { text }, stream: useSse });
    if (!useSse) return accepted;
    assert.equal(accepted.status, 'ACCEPTED');
    assert.equal(accepted.assistant_message, null);
    const response = await fetch(new URL(accepted.stream.stream_url, `http://127.0.0.1:${server.address().port}`), {
      headers: { authorization: 'Bearer dev-alice-token' }
    });
    assert.ok(response.ok);
    assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/u);
    const frames = (await response.text()).split(/\r?\n\r?\n/u);
    const completedFrames = frames.filter((frame) => /^event: message.completed$/mu.test(frame));
    assert.equal(completedFrames.length, 1, 'The SSE reply must complete exactly once');
    assert.ok(frames.some((frame) => /^event: message.chunk$/mu.test(frame)), 'The SSE reply must send a visible fragment');
    assert.ok(!frames.some((frame) => /^event: message\.(failed|cancelled|replaced)$/mu.test(frame)));
    const final = JSON.parse(completedFrames[0].match(/^data: (.+)$/mu)[1]);
    const { message } = await request(`/messages/${final.message_id}`);
    return { ...accepted, assistant_message: message, provider: message.provider };
  }
  const scoped = (operation) => store.withAutomaticMemoryTransaction(accountId, ({ client }) => operation(client), { write: true });
  const stages = [['extract-planned', planned], ['extract-completed', completed]];
  if (!live) {
    await request('/proactive-preferences', 'PUT', { timezone_offset_minutes: 480 });
    stages.reverse();
  }
  let expectedDay = null;
  for (const [stage, text] of stages) {
    const message = await send(firstConversation, text);
    if (!live && stage === 'extract-planned') {
      // Simulate a user changing their timezone between message commit and worker pickup.
      await request('/proactive-preferences', 'PUT', { timezone_offset_minutes: -420 });
      expectedDay = eventEffectiveDate({ display_text: text, expressed_at: message.user_message.created_at, source_utc_offset_minutes: 480 });
      assert.ok(expectedDay);
    }
    const extract = createQwenAutomaticMemoryExtractor(env, dependencies(stage));
    assert.deepEqual(await runAutomaticMemoryBatch({ store, accountId, mode: 'active', extract }), ['COMPLETED']);
    const { rows } = await scoped((client) => client.query(`SELECT display_text FROM relationship_assets
      WHERE automatic_source_message_id = $1 AND state = 'ACTIVE'`, [message.user_message.message_id]));
    assert.deepEqual(rows.map((row) => row.display_text), [text], `Missing grounded asset for ${stage}`);
  }
  await scoped((client) => client.query("UPDATE memory_consolidation_jobs SET due_at = now() - interval '1 second'"));
  const consolidate = createQwenMemoryConsolidator(env, dependencies('consolidate'));
  assert.ok(await runMemoryConsolidation({ store, accountId, consolidate }));
  const { rows: [job] } = await scoped((client) => client.query('SELECT state, result_code FROM memory_consolidation_jobs'));
  t.diagnostic(JSON.stringify({ consolidation: job }));
  assert.equal(job.state, 'COMPLETED');
  const path = `/memory-threads?character_id=${characterId}`;
  const { threads: [thread] } = await request(path);
  assert.ok(thread, 'Model did not link the two grounded event stages');
  assert.equal(thread.current.stage, 'COMPLETED');
  if (!live) {
    const detail = await request(`/memory-threads/${thread.thread_id}?character_id=${characterId}&limit=1`);
    assert.equal(detail.entries[0].effective_date, null);
    const earlier = await request(`/memory-threads/${thread.thread_id}?character_id=${characterId}&limit=1&cursor=${detail.next_cursor}`);
    assert.equal(earlier.entries[0].effective_date, expectedDay);
    assert.ok(Date.parse(earlier.entries[0].expressed_at) >= Date.parse(detail.entries[0].expressed_at));
  }

  const answer = await send(recallConversation, question);
  assert.ok(recalled[0].includes(completed));
  assert.ok(!recalled[0].includes(planned));
  assert.equal(answer.provider, 'qwen');
  t.diagnostic(JSON.stringify({ synthetic_reply: answer.assistant_message.text, recalled: recalled[0] }));
  assert.match(answer.assistant_message.text, /录用|offer/i);
  assert.doesNotMatch(answer.assistant_message.text, /没拿到|未拿到|还在准备|尚未录用/u);
  assert.equal(calls.length, 4);
  const refsPath = `/messages/${answer.assistant_message.message_id}/memory-references`;
  const { references } = await request(refsPath);
  assert.deepEqual(references.map(({ id, available }) => [id, available]), [[thread.current.asset_id, true]]);

  await request(`/relationship-assets/${thread.current.asset_id}`, 'DELETE');
  const { references: revoked } = await request(refsPath);
  assert.deepEqual(revoked.map(({ id, available, reason }) => [id, available, reason]), [[thread.current.asset_id, false, 'DELETED']]);
  assert.equal((await request(path)).threads[0].current.stage, 'PLANNED');
  shouldUseProvider = false;
  await send(afterDeleteConversation, question);
  assert.ok(recalled[1].includes(planned));
  assert.ok(!recalled[1].includes(completed));

  // Exercise operational rollback with the same persisted assets, without
  // increasing the four-call budget in the explicit live smoke.
  const currentJob = () => scoped(async (client) => (await client.query(
    'SELECT state, result_code FROM memory_consolidation_jobs')).rows[0]);
  const makeDue = () => scoped((client) => client.query("UPDATE memory_consolidation_jobs SET due_at = now() - interval '1 second'"));
  await makeDue();
  assert.ok(await runMemoryConsolidation({ store, accountId, consolidate: async () => {
    process.env.QIYU_MEMORY_V3_WRITE = 'off';
    return { operations: [] };
  } }));
  assert.deepEqual(await currentJob(), { state: 'CANCELLED', result_code: 'SCOPE_REVOKED' });
  assert.equal((await request(path)).threads[0].current.stage, 'PLANNED');
  const fallbackConversation = randomUUID();
  await pool.query(`INSERT INTO conversations (conversation_id, account_id, character_id, retention_expires_at)
    VALUES ($1, $2, $3, now() + interval '1 day')`, [fallbackConversation, accountId, characterId]);
  process.env.QIYU_MEMORY_V3_RECALL = 'off';
  const v3Recall = await store.withAccountTransaction(accountId,
    (scopedStore) => scopedStore.loadMemoryV3Recall({ accountId, characterId }));
  assert.deepEqual(v3Recall, { topicAssets: [], threads: [] });
  await send(fallbackConversation, question);
  assert.ok(recalled[2].includes(planned), 'V2 must still recall the surviving automatic asset');
  assert.ok(!recalled[2].includes(completed));
  const before = await request('/relationship-assets');
  const surviving = before.assets.find((asset) => asset.display_text === planned);
  assert.ok(surviving, 'The two switches must preserve the underlying fact');

  process.env.QIYU_MEMORY_V3_WRITE = 'on';
  await scoped((client) => client.query('UPDATE relationship_assets SET display_text = $2 WHERE asset_id = $1',
    [surviving.asset_id, `正在准备${anchor}`]));
  await makeDue();
  let attempts = 0;
  const timeout = async () => {
    attempts++;
    throw Object.assign(new Error('Synthetic timeout'), { code: 'QWEN_TIMEOUT' });
  };
  assert.ok(await runMemoryConsolidation({ store, accountId, consolidate: timeout }));
  assert.deepEqual(await currentJob(), { state: 'FAILED', result_code: 'PROVIDER_OUTCOME_UNKNOWN' });
  assert.equal(await runMemoryConsolidation({ store, accountId, consolidate: timeout }), false);
  assert.equal(attempts, 1);
});
