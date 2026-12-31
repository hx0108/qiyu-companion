'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { Pool } = require('pg');
const { PostgresStore, DEVELOPMENT_DATABASE_ACCOUNT_IDS } = require('../src/persistence/postgres-store');
const { createApp } = require('../src/app');
const { generateReply } = require('../src/domain/mock-adapter');
const { parseDevFlags } = require('../src/development/dev-flags');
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
    if (text === question) recalled.push(context.confirmed_assets.map(({ display_text }) => display_text));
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
  const server = createApp({ store, summaryEnabled: false, devFlags: parseDevFlags({ QIYU_DEV_FLAGS: 'MEMORY_REFERENCES' }),
    streamingReplyGenerator, replyGenerator: async (text, context) => {
    if (useSse) throw new Error('The SSE smoke must use the streaming path');
    if (text !== question) return generateReply(text, context);
    recalled.push(context.confirmed_assets.map(({ display_text }) => display_text));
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
  // A second, pre-displayed fixture version races the service's pending notice
  // when the database clock moves backwards. Acknowledge the actual notice.
  const { notices: [notice] } = await request('/required-notices');
  assert.ok(notice.notice_id && notice.notice_version);
  assert.equal(notice.displayed_at, null);
  await request(`/required-notices/${notice.notice_id}/displayed`, 'POST', { notice_version: notice.notice_version });
  const { notices: [displayed] } = await request('/required-notices');
  assert.equal(displayed.notice_id, notice.notice_id);
  assert.equal(displayed.state, 'DISPLAYED');
  assert.ok(displayed.displayed_at);
  const versions = await pool.query('SELECT notice_version, state FROM required_notices WHERE account_id = $1', [accountId]);
  assert.deepEqual(versions.rows, [{ notice_version: notice.notice_version, state: 'DISPLAYED' }]);
  // A legacy true boolean is not consent. Exercise the public choice and
  // verify that a new request reads the durable version before extraction.
  const oldChoice = await request('/privacy/automatic-memory');
  assert.equal(oldChoice.enabled, false);
  const choice = await request('/privacy/automatic-memory', 'POST', { enabled: true, expected_version: oldChoice.version });
  assert.deepEqual(choice, { enabled: true, source: 'USER', version: oldChoice.version + 1 });
  assert.deepEqual(await request('/privacy/automatic-memory'), choice);
  async function confirmStage(message, text) {
    const id = message.user_message.message_id;
    const { candidates } = await request('/memory-candidates');
    const pending = candidates.filter(item => item.source_message_id === id && item.normalized_value?.extraction_policy === 'v2');
    assert.equal(pending.length, 1);
    const [candidate] = pending;
    assert.equal(candidate.display_text, text);
    assert.equal(candidate.normalized_value.source_id, id);
    const before = await request('/relationship-assets');
    assert.ok(!before.assets.some(asset => asset.display_text === text));
    const { asset } = await request(`/memory-candidates/${candidate.candidate_id}/confirm`, 'POST', { expected_version: candidate.version });
    assert.equal(asset.origin, 'USER_CONFIRMED');
    const { rows } = await scoped(client => client.query(`SELECT s.display_text FROM relationship_assets s
      JOIN memory_candidates n ON n.candidate_id = s.source_candidate_id
      WHERE n.source_message_id = $1 AND n.state = 'CONFIRMED' AND s.state = 'ACTIVE'
        AND s.activation_actor = 'USER' AND s.automatic_source_message_id IS NULL`, [id]));
    assert.deepEqual(rows.map(row => row.display_text), [text]);
    return asset;
  }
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
    await confirmStage(message, text);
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

  // The surviving stage can be read, but its old authorization cannot be
  // replayed for a new consolidation after deletion advances the epoch.
  const currentJob = () => scoped(async (client) => (await client.query(
    'SELECT state, result_code FROM memory_consolidation_jobs')).rows[0]);
  const makeDue = () => scoped((client) => client.query("UPDATE memory_consolidation_jobs SET due_at = now() - interval '1 second'"));
  await makeDue();
  let staleCalls = 0;
  assert.equal(await runMemoryConsolidation({ store, accountId, consolidate: async () => { staleCalls++; } }), false);
  assert.equal(staleCalls, 0);
  assert.deepEqual(await currentJob(), { state: 'COMPLETED', result_code: 'NO_SOURCES' });

  // Fresh, independent sources exercise the write switch and unknown outcome
  // without increasing the four-call budget in the explicit live smoke.
  const topic = '青木桥梁模型比赛';
  async function addCurrentSource(text) {
    const message = await send(afterDeleteConversation, text);
    const outcomes = await runAutomaticMemoryBatch({ store, accountId, mode: 'active', extract: async input => ({
      modelVersion: 'rollback-fixture',
      candidates: input === text ? [{ category: 'recent', subject: 'self', assertion: 'explicit', quote: text, topic }] : []
    }) });
    assert.ok(outcomes.length && outcomes.every(outcome => outcome === 'COMPLETED'));
    return confirmStage(message, text);
  }
  const fresh = await addCurrentSource(`我准备${topic}`);
  await makeDue();
  const submitted = [];
  assert.ok(await runMemoryConsolidation({ store, accountId, consolidate: async sources => {
    submitted.push(...sources.map(source => source.asset_id));
    process.env.QIYU_MEMORY_V3_WRITE = 'off';
    return { operations: [] };
  } }));
  assert.deepEqual(submitted, [fresh.asset_id]);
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
  assert.ok(recalled[2].includes(planned), 'V2 must still recall the surviving user-confirmed asset');
  assert.ok(!recalled[2].includes(completed));
  const before = await request('/relationship-assets');
  const surviving = before.assets.find((asset) => asset.display_text === planned);
  assert.ok(surviving, 'The two switches must preserve the underlying fact');

  process.env.QIYU_MEMORY_V3_WRITE = 'on';
  const latest = await addCurrentSource(`我完成了${topic}`);
  await makeDue();
  let attempts = 0;
  const received = [];
  const timeout = async sources => {
    attempts++;
    received.push(...sources.map(source => source.asset_id));
    throw Object.assign(new Error('Synthetic timeout'), { code: 'QWEN_TIMEOUT' });
  };
  assert.ok(await runMemoryConsolidation({ store, accountId, consolidate: timeout }));
  assert.deepEqual(await currentJob(), { state: 'FAILED', result_code: 'PROVIDER_OUTCOME_UNKNOWN' });
  assert.equal(await runMemoryConsolidation({ store, accountId, consolidate: timeout }), false);
  assert.equal(attempts, 1);
  assert.deepEqual(received.sort(), [fresh.asset_id, latest.asset_id].sort());
  assert.equal(calls.length, 4);
});
