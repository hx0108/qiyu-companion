'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DevelopmentStore } = require('../src/domain/store');
const { MediaEntitlementService } = require('../src/domain/media-entitlement-service');
const { CallAudioBufferRegistry } = require('../src/domain/call-audio-buffer');
const { createCall, createTurn, transitionTurn } = require('../src/domain/call-session');
const { executeCallTurn, executeGreeting } = require('../src/domain/call-turn-engine');
const { effectiveChatSource } = require('../src/domain/effective-chat-turn');
const { balanceFor } = require('../src/domain/entitlement-ledger');

const NOW = new Date('2026-09-13T12:00:00.000Z');
const ACCOUNT_ID = 'acct_dev_alice';

// ---- 测试替身 ----

function fakeMediaStore() {
  return {
    createPendingJob: async () => {},
    updateJob: async () => {},
    putAudio: async ({ assetId, bytes, mimeType }) => ({ mimeType, byteLength: bytes.length, checksum: `chk_${assetId}`, objectKey: `dev/${assetId}.mp3` })
  };
}

function fakeTtsGenerator({ onSecondSentence } = {}) {
  let counter = 0;
  const generator = (input) => generator.synthesizeStream(input);
  generator.provider = 'tencent-tts';
  generator.modelVersion = 'TextToStreamAudioWS:emotion-v1';
  generator.voiceProfileFor = () => ({ voice_id: 'tencent-standard-101001', voice_version: 'provider-catalog-2026-09', authorization_record_id: 'rec-1', rights_review_id: 'rr-1', rights_review_state: 'APPROVED' });
  generator.synthesizeStream = async ({ text, onAudioSegment, signal }) => {
    counter += 1;
    if (signal?.aborted) throw Object.assign(new Error('已中止'), { code: 'TENCENT_TTS_STREAM_ABORTED' });
    if (onSecondSentence && counter === 2) return onSecondSentence({ onAudioSegment });
    onAudioSegment(Buffer.from(`mp3:${text}`));
    onAudioSegment(Buffer.from('!'));
    return { asset: { bytes: Buffer.from(`mp3:${text}!`), mimeType: 'audio/mpeg', byteLength: text.length + 5 }, providerRequestId: `tts_req_${counter}` };
  };
  return generator;
}

function buildDeps(overrides = {}) {
  const asrTranscriber = overrides.asrTranscriber || (async () => ({ text: '今天心情怎么样？', providerRequestId: 'asr_req_1' }));
  const moderatorDecisions = overrides.moderatorDecisions || {};
  const textModerator = async ({ direction }) => ({
    decision: moderatorDecisions[direction] || 'PASS', policyVersion: 'tms-v1', providerRequestId: `tms_${direction}`
  });
  const streamingReplyGenerator = {
    provider: 'qwen', modelVersion: 'qwen-max-v1',
    generateStream: overrides.generateStream || (async (text, contextPack, onFragment) => {
      await onFragment('我在呢。');
      await onFragment('想听点开心的吗？');
      return { reply_text: '我在呢。想听点开心的吗？', provider: 'qwen', model_version: 'qwen-max-v1', usage: { input_tokens: 12, output_tokens: 20 }, memory_candidate: null };
    })
  };
  const deps = {
    audioRegistry: new CallAudioBufferRegistry(),
    asrTranscriber,
    ttsGenerator: overrides.ttsGenerator === undefined ? fakeTtsGenerator() : overrides.ttsGenerator,
    streamingReplyGenerator,
    replyGenerator: overrides.replyGenerator || null,
    textModerator,
    embeddingProvider: null,
    mediaStore: fakeMediaStore(),
    mediaEntitlementService: overrides.mediaEntitlementService === undefined ? null : overrides.mediaEntitlementService,
    buildContextPack: async () => ({ character: { name: '小栖' } }),
    ownConversation: (store, accountId, conversationId) => {
      const conversation = store.conversations.get(conversationId);
      if (!conversation || conversation.account_id !== accountId) throw new Error('会话不存在');
      return conversation;
    },
    requireOpenConversation: () => {},
    authorize: () => {},
    normalizePersonaGender: (value) => (value === 'male' ? 'male' : 'female'),
    normalizeUnpromptedSelfIntro: (wrapped) => wrapped,
    currentWorldState: () => ({ world_state_id: 'ws_000001', state_version: 3 }),
    publicWorldState: (state) => state,
    estimateAudioSeconds: (byteLength) => Math.max(1, Math.ceil(byteLength / 32000)),
    estimateTtsSeconds: (text) => Math.max(1, Math.ceil(String(text).length / 4)),
    resolvedTtsVoiceProfile: (generator, gender) => generator.voiceProfileFor(gender)
  };
  return deps;
}

function fixtureStore() {
  const store = new DevelopmentStore();
  store.characters.set('chr_000001', { character_id: 'chr_000001', account_id: ACCOUNT_ID, persona: { gender: 'female' }, status: 'ACTIVE' });
  store.conversations.set('conv_000001', { conversation_id: 'conv_000001', account_id: ACCOUNT_ID, character_id: 'chr_000001', state: 'OPEN' });
  store.worldStates.set('chr_000001', { character_id: 'chr_000001', mood_code: 'HAPPY' });
  return store;
}

// 试用权益账本：tts 30 分钟、asr 15 分钟（与封测试用档同量级）。
function entitlementServiceFor(store, { asrMinutes = 15, ttsMinutes = 30 } = {}) {
  const subscription = { subscription_id: 'sub_000001', account_id: ACCOUNT_ID, state: 'TRIAL', period_end: new Date(NOW.getTime() + 7 * 86400000).toISOString() };
  store.subscriptions.set(subscription.subscription_id, subscription);
  const service = new MediaEntitlementService({ store, now: () => NOW });
  service.grantSubscriptionCycle({ subscription, product: { image_quota: 3, tts_minutes: ttsMinutes, asr_minutes: asrMinutes }, sourceEventId: 'evt_trial_grant_1' });
  return service;
}

// 走完客户端协议前半段：创建通话与回合、上传、finalize 端点的封账（seal）
// 与状态推进；SSE produce 随后 consume。
function finalizedTurn(store, deps) {
  const call = createCall(store, { accountId: ACCOUNT_ID, conversationId: 'conv_000001', characterId: 'chr_000001', now: NOW });
  const turn = createTurn(store, call, { now: NOW });
  transitionTurn(store, turn, 'UPLOADING', {}, NOW);
  deps.audioRegistry.createBuffer(turn.turn_id);
  deps.audioRegistry.appendChunk(turn.turn_id, { chunkIndex: 0, bytes: Buffer.alloc(32000, 1) });
  deps.audioRegistry.seal(turn.turn_id);
  transitionTurn(store, turn, 'FINALIZED', {}, NOW);
  return { call, turn };
}

function collect() {
  const events = [];
  return { events, emit: (event, data) => events.push({ event, data }) };
}

function eventNames(events) { return events.map((item) => item.event); }

// ---- 回合主链路 ----

for (const mode of ['stream', 'fallback', 'revoked', 'aborted']) {
  test('T08 首句等待可释放账户锁，重新加载后再审核、播放和结算 ' + mode, async () => {
    const store = fixtureStore();
    const { events, emit } = collect();
    const abort = new AbortController();
    let detached = false;
    let dispatched = 0;
    let retries = 0;
    let fallbackVerified = false;
    let providerSignal;
    const stages = [];
    const deps = buildDeps({
      mediaEntitlementService: entitlementServiceFor(store),
      generateStream: async (text, context, push, signal) => {
        dispatched++;
        providerSignal = signal;
        stages.push(['model', detached]);
        if (mode === 'fallback') throw new Error('stream unavailable');
        await push('第一句。');
        stages.push(['continued', detached]);
        await push('第二句。');
        return { reply_text: '第一句。第二句。', provider: 'synthetic', ai_generated: true };
      },
      replyGenerator: async () => {
        retries++;
        assert.equal(fallbackVerified, true);
        stages.push(['fallback', detached]);
        return { reply_text: '在听呢。', provider: 'synthetic', ai_generated: true };
      }
    });
    deps.textModerator = async ({ direction }) => {
      stages.push([direction, detached]);
      return { decision: 'PASS', policyVersion: 'fixture' };
    };
    const { call, turn } = finalizedTurn(store, deps);
    store.runMemoryProvider = async (input, generate) => {
      assert.equal(input.callTurnId, turn.turn_id);
      assert.equal(input.sourceId, turn.user_message_id);
      assert.equal(input.conversationId, call.conversation_id);
      assert.equal(input.reservation.account_id, ACCOUNT_ID);
      assert.equal(turn.state, 'THINKING');
      detached = true;
      store.verifyTurnContext = async () => { fallbackVerified = detached; };
      await generate();
      delete store.verifyTurnContext;
      assert.equal(events.some(e => ['call.turn.audio', 'call.turn.text'].includes(e.event)), false);
      assert.equal([...store.mediaJobs.values()].some(job => job.type === 'TTS'), false);
      for (const key of ['callSessions', 'callTurns', 'conversations', 'accounts', 'messages', 'mediaJobs']) {
        store[key] = structuredClone(store[key]);
      }
      detached = false;
      store.callSessions.get(call.call_id).fresh = true;
      if (mode === 'aborted') abort.abort();
      if (mode === 'revoked') throw Object.assign(new Error('revoked'), { code: 'MEMORY_CONTEXT_CHANGED' });
    };
    const run = executeCallTurn(deps, { store, account: store.account(ACCOUNT_ID), call, turn, emit, signal: abort.signal });
    if (mode === 'revoked') {
      await assert.rejects(run, { code: 'MEMORY_CONTEXT_CHANGED' });
      assert.equal(providerSignal.aborted, true);
    } else await run;
    assert.equal(dispatched, 1);
    assert.equal(retries, mode === 'fallback' ? 1 : 0);
    assert.deepEqual(stages.slice(0, 2), [['INPUT', false], ['model', true]]);
    assert.ok(stages.filter(([name]) => name === 'OUTPUT').every(([, released]) => !released));
    assert.equal(store.callSessions.get(call.call_id).fresh, true);
    assert.equal(store.callSessions.get(call.call_id).asr_seconds_used, 1);
    assert.equal(turn.state, 'THINKING');
    if (['aborted', 'revoked'].includes(mode)) {
      assert.equal(events.some(e => ['call.turn.audio', 'call.turn.text', 'call.turn.completed'].includes(e.event)), false);
      assert.equal([...store.messages.values()].some(m => m.actor === 'ASSISTANT'), false);
      if (mode === 'aborted') assert.equal(store.callTurns.get(turn.turn_id).state, 'INTERRUPTED');
      return;
    }
    assert.deepEqual(stages[2], mode === 'fallback' ? ['fallback', true] : ['OUTPUT', false]);
    assert.equal(store.callTurns.get(turn.turn_id).state, 'COMPLETED');
    assert.equal(events.at(-1).event, 'call.turn.completed');
    assert.ok(events.some(e => e.event === 'call.turn.audio'));
    assert.ok([...store.messages.values()].some(m => m.actor === 'ASSISTANT'));
  });
}

test('T08 供应商输入用量超过预留时显式失败、释放本轮额度并保留已播内容', async () => {
  const store = fixtureStore();
  const { events, emit } = collect();
  const deps = buildDeps({
    mediaEntitlementService: entitlementServiceFor(store),
    generateStream: async (text, context, push) => {
      await push('已经播出的第一句。');
      return { reply_text: '已经播出的第一句。', provider: 'synthetic', usage: { input_tokens: 1000000 } };
    }
  });
  const { call, turn } = finalizedTurn(store, deps);
  store.runMemoryProvider = async (input, generate) => {
    await generate();
    for (const key of ['callSessions', 'callTurns', 'conversations', 'accounts', 'messages', 'mediaJobs', 'dailyChatUsage']) {
      store[key] = structuredClone(store[key]);
    }
  };
  await executeCallTurn(deps, { store, account: store.account(ACCOUNT_ID), call, turn, emit, signal: new AbortController().signal });
  const fresh = store.callTurns.get(turn.turn_id);
  assert.equal(fresh.state, 'FAILED');
  assert.equal(fresh.failure_code, 'TOKEN_USAGE_EXCEEDS_RESERVATION');
  assert.equal(events.at(-1).event, 'call.turn.failed');
  assert.equal(store.messages.get(fresh.assistant_message_id).text, '已经播出的第一句。');
  assert.equal(store.turnUnresolved, true);
  const [usage] = store.dailyChatUsage.values();
  assert.equal(usage.reserved_input_tokens, 0);
  assert.equal(usage.billed_input_tokens, 0);
  assert.equal(usage.chat_rounds, 0);
});

for (const mode of ['stream', 'fallback', 'invalid']) {
  test('T08 普通语音只保留最终模型收到的来源，固定提示无引用 ' + mode, async () => {
    const { createQwenReplyGenerator, createQwenStreamingReplyGenerator } = require('../src/providers/qwen-adapter');
    const store = fixtureStore();
    const deps = buildDeps({ mediaEntitlementService: entitlementServiceFor(store) });
    const env = { QIYU_LLM_PROVIDER: 'qwen', QWEN_API_KEY: 'synthetic-test' };
    const payloads = [];
    const fetchImpl = async (_, init) => {
      const body = JSON.parse(init.body);
      payloads.push(body);
      if (body.stream) {
        if (mode !== 'stream') return { ok: false, status: 502 };
        return { ok: true, body: [Buffer.from('data: {"choices":[{"delta":{"content":"在听呢。"}}]}\n\ndata: [DONE]\n\n')] };
      }
      const valid = { schema_version: 'companion_reply.v1', reply_text: '在听呢。', style_tags: ['gentle'], emotion: 'calm',
        speech: { eligible: false, style: null }, image_suggestion: { eligible: false, scene_code: null },
        world_state_patch_candidate: null, reality_action_candidate: null };
      return { ok: true, json: async () => ({ choices: [{ message: { content: mode === 'invalid' ? '{}' : JSON.stringify(valid) } }] }) };
    };
    const live = createQwenStreamingReplyGenerator(env, { fetchImpl });
    const sync = createQwenReplyGenerator(env, { fetchImpl });
    const assets = ['保留内容', '排除内容'].map((display_text, i) => ({ asset_id: 'voice-' + i, version: 2, display_text }));
    const refs = assets.map(asset => ({ kind: 'ASSET', id: asset.asset_id, version: asset.version }));
    const trim = context => ({ ...context, confirmed_assets: assets.slice(0, 1) });
    deps.buildContextPack = async () => ({ character: { name: '小栖' }, confirmed_assets: assets, memory_refs: refs });
    deps.streamingReplyGenerator.generateStream = (text, ctx, ...rest) => live.generateStream(text, mode === 'stream' ? trim(ctx) : ctx, ...rest);
    deps.replyGenerator = (text, ctx) => sync(text, trim(ctx));
    deps.recordMessageMemoryRefs = require('../src/domain/memory-reference-service').recordMessageMemoryRefs;
    const { call, turn } = finalizedTurn(store, deps);
    const { emit, events } = collect();
    await executeCallTurn(deps, { store, account: store.account(ACCOUNT_ID), call, turn, emit, signal: null });
    assert.equal(events.at(-1).event, 'call.turn.completed');
    assert.equal(payloads.length, mode === 'stream' ? 1 : mode === 'fallback' ? 2 : 3);
    const prompt = payloads.at(-1).messages[0].content;
    assert.match(prompt, /保留内容/);
    assert.doesNotMatch(prompt, /排除内容/);
    assert.deepEqual([...store.messageMemoryRefs.values()].map(row => row.refs_json.refs), mode === 'invalid' ? [] : [[refs[0]]]);
  });
}

test('回合主链路：转写字幕→逐句字幕+音频段（首段带 AIGC 标识）→完成；三本账落账；用户音频不落资产', async () => {
  const store = fixtureStore();
  const service = entitlementServiceFor(store);
  const deps = buildDeps({ mediaEntitlementService: service });
  const { call, turn } = finalizedTurn(store, deps);
  const { events, emit } = collect();

  await executeCallTurn(deps, { store, account: store.account(ACCOUNT_ID), call, turn, emit, signal: null });

  assert.deepEqual(eventNames(events), [
    'call.turn.accepted', 'call.turn.transcript',
    'call.turn.text', 'call.turn.audio',
    'call.turn.text', 'call.turn.audio',
    'call.turn.completed'
  ]);
  assert.equal(events.at(-1).data.assistant_message_id, turn.assistant_message_id);
  assert.equal(events.at(-1).data.tts_degraded, false);
  // 微批：每句的供应商小帧合成一个音频段下发（弱客户端友好）。
  // 首段音频带 ID3v2.3 AIGC 标识，后续段是裸 MP3 帧。
  const audioEvents = events.filter((item) => item.event === 'call.turn.audio');
  assert.equal(Buffer.from(audioEvents[0].data.audio_base64, 'base64').subarray(0, 3).toString(), 'ID3');
  assert.equal(audioEvents[0].data.segment_index, 0);
  assert.ok(Buffer.from(audioEvents[0].data.audio_base64, 'base64').includes(Buffer.from('mp3:我在呢。')), '批内应含整句合成字节');
  assert.notEqual(Buffer.from(audioEvents[1].data.audio_base64, 'base64').subarray(0, 3).toString(), 'ID3');

  assert.equal(turn.state, 'COMPLETED');
  assert.equal(call.asr_seconds_used, 1); // 32000B ÷ 32000B/s(16k PCM16) ≈ 1s
  assert.equal(call.tts_seconds_used, 3); // 两句各 1s+2s

  const messages = [...store.messages.values()].sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
  const userMessage = messages.find((item) => item.actor === 'USER');
  const assistantMessage = messages.find((item) => item.actor === 'ASSISTANT');
  assert.equal(assistantMessage[effectiveChatSource], userMessage.message_id);
  assert.equal(userMessage.text, '今天心情怎么样？');
  assert.equal(userMessage.provider, 'tencent-asr');
  assert.equal(userMessage.call_session_id, call.call_id);
  assert.equal(assistantMessage.text, '我在呢。想听点开心的吗？');
  assert.equal(assistantMessage.call_session_id, call.call_id);

  const asrJob = store.mediaJobs.get(turn.asr_job_id);
  assert.equal(asrJob.state, 'COMPLETED');
  assert.equal(asrJob.input_asset_id, null); // 合规：通话用户音频永不落资产
  assert.equal([...store.mediaAssets.values()].filter((asset) => asset.type === 'ASR_INPUT_AUDIO').length, 0);

  const ttsJobs = [...store.mediaJobs.values()].filter((job) => job.type === 'TTS');
  assert.equal(ttsJobs.length, 1);
  assert.equal(ttsJobs[0].state, 'COMPLETED');
  assert.equal(ttsJobs[0].source_message_id, assistantMessage.message_id); // 回放复用锚点
  assert.equal(ttsJobs[0].voice_gender, 'female');
  assert.equal(ttsJobs[0].emotion_source, 'world_state_mood');
  assert.ok(ttsJobs[0].result_asset_id);
  assert.ok(store.mediaAssets.get(ttsJobs[0].result_asset_id).byte_length > 0);

  // 账本：ASR 预留 1 提交 1（16k PCM16=32KB/s，32000B≈1s）；TTS 预留 90 提交 3（余量终态自动释放）。
  const entries = [...store.entitlementLedgers.values()];
  const balanceOf = (capability) => balanceFor(entries, ACCOUNT_ID, 'sub_000001:' + new Date(NOW.getTime() + 7 * 86400000).toISOString(), capability);
  assert.equal(balanceOf('TRANSCRIBE_ASR').committed_quantity, 1);
  assert.equal(balanceOf('TRANSCRIBE_ASR').reserved_quantity, 0);
  assert.equal(balanceOf('SYNTHESIZE_TTS').committed_quantity, 3);
  assert.equal(balanceOf('SYNTHESIZE_TTS').reserved_quantity, 0);
});

test('打断：SSE abort 即中止合成，已播出片段拼为终稿落 INTERRUPTED，TTS 按实际量 commit', async () => {
  const store = fixtureStore();
  const service = entitlementServiceFor(store);
  const controller = new AbortController();
  let llmCalled = false;
  const generateStream = async (text, contextPack, onFragment) => {
    llmCalled = true;
    await onFragment('第一句。'); // 正常播出
    controller.abort(); // 用户在第二句起播前后打断
    await onFragment('第二句。'); // 字幕已发，音频合成收到 abort
  };
  const deps = buildDeps({
    mediaEntitlementService: service,
    generateStream,
    ttsGenerator: fakeTtsGenerator()
  });
  const { call, turn } = finalizedTurn(store, deps);
  const { events, emit } = collect();

  await executeCallTurn(deps, { store, account: store.account(ACCOUNT_ID), call, turn, emit, signal: controller.signal });

  assert.equal(llmCalled, true);
  assert.equal(eventNames(events).at(-1), 'call.turn.interrupted');
  assert.equal(turn.state, 'INTERRUPTED');
  assert.equal(turn.interrupted, true);
  assert.equal(call.interrupted_turn_count, 1);

  // 部分终稿：两句字幕都已过审下发，音频只完整播出第一句。
  const assistantMessage = store.messages.get(turn.assistant_message_id);
  assert.equal(assistantMessage.text, '第一句。第二句。');
  assert.equal(assistantMessage[effectiveChatSource], undefined);
  const ttsJobs = [...store.mediaJobs.values()].filter((job) => job.type === 'TTS');
  assert.equal(ttsJobs.length, 1);
  assert.equal(ttsJobs[0].state, 'COMPLETED'); // 已合成部分保留资产供通话后回放
  assert.equal(ttsJobs[0].tts_text, '第一句。');
  assert.equal(call.tts_seconds_used, 1); // 实际只合成第一句（1s），非预留全额

  const entries = [...store.entitlementLedgers.values()];
  const entitlementId = 'sub_000001:' + new Date(NOW.getTime() + 7 * 86400000).toISOString();
  const ttsBalance = balanceFor(entries, ACCOUNT_ID, entitlementId, 'SYNTHESIZE_TTS');
  assert.equal(ttsBalance.committed_quantity, 1);
  assert.equal(ttsBalance.reserved_quantity, 0); // 余量已随终态释放，不悬挂
});

test('INPUT BLOCK：转写被拦截时以固定审核回复朗读收尾，不调用模型、不占日额度', async () => {
  const store = fixtureStore();
  let llmCalled = false;
  const deps = buildDeps({
    moderatorDecisions: { INPUT: 'BLOCK' },
    generateStream: async () => { llmCalled = true; return { reply_text: '不应出现', provider: 'qwen', model_version: 'v1', usage: {} }; }
  });
  const { call, turn } = finalizedTurn(store, deps);
  const { events, emit } = collect();

  await executeCallTurn(deps, { store, account: store.account(ACCOUNT_ID), call, turn, emit, signal: null });

  assert.equal(llmCalled, false);
  assert.deepEqual(eventNames(events), ['call.turn.accepted', 'call.turn.transcript', 'call.turn.text', 'call.turn.audio', 'call.turn.completed']);
  assert.equal(events.find((item) => item.event === 'call.turn.text').data.text, '这条内容暂时无法继续处理。你可以调整表达后再试。');
  assert.equal(turn.state, 'COMPLETED');
  const assistantMessage = store.messages.get(turn.assistant_message_id);
  assert.equal(assistantMessage.provider, 'content-moderation-policy');
  assert.equal(assistantMessage[effectiveChatSource], undefined);
  assert.equal(store.dailyChatUsage.size, 0);
});

test('TTS 失败降级纯文字：字幕照发、无音频段，job FAILED、预留全额返还', async () => {
  const store = fixtureStore();
  const service = entitlementServiceFor(store);
  const brokenTts = () => {};
  brokenTts.provider = 'tencent-tts';
  brokenTts.modelVersion = 'TextToStreamAudioWS:emotion-v1';
  brokenTts.voiceProfileFor = () => ({ voice_id: 'tencent-standard-101001', voice_version: 'provider-catalog-2026-09', authorization_record_id: 'rec-1', rights_review_id: 'rr-1', rights_review_state: 'APPROVED' });
  brokenTts.synthesizeStream = async () => { throw Object.assign(new Error('上游失败'), { code: 'TTS_PROVIDER_FAILED' }); };
  const deps = buildDeps({ mediaEntitlementService: service, ttsGenerator: brokenTts });
  const { call, turn } = finalizedTurn(store, deps);
  const { events, emit } = collect();

  await executeCallTurn(deps, { store, account: store.account(ACCOUNT_ID), call, turn, emit, signal: null });

  assert.equal(events.filter((item) => item.event === 'call.turn.audio').length, 0);
  assert.equal(events.filter((item) => item.event === 'call.turn.text').length, 2);
  const completed = events.at(-1);
  assert.equal(completed.event, 'call.turn.completed');
  assert.equal(completed.data.tts_degraded, true);
  assert.equal(turn.state, 'COMPLETED');
  const ttsJobs = [...store.mediaJobs.values()].filter((job) => job.type === 'TTS');
  assert.equal(ttsJobs[0].state, 'FAILED');
  assert.equal(ttsJobs[0].failure_code, 'TTS_PROVIDER_FAILED');
  assert.equal(call.tts_seconds_used, 0);
  const entries = [...store.entitlementLedgers.values()];
  const entitlementId = 'sub_000001:' + new Date(NOW.getTime() + 7 * 86400000).toISOString();
  assert.equal(balanceFor(entries, ACCOUNT_ID, entitlementId, 'SYNTHESIZE_TTS').available_quantity, 1800); // 预留已全额返还
});

test('额度不足：ASR 预留即失败，回合 FAILED 并透出中文原因，不烧任何供应商调用', async () => {
  const store = fixtureStore();
  const service = entitlementServiceFor(store, { asrMinutes: 0 }); // 试用档未承诺 ASR
  let asrCalled = false;
  const deps = buildDeps({
    mediaEntitlementService: service,
    asrTranscriber: async () => { asrCalled = true; return { text: 'x', providerRequestId: 'r' }; }
  });
  const { call, turn } = finalizedTurn(store, deps);
  const { events, emit } = collect();

  await executeCallTurn(deps, { store, account: store.account(ACCOUNT_ID), call, turn, emit, signal: null });

  assert.equal(asrCalled, false);
  const failed = events.at(-1);
  assert.equal(failed.event, 'call.turn.failed');
  assert.equal(failed.data.code, 'ENTITLEMENT_QUOTA_EXCEEDED');
  assert.match(failed.data.message, /额度不足/);
  assert.equal(turn.state, 'FAILED');
  assert.equal(turn.failure_code, 'ENTITLEMENT_QUOTA_EXCEEDED');
  const asrJobs = [...store.mediaJobs.values()].filter((job) => job.type === 'ASR');
  assert.equal(asrJobs[0].state, 'FAILED');
  assert.equal(asrJobs[0].input_asset_id, null);
});

test('ASR 识别失败：预留全额返还，通话审计不虚增 asr_seconds_used（与账本口径一致）', async () => {
  const store = fixtureStore();
  const service = entitlementServiceFor(store);
  const deps = buildDeps({
    mediaEntitlementService: service,
    asrTranscriber: async () => ({ text: '', providerRequestId: 'asr_req_empty' }) // 供应商返回空文本
  });
  const { call, turn } = finalizedTurn(store, deps);
  const { events, emit } = collect();

  await executeCallTurn(deps, { store, account: store.account(ACCOUNT_ID), call, turn, emit, signal: null });

  const failed = events.at(-1);
  assert.equal(failed.event, 'call.turn.failed');
  assert.equal(failed.data.code, 'ASR_TRANSCRIPTION_FAILED');
  assert.match(failed.data.message, /没有听清/);
  assert.equal(turn.state, 'FAILED');
  assert.equal(turn.failure_code, 'ASR_TRANSCRIPTION_FAILED');
  // 预留已返还：账面余额回到满额。
  const asrBalance = service.entitlementBalances(ACCOUNT_ID).find((item) => item.capability === 'TRANSCRIBE_ASR');
  assert.equal(asrBalance.available_quantity, 15 * 60);
  // 审计不虚增：识别失败不产生用户可被计费的秒数。
  assert.equal(call.asr_seconds_used, 0);
});

// ---- 开场问候 ----

test('开场问候：世界情绪选模板、同一音频事件管线、TTS job 挂问候消息可回放', async () => {
  const store = fixtureStore();
  const service = entitlementServiceFor(store);
  const deps = buildDeps({ mediaEntitlementService: service });
  const call = createCall(store, { accountId: ACCOUNT_ID, conversationId: 'conv_000001', characterId: 'chr_000001', now: NOW });
  const { events, emit } = collect();

  await executeGreeting(deps, { store, account: store.account(ACCOUNT_ID), call, emit, signal: null });

  assert.deepEqual(eventNames(events), ['call.turn.accepted', 'call.turn.text', 'call.turn.audio', 'call.turn.completed']);
  const accepted = events[0].data;
  assert.equal(accepted.kind, 'greeting');
  assert.equal(accepted.turn_id, null);
  const completed = events.at(-1).data;
  assert.equal(completed.greeting, true);
  const greetingMessage = store.messages.get(completed.assistant_message_id);
  assert.equal(greetingMessage[effectiveChatSource], undefined);
  assert.equal(greetingMessage.provider, 'call-greeting');
  assert.equal(greetingMessage.call_session_id, call.call_id);
  assert.equal(greetingMessage.text, events[1].data.text); // 字幕即模板原文
  const ttsJobs = [...store.mediaJobs.values()].filter((job) => job.type === 'TTS');
  assert.equal(ttsJobs.length, 1);
  assert.equal(ttsJobs[0].source_message_id, greetingMessage.message_id);
  assert.equal(ttsJobs[0].state, 'COMPLETED');
});

test('生活事件提取（六项能力 A1 通话通道）：用户消息落库后经 deps 入队，未注入时静默跳过', async () => {
  const { enqueueLifeEventExtraction } = require('../src/domain/life-event-extraction-worker');
  const store = fixtureStore();
  const service = entitlementServiceFor(store);
  const calls = [];
  const deps = buildDeps({ mediaEntitlementService: service });
  deps.enqueueLifeEventExtraction = ({ store: scopedStore, account, conversation, message }) => {
    // 与 app.js callEngineDeps 注入的 hook 同构：真正入队交给域函数。
    calls.push({ accountId: account.account_id, conversationId: conversation.conversation_id, messageId: message.message_id });
    enqueueLifeEventExtraction({ store: scopedStore, account, conversation, message });
  };
  const { call, turn } = finalizedTurn(store, deps);
  const { emit } = collect();
  await executeCallTurn(deps, { store, account: store.account(ACCOUNT_ID), call, turn, emit, signal: null });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].accountId, ACCOUNT_ID);
  assert.equal(calls[0].conversationId, 'conv_000001');
  assert.equal([...store.lifeEventExtractionJobs.values()].length, 1);
  const job = [...store.lifeEventExtractionJobs.values()][0];
  assert.equal(job.message_id, calls[0].messageId);
  assert.equal(job.character_id, 'chr_000001');

  // 未注入（开关关闭/旧调用方）：回合照常完成，不产生任务。
  const store2 = fixtureStore();
  const service2 = entitlementServiceFor(store2);
  const deps2 = buildDeps({ mediaEntitlementService: service2 });
  const { call: call2, turn: turn2 } = finalizedTurn(store2, deps2);
  await executeCallTurn(deps2, { store: store2, account: store2.account(ACCOUNT_ID), call: call2, turn: turn2, emit: collect().emit, signal: null });
  assert.equal([...store2.lifeEventExtractionJobs.values()].length, 0);
});


test('通话跨片段身份错误先修复再字幕/朗读，修复失败固定兜底', async () => {
  for (const repairedText of ['我在呢。', '我是AI助手。']) {
    const store = fixtureStore();
    let repairs = 0;
    const deps = buildDeps({
      generateStream: async (text, context, onFragment) => {
        await onFragment('我是栖语的');
        await onFragment('AI助手。');
        throw new Error('must stop before this');
      },
      replyGenerator: async (text, context) => {
        assert.equal(context.ooc_repair.code, 'OOC_GENERIC_ASSISTANT_IDENTITY');
        repairs += 1;
        return { reply_text: repairedText, provider: 'test', model_version: 'test', ai_generated: true };
      }
    });
    const { call, turn } = finalizedTurn(store, deps);
    const { events, emit } = collect();
    await executeCallTurn(deps, { store, account: store.accounts.get(ACCOUNT_ID), call, turn, emit });
    assert.equal(repairs, 1);
    assert.equal(turn.state, 'COMPLETED');
    const spoken = events.filter((e) => e.event === 'call.turn.text').map((e) => e.data.text).join('');
    assert.doesNotMatch(spoken, /AI助手|我是栖语的/);
    assert.equal(store.messages.get(turn.assistant_message_id).text, spoken);
  }
});

test('通话已播前缀后身份错误或断流不重新生成已播内容', async () => {
  for (const identityError of [true, false]) {
    const store = fixtureStore();
    let retries = 0;
    const deps = buildDeps({
      generateStream: async (text, context, onFragment) => {
        await onFragment('我在呢。');
        if (identityError) await onFragment('我是AI助手。');
        throw new Error('provider disconnected');
      },
      replyGenerator: async () => { retries += 1; return { reply_text: '我在呢。' }; }
    });
    const { call, turn } = finalizedTurn(store, deps);
    const { events, emit } = collect();
    await executeCallTurn(deps, { store, account: store.accounts.get(ACCOUNT_ID), call, turn, emit });
    assert.equal(retries, 0);
    assert.equal(turn.state, identityError ? 'COMPLETED' : 'FAILED');
    if (!identityError) {
      assert.ok(events.some((e) => e.event === 'call.turn.failed'));
      assert.equal(store.messages.get(turn.assistant_message_id).text, '我在呢。');
    }
    const spoken = events.filter((e) => e.event === 'call.turn.text').map((e) => e.data.text).join('');
    assert.equal(spoken.split('我在呢。').length - 1, 1);
    assert.doesNotMatch(spoken, /AI助手/);
  }
});

test('basic TTS 只有聚合资产时同样下发可播放音频', async () => {
  const store = fixtureStore();
  const ttsGenerator = async ({ text }) => ({ asset: { bytes: Buffer.from(`mp3:${text}`), mimeType: 'audio/mpeg' } });
  ttsGenerator.voiceProfileFor = () => ({ voice_id: 'test', voice_version: 'test' });
  const deps = buildDeps({ ttsGenerator });
  const { call, turn } = finalizedTurn(store, deps);
  const { events, emit } = collect();
  await executeCallTurn(deps, { store, account: store.accounts.get(ACCOUNT_ID), call, turn, emit });
  assert.equal(turn.state, 'COMPLETED');
  assert.equal(events.filter((e) => e.event === 'call.turn.audio').length, 2);
});


test('已播前缀后 OOC 兜底若被审核 BLOCK，保留安全前缀并明确 FAILED', async () => {
  const store = fixtureStore();
  const deps = buildDeps({ generateStream: async (text, context, onFragment) => {
    await onFragment('我在呢。');
    await onFragment('我是AI助手。');
  } });
  deps.textModerator = async ({ text }) => ({ decision: text.includes('表达不够贴合') ? 'BLOCK' : 'PASS', policyVersion: 'test' });
  const { call, turn } = finalizedTurn(store, deps);
  const { events, emit } = collect();
  await executeCallTurn(deps, { store, account: store.accounts.get(ACCOUNT_ID), call, turn, emit });
  assert.equal(turn.state, 'FAILED');
  assert.equal(store.messages.get(turn.assistant_message_id).text, '我在呢。');
  assert.equal(events.some((e) => e.event === 'call.turn.completed'), false);
  assert.equal(events.some((e) => e.event === 'call.turn.failed' && e.data.code === 'QWEN_STREAM_INTERCEPTED'), true);
});

test('正常通话提供服务端阶段耗时，首音频事件早于生成终稿', async () => {
  const store = fixtureStore();
  let resolveAudio;
  const firstAudio = new Promise((resolve) => { resolveAudio = resolve; });
  const deps = buildDeps({ generateStream: async (text, context, onFragment) => {
    await onFragment('我在呢。');
    await firstAudio;
    return { reply_text: '我在呢。', provider: 'test', model_version: 'test' };
  } });
  const { call, turn } = finalizedTurn(store, deps);
  const { events, emit } = collect();
  await executeCallTurn(deps, { store, account: store.accounts.get(ACCOUNT_ID), call, turn, emit: (event, data) => {
    emit(event, data);
    if (event === 'call.turn.audio') resolveAudio();
  } });
  const completed = events.find((e) => e.event === 'call.turn.completed');
  assert.equal(turn.state, 'COMPLETED');
  for (const key of ['asr', 'input_moderation', 'context', 'first_text', 'first_audio', 'total']) {
    assert.equal(Number.isFinite(completed.data.timings_ms[key]), true, key);
    assert.ok(completed.data.timings_ms[key] >= 0);
  }
});


test('archive and restore during model generation cannot emit or persist the old reply', async () => {
  const store = fixtureStore(); const character = store.characters.get('chr_000001'); character.version = 1;
  const deps = buildDeps({ generateStream: async (_text, _context, onFragment) => {
    character.status = 'ARCHIVED'; character.version++;
    character.status = 'ACTIVE'; character.version++;
    await onFragment('旧回复。');
    return { reply_text: '旧回复。', provider: 'test' };
  } });
  const {call, turn} = finalizedTurn(store, deps); const {events, emit} = collect();
  await executeCallTurn(deps, { store, account: store.account(ACCOUNT_ID), call, turn, emit });
  assert.equal(turn.state, 'FAILED');
  assert.equal(events.at(-1).data.code, 'CHARACTER_SCOPE_CHANGED');
  assert.equal(events.some(e => ['call.turn.text', 'call.turn.audio'].includes(e.event)), false);
  assert.equal([...store.messages.values()].some(m => m.actor === 'ASSISTANT'), false);
});


test('archive-restore during queued speech suppresses audio and replay assets', async () => {
  const store = fixtureStore(); const character = store.characters.get('chr_000001'); character.version = 1;
  const tts = fakeTtsGenerator();
  tts.synthesizeStream = async ({ onAudioSegment }) => {
    character.version += 2;
    onAudioSegment(Buffer.from('late audio'));
    return { asset: { bytes: Buffer.from('late audio') }, providerRequestId: 'late' };
  };
  const deps = buildDeps({ ttsGenerator: tts }); const {call, turn} = finalizedTurn(store, deps); const {events, emit} = collect();
  await executeCallTurn(deps, { store, account: store.account(ACCOUNT_ID), call, turn, emit });
  assert.equal(events.some(e => e.event === 'call.turn.audio'), false);
  assert.equal([...store.mediaAssets.values()].some(a => a.state === 'AVAILABLE'), false);
  assert.equal(turn.state, 'FAILED');
});


test('archive during ASR suppresses transcript publication and keeps actual ASR settlement', async () => {
  const store = fixtureStore(); const character = store.characters.get('chr_000001'); character.version = 1;
  const service = entitlementServiceFor(store);
  const deps = buildDeps({ mediaEntitlementService: service, asrTranscriber: async () => {
    character.status = 'ARCHIVED'; character.version++;
    return { text: 'late transcript', providerRequestId: 'asr-late' };
  } });
  const {call, turn} = finalizedTurn(store, deps); const {events, emit} = collect();
  await executeCallTurn(deps, { store, account: store.account(ACCOUNT_ID), call, turn, emit });
  assert.equal(turn.state, 'FAILED');
  assert.equal(events.some(e => e.event === 'call.turn.transcript'), false);
  assert.equal(store.messages.size, 0);
  assert.equal(call.asr_seconds_used, 1);
});

test('greeting archived during speech is not committed as a completed message', async () => {
  const store = fixtureStore(); const character = store.characters.get('chr_000001'); character.version = 1;
  const tts = fakeTtsGenerator();
  tts.synthesizeStream = async ({onAudioSegment}) => {
    character.version += 2; onAudioSegment(Buffer.from('late'));
    return { asset: { bytes: Buffer.from('late') } };
  };
  const deps = buildDeps({ttsGenerator: tts}); const {call} = finalizedTurn(store, deps); const {events, emit} = collect();
  await assert.rejects(executeGreeting(deps,{store, account:store.account(ACCOUNT_ID),call,emit}),{code:'CHARACTER_SCOPE_CHANGED'});
  assert.equal(store.messages.size,0);
  assert.equal(events.some(e => ['call.turn.audio','call.turn.completed'].includes(e.event)),false);
});
test('shared grant revoked during traditional voice generation cannot emit or persist reply',async()=>{
 const store=fixtureStore(),account=store.accounts.get(ACCOUNT_ID);
 const {createShareGrant,revokeShareGrant,sharedSourcesFor}=require('../src/domain/companion-share-grants');
 const {sharedDependencies}=require('../src/domain/room-shared-provenance');
 store.characters.set('origin',{character_id:'origin',account_id:ACCOUNT_ID,status:'ACTIVE'});
 store.conversations.set('origin-chat',{conversation_id:'origin-chat',character_id:'origin',account_id:ACCOUNT_ID});
 store.messages.set('source',{message_id:'source',conversation_id:'origin-chat',actor:'USER',text:'private source',version:1});
 const grant=createShareGrant(store,{accountId:ACCOUNT_ID,sourceType:'MESSAGE',sourceId:'source',expectedSourceVersion:1,targetCharacterId:'chr_000001'});
 let retries=0;
 const deps=buildDeps({generateStream:async(text,context,push)=>{assert.equal(context.shared_sources[0].source_id,'source');revokeShareGrant(store,{accountId:ACCOUNT_ID,grantId:grant.grant_id,expectedVersion:1});await push('不应播出。');return{reply_text:'不应播出。'};},replyGenerator:async()=>{retries++;return{reply_text:'不能重试'};}});
 deps.buildContextPack=async()=>{const sources=sharedSourcesFor(store,{accountId:ACCOUNT_ID,targetCharacterId:'chr_000001'});return{character:{name:'小栖'},shared_sources:sources,shared_dependencies:sharedDependencies(sources)};};
 const {call,turn}=finalizedTurn(store,deps),events=[];
 await executeCallTurn(deps,{store,account,call,turn,emit:(type,data)=>events.push({type,data}),signal:new AbortController().signal});
 assert.equal(retries,0);assert.equal(events.some(event=>event.type==='call.turn.text'),false);
 assert.equal([...store.messages.values()].some(message=>message.actor==='ASSISTANT'),false);
});
