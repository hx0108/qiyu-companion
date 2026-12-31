'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { effectiveChatSource } = require('../src/domain/effective-chat-turn');
const { createApp } = require('../src/app');
const { DevelopmentStore } = require('../src/domain/store');

async function fixture(t, overrides = {}) {
  const store = new DevelopmentStore(); let providerOptions; let sent = 0; let closed = 0;
  const provider = { model: 'mock-native', async createSession(options) {
    providerOptions = options;
    return { close() { closed++; }, async sendAudio() { sent += 1; } };
  } };
  const server = createApp({ store, trialAuthEnabled: true, trialAuth: { resolveAccessToken: async (token) => token === 'alice' ? 'acct_dev_alice' : token === 'bob' ? 'acct_dev_bob' : null }, voiceCallEnabled: true, asrTranscriber: async () => ({ text: '你好' }), realtimeCallEnabled: true, realtimeProvider: provider, textModerator: async () => ({ decision: 'PASS' }), ...overrides });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  let key = 0;
  const request = async (path, method = 'GET', body, token = 'alice') => {
    const response = await fetch(base + '/api/v1' + path, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'idempotency-key': `test-${++key}` }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  const notice = (await request('/required-notices')).body.notices[0];
  await request(`/required-notices/${notice.notice_id}/displayed`, 'POST', { notice_version: notice.notice_version });
  await request('/age/declarations', 'POST', { date_of_birth: '1990-01-01', confirmed_18_plus: true });
  const character = (await request('/characters', 'POST', { name: '林语' })).body.character;
  const conversation = (await request('/conversations', 'POST', { character_id: character.character_id })).body.conversation;
  return { store, request, base, conversation, character, get options() { return providerOptions; }, get sent() { return sent; }, get closed() { return closed; } };
}

async function nextEvent(reader, state, expected) {
  for (;;) {
    while (state.buffer.includes('\n\n')) {
      const index = state.buffer.indexOf('\n\n'); const block = state.buffer.slice(0, index); state.buffer = state.buffer.slice(index + 2);
      if (block.includes(`event: ${expected}\n`)) return JSON.parse(block.split('\n').find((line) => line.startsWith('data: ')).slice(6));
    }
    const { value, done } = await reader.read();
    if (done) throw new Error(`stream ended before ${expected}`);
    state.buffer += new TextDecoder().decode(value);
  }
}

async function connectNative(f) {
  const created = await f.request(`/conversations/${f.conversation.conversation_id}/realtime-calls`, 'POST', {});
  assert.equal(created.status, 201);
  const stream = await fetch(f.base + created.body.stream_url, { headers: { authorization: 'Bearer alice' } });
  const reader = stream.body.getReader(), state = { buffer: '' };
  await nextEvent(reader, state, 'realtime.ready');
  const path = `/realtime-calls/${created.body.session_id}`;
  return {
    next: name => nextEvent(reader, state, name),
    upload: sequence => f.request(path + '/audio', 'POST', { sequence, audio_base64: Buffer.alloc(3200).toString('base64') }),
    end: () => f.request(path + '/end', 'POST', {}),
    async rest() {
      let body = state.buffer;
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) return body;
        body += new TextDecoder().decode(chunk.value);
      }
    }
  };
}

function nativeRound(options) {
  const ids = { questionId: 'q', replyId: 'r', segmentId: 's' };
  for (const event of [
    { type: 'speech-start' }, { type: 'transcript', role: 'user', text: '团团去体检啦。', final: true },
    { type: 'sentence-start', text: '它今天还好吗？' },
    { type: 'audio', bytes: Buffer.alloc(480), sampleRate: 24000, format: 'pcm_s16le' },
    { type: 'sentence-end' }, { type: 'response-complete' }
  ]) options.onEvent({ ...ids, ...event });
}

test('T76 隔离 V4.1 原生通话在暂停后拒绝下一帧，重新连接不预取接续和旧上下文', async t=>{
  const settings={QIYU_MEMORY_V41_MODE:'isolated',QIYU_MEMORY_V41_ACCOUNTS:'acct_dev_alice'};
  for (const [key,value] of Object.entries(settings)) {
    const previous=process.env[key];
    process.env[key]=value;
    t.after(()=>{if(previous===undefined)delete process.env[key]; else process.env[key]=previous;});
  }
  const f=await fixture(t);
  const path='/privacy/automatic-memory';
  const p=(await f.request(path)).body;
  const grant=await f.request(path,'POST',{enabled:true,scope_token:p.scope_token,scope_version:p.scope_version,
    categories:['Q7'],expected_version:p.version});
  assert.equal(grant.status,200);
  const before=await connectNative(f);
  assert.equal((await f.request(path,'POST',{enabled:true,read_paused:true,expected_version:grant.body.version})).status,200);
  const denied=await before.upload(0);
  assert.equal(denied.status,409);
  assert.equal(f.sent,0);
  assert.equal((await before.next('realtime.closed')).reason,'REALTIME_CONTEXT_CHANGED');
  const resumed=await connectNative(f);
  assert.deepEqual(f.options.context,[]);
  assert.equal((await resumed.upload(0)).status,200);
  await resumed.end(); await resumed.next('realtime.closed');
});

test('native guard rechecks the first PCM frame after a completed in-call source is revoked and reconnects cleanly', async t => {
  const f = await fixture(t);
  const session = await connectNative(f);
  nativeRound(f.options);
  await session.next('realtime.response-completed');
  const [user, assistant] = [...f.store.messages.values()];
  assert.equal(assistant.memory_turn.source_id, user.message_id);
  user.memory_revoked_at = new Date().toISOString();
  const rejected = await session.upload(0);
  assert.equal(rejected.status, 409);
  assert.equal(f.sent, 0);
  assert.equal((await session.next('realtime.closed')).reason, 'REALTIME_CONTEXT_CHANGED');
  const fresh = await connectNative(f);
  assert.deepEqual(f.options.context, []);
  assert.equal((await fresh.upload(0)).status, 200);
  await fresh.end(); await fresh.next('realtime.closed');
});

test('native guard verifies the filtered history by id and ignores an unselected same-text asset', async t => {
  const f = await fixture(t);
  const asset = { asset_id: 'included', account_id: 'acct_dev_alice', character_id: f.character.character_id,
    type: 'boundary', state: 'ACTIVE', version: 1, display_text: '工作计划由我决定。' };
  const archived = { ...asset, asset_id: 'archived', state: 'SUPERSEDED' };
  f.store.assets.set(asset.asset_id, asset);
  f.store.assets.set(archived.asset_id, archived);
  for (const [i, text] of ['被拒绝', '前文', '前文回复'].entries()) {
    f.store.messages.set('m' + i, { message_id: 'm' + i, conversation_id: f.conversation.conversation_id,
      actor: i === 2 ? 'ASSISTANT' : 'USER', text, memory_refused: i === 0, created_at: new Date(Date.now() - 3000 + i).toISOString() });
  }
  const session = await connectNative(f);
  assert.ok(f.options.instructions.includes(asset.display_text));
  assert.deepEqual(f.options.context.map(row => row.text), ['前文', '前文回复']);
  archived.version++;
  f.store.messages.get('m0').text = '无关的已拒绝内容';
  assert.equal((await session.upload(0)).status, 200);
  f.store.messages.get('m2').text = '已失效';
  assert.equal((await session.upload(1)).status, 409);
  assert.equal(f.sent, 1);
  assert.equal((await session.next('realtime.closed')).reason, 'REALTIME_CONTEXT_CHANGED');
});

test('native guard discards queued output when a preloaded source changes during sentence moderation', async t => {
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const f = await fixture(t, { textModerator: async ({ direction }) => {
    if (direction === 'OUTPUT') { started.resolve(); await release.promise; }
    return { decision: 'PASS' };
  } });
  const asset = { asset_id: 'during-audit', account_id: 'acct_dev_alice', character_id: f.character.character_id,
    type: 'boundary', state: 'ACTIVE', version: 1, display_text: '不要替我决定工作。' };
  f.store.assets.set(asset.asset_id, asset);
  const session = await connectNative(f);
  nativeRound(f.options);
  await started.promise;
  asset.version++;
  release.resolve();
  const rest = await session.rest();
  assert.doesNotMatch(rest, /event: realtime\.(text|audio|response-completed)/);
  assert.match(rest, /REALTIME_CONTEXT_CHANGED/);
  assert.equal(f.store.messages.size, 0);
  const [usage] = f.store.dailyChatUsage.values();
  assert.equal(usage.reserved_input_tokens, 0);
  assert.equal(usage.chat_rounds, 0);
});

test('native guard verifies a summary using its originally eligible ids and stops immediately when reading is disabled', async t => {
  const f = await fixture(t);
  const history = ['问题', '已拒绝', '答复'].map((text, index) => ({ text, actor: index === 2 ? 'ASSISTANT' : 'USER',
    message_id: 'history-' + index, conversation_id: f.conversation.conversation_id, memory_refused: index === 1,
    created_at: new Date(Date.now() - 5000 + index).toISOString() }));
  for (const row of history) f.store.messages.set(row.message_id, row);
  const summary = require('../src/domain/conversation-summary').createSummary({
    summaryId: 'filtered', accountId: 'acct_dev_alice', conversationId: f.conversation.conversation_id,
    messages: [history[0], history[2]], revocationEpoch: f.store.account('acct_dev_alice').revocation_epoch,
    text: '允许的摘要', modelRouteId: 'mock', promptVersion: 'v2', retentionExpiresAt: '2099-01-01T00:00:00Z'
  });
  f.store.conversationSummaries.set(summary.summary_id, summary);
  const session = await connectNative(f);
  assert.ok(f.options.instructions.includes(summary.text));
  history[1].text = '未注入';
  assert.equal((await session.upload(0)).status, 200);
  const old = process.env.QIYU_MEMORY_SUMMARY_READ;
  t.after(() => { if (old === undefined) delete process.env.QIYU_MEMORY_SUMMARY_READ; else process.env.QIYU_MEMORY_SUMMARY_READ = old; });
  process.env.QIYU_MEMORY_SUMMARY_READ = 'off';
  assert.equal((await session.upload(1)).status, 409);
  assert.equal((await session.next('realtime.closed')).reason, 'REALTIME_CONTEXT_CHANGED');
  assert.equal(f.sent, 1);
});

test('native guard rechecks the version for every frame and fails closed on an inconclusive narrow read', async t => {
  const f = await fixture(t);
  f.store.account('acct_dev_alice').realtime_context_version = '23';
  const checked = [];
  f.store.checkRealtimeAccess = async snapshot => {
    checked.push(snapshot.realtimeContextVersion);
    return checked.length < 4 ? true : undefined;
  };
  const session = await connectNative(f);
  assert.equal((await session.upload(0)).status, 200);
  assert.equal((await session.upload(1)).status, 409);
  assert.deepEqual(checked, ['23', '23', '23', '23']);
  assert.equal(f.sent, 1);
  assert.equal((await session.next('realtime.closed')).reason, 'REALTIME_CONTEXT_CHANGED');
});

test('an audited retrospective refusal blocks a queued native reply before it can repeat preloaded history', async t => {
  const f = await fixture(t);
  for (const [index, text] of ['团团去体检啦。', '我记住了。'].entries()) {
    f.store.messages.set('source-' + index, {
      actor: index === 0 ? 'USER' : 'ASSISTANT', message_id: 'source-' + index,
      conversation_id: f.conversation.conversation_id, text, created_at: new Date(Date.now() - 1000 + index).toISOString(),
      memory_turn: { source_id: 'source-0', completed: true }
    });
  }
  const session = await connectNative(f);
  assert.equal(f.options.context.length, 2);
  const ids = { questionId: 'refusal', replyId: 'old', segmentId: 'piece' };
  for (const event of [{ type: 'speech-start' },
    { type: 'transcript', role: 'user', text: '刚才那句别记', final: true },
    { type: 'sentence-start', text: '团团去体检啦。' },
    { type: 'audio', bytes: Buffer.alloc(8), format: 'pcm_s16le', sampleRate: 24000 },
    { type: 'sentence-end' }, { type: 'response-complete' }]) f.options.onEvent({ ...ids, ...event });
  const rest = await session.rest();
  assert.doesNotMatch(rest, /event: realtime\.(text|audio|response-completed)/);
  assert.match(rest, /REALTIME_CONTEXT_CHANGED/);
  assert.equal(f.store.messages.size, 2);
  assert.ok([...f.store.messages.values()].every(row => row.memory_refused));
  assert.equal(f.store.candidates.size, 0);
});

test('native voice records opted-in communication preference after a completed turn', async (t) => {
  const f = await fixture(t);
  await f.request('/privacy/automatic-memory', 'POST', { enabled: true });
  const created = await f.request(`/conversations/${f.conversation.conversation_id}/realtime-calls`, 'POST', {});
  const stream = await fetch(f.base + created.body.stream_url, { headers: { authorization: 'Bearer alice' } });
  const reader = stream.body.getReader(); const state = { buffer: '' }; await nextEvent(reader, state, 'realtime.ready');
  // Exercise the browser media transport before the simulated provider transcript.
  const { WebSocket } = require('ws');
  const mediaUrl = new URL(created.body.audio_socket_url, f.base); mediaUrl.protocol = 'ws:';
  const socket = new WebSocket(mediaUrl, [created.body.audio_socket_protocol, `ticket.${created.body.audio_socket_ticket}`], { origin: f.base, perMessageDeflate: false });
  t.after(() => socket.terminate());
  const ack = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('media acknowledgement timed out')), 2000);
    socket.once('error', (error) => { clearTimeout(timeout); reject(error); });
    socket.once('message', (bytes) => { clearTimeout(timeout); try { resolve(JSON.parse(bytes.toString())); } catch (error) { reject(error); } });
    socket.once('open', () => { const frame = Buffer.alloc(644); frame.writeUInt32BE(0); socket.send(frame); });
  });
  assert.equal(ack.type, 'audio.ack'); assert.equal(ack.next_sequence, 1); assert.equal(f.sent, 1);
  const questionId = 'auto-q', replyId = 'auto-r', segmentId = 'auto-s';
  for (const event of [
    { type: 'speech-start', questionId },
    { type: 'transcript', role: 'user', text: '我希望你回答直接一点', final: true, questionId },
    { type: 'sentence-start', text: '我明白了。', questionId, replyId, segmentId },
    { type: 'audio', bytes: Buffer.alloc(480), sampleRate: 24000, format: 'pcm_s16le', questionId, replyId, segmentId },
    { type: 'sentence-end', questionId, replyId, segmentId },
    { type: 'response-complete', questionId, replyId }
  ]) f.options.onEvent(event);
  await nextEvent(reader, state, 'realtime.response-completed');
  const assets = (await f.request('/relationship-assets')).body.assets;
  assert.equal(assets.length, 1); assert.equal(assets[0].origin, 'AUTOMATIC');
  async function runTurn(text, suffix) {
    const questionId = `auto-q-${suffix}`, replyId = `auto-r-${suffix}`, segmentId = `auto-s-${suffix}`;
    for (const event of [
      { type: 'speech-start', questionId },
      { type: 'transcript', role: 'user', text, final: true, questionId },
      { type: 'sentence-start', text: '我明白了。', questionId, replyId, segmentId },
      { type: 'audio', bytes: Buffer.alloc(480), sampleRate: 24000, format: 'pcm_s16le', questionId, replyId, segmentId },
      { type: 'sentence-end', questionId, replyId, segmentId },
      { type: 'response-complete', questionId, replyId }
    ]) f.options.onEvent(event);
    await nextEvent(reader, state, 'realtime.response-completed');
  }
  await runTurn('我希望你回答简洁一点', 'conflict');
  assert.ok((await f.request('/memory-candidates')).body.candidates.some((item) => item.display_text === '我希望你回答简洁一点' && item.conflicts_with.length === 1));
  const previousMode = process.env.QIYU_AUTOMATIC_MEMORY_V2;
  process.env.QIYU_AUTOMATIC_MEMORY_V2 = 'active';
  t.after(() => {
    if (previousMode === undefined) delete process.env.QIYU_AUTOMATIC_MEMORY_V2;
    else process.env.QIYU_AUTOMATIC_MEMORY_V2 = previousMode;
  });
  f.store.automaticMemoryJobs = [];
  await runTurn('我周末常去攀岩', 'v2');
  assert.equal(f.store.automaticMemoryJobs.length, 1);
  assert.equal(f.store.messages.get(f.store.automaticMemoryJobs[0].messageId).text, '我周末常去攀岩');
  await f.request('/privacy/automatic-memory', 'POST', { enabled: false });
  await runTurn('我平时喜欢游泳', 'disabled');
  assert.equal(f.store.automaticMemoryJobs.length, 1);
  assert.equal((await f.request('/relationship-assets')).body.assets.length, 1);
  await f.request(`/realtime-calls/${created.body.session_id}/end`, 'POST', {});
  await nextEvent(reader, state, 'realtime.closed');
});

test('a completed native call message can be replayed through the ordinary TTS stream', async (t) => {
  let ttsCalls = 0;
  const f = await fixture(t, {
    ttsGenerator: async ({ onAudioSegment }) => {
      ttsCalls += 1; const bytes = Buffer.from('synthetic-local-mp3'); onAudioSegment?.(bytes);
      return { asset: { bytes, mimeType: 'audio/mpeg' }, providerRequestId: 'local-replay' };
    },
    mediaStore: { async createPendingJob() {}, async updateJob() {}, async putAudio({ bytes }) { return { objectKey: 'test/native-replay.mp3', checksum: 'a'.repeat(64), byteLength: bytes.length, mimeType: 'audio/mpeg' }; } }
  });
  const created = await f.request(`/conversations/${f.conversation.conversation_id}/realtime-calls`, 'POST', {});
  const stream = await fetch(f.base + created.body.stream_url, { headers: { authorization: 'Bearer alice' } });
  const reader = stream.body.getReader(); const state = { buffer: '' }; await nextEvent(reader, state, 'realtime.ready');
  const questionId = 'replay-q', replyId = 'replay-r', segmentId = 'replay-s';
  for (const event of [
    { type: 'speech-start', questionId },
    { type: 'transcript', role: 'user', text: '你好。', final: true, questionId },
    { type: 'sentence-start', text: '你好呀。', questionId, replyId, segmentId },
    { type: 'audio', bytes: Buffer.alloc(480), sampleRate: 24000, format: 'pcm_s16le', questionId, replyId, segmentId },
    { type: 'sentence-end', questionId, replyId, segmentId },
    { type: 'response-complete', questionId, replyId }
  ]) f.options.onEvent(event);
  await nextEvent(reader, state, 'realtime.response-completed');
  await f.request(`/realtime-calls/${created.body.session_id}/end`, 'POST', {}); await nextEvent(reader, state, 'realtime.closed');
  const message = [...f.store.messages.values()].find(item => item.provider === 'volcengine-realtime' && item.actor === 'ASSISTANT');
  const replay = await fetch(`${f.base}/api/v1/messages/${message.message_id}/tts-stream`, { method: 'POST', headers: { authorization: 'Bearer alice', 'idempotency-key': 'native-replay', 'content-type': 'application/json' }, body: '{}' });
  const replayEvents = await replay.text();
  assert.match(replayEvents, /event: tts.audio/, replayEvents);
  assert.match(replayEvents, /"state":"COMPLETED"/);
  assert.equal(ttsCalls, 1);
});

test('historical native messages without a recorded scene snapshot fail explicitly without inventing current state', async (t) => {
  let ttsCalls = 0;
  const f = await fixture(t, {
    ttsGenerator: async ({ onAudioSegment }) => {
      ttsCalls += 1; const bytes = Buffer.from('synthetic-legacy-mp3'); onAudioSegment?.(bytes);
      return { asset: { bytes, mimeType: 'audio/mpeg' }, providerRequestId: 'local-legacy' };
    },
    mediaStore: { async createPendingJob() {}, async updateJob() {}, async putAudio({ bytes }) { return { objectKey: 'test/native-legacy.mp3', checksum: 'b'.repeat(64), byteLength: bytes.length, mimeType: 'audio/mpeg' }; } }
  });
  const message = { message_id: f.store.next('msg'), conversation_id: f.conversation.conversation_id, actor: 'ASSISTANT', text: '这是一段历史通话台词。', provider: 'volcengine-realtime', model_version: '1.2.1.1', ai_generated: true, created_at: '2026-10-16T00:00:00.000Z', world_state_id: null, world_state_version: null };
  f.store.messages.set(message.message_id, message);
  const replay = await fetch(`${f.base}/api/v1/messages/${message.message_id}/tts-stream`, { method: 'POST', headers: { authorization: 'Bearer alice', 'idempotency-key': 'legacy-native-replay', 'content-type': 'application/json' }, body: '{}' });
  const replayEvents = await replay.text();
  assert.match(replayEvents, /event: message.failed/, replayEvents);
  assert.match(replayEvents, /"code":"MULTIMODAL_SOURCE_SNAPSHOT_MISSING"/);
  assert.doesNotMatch(replayEvents, /event: tts.audio/);
  assert.equal(ttsCalls, 0);
  assert.equal(message.world_state_id, null, 'a replay must not invent the historical scene snapshot');
  assert.equal(message.world_state_version, null);
});

test('native trial HTTP streams twelve audited rounds, persists messages and releases unused reservation', async (t) => {
  const f = await fixture(t);
  const result = await f.request(`/conversations/${f.conversation.conversation_id}/realtime-calls`, 'POST', {});
  assert.equal(result.status, 201); assert.equal(result.body.max_responses, null); assert.equal(result.body.max_duration_ms, 900000); assert.equal(result.body.mode, 'native-realtime');
  assert.equal((await f.request(`/conversations/${f.conversation.conversation_id}/calls`, 'POST', {})).status, 409);
  const id = result.body.session_id;
  const response = await fetch(f.base + result.body.stream_url, { headers: { authorization: 'Bearer alice' } });
  assert.equal(response.status, 200); const reader = response.body.getReader(); const state = { buffer: '' };
  await nextEvent(reader, state, 'realtime.ready');
  assert.ok(Array.isArray(f.options.context)); assert.ok(f.options.instructions.length <= 4000);
  assert.equal((await f.request(`/realtime-calls/${id}/audio`, 'POST', { sequence: 0, audio_base64: Buffer.alloc(3200).toString('base64') }, 'bob')).status, 404);
  assert.equal((await f.request(`/realtime-calls/${id}/audio`, 'POST', { sequence: 0, audio_base64: Buffer.alloc(3200).toString('base64') })).status, 200);
  assert.equal(f.sent, 1);
  for (let round = 1; round <= 12; round += 1) {
    const questionId = `q${round}`, replyId = `r${round}`, segmentId = `s${round}`;
    f.options.onEvent({ type: 'speech-start', questionId });
    f.options.onEvent({ type: 'transcript', role: 'user', text: '你好。', final: false, questionId });
    f.options.onEvent({ type: 'transcript', role: 'user', text: '你好。', final: true, questionId });
    f.options.onEvent({ type: 'sentence-start', text: '你好呀。', questionId, replyId, segmentId });
    f.options.onEvent({ type: 'audio', bytes: Buffer.alloc(480), sampleRate: 24000, format: 'pcm_s16le', questionId, replyId, segmentId });
    f.options.onEvent({ type: 'sentence-end', questionId, replyId, segmentId });
    f.options.onEvent({ type: 'response-complete', questionId, replyId });
    const completed = await nextEvent(reader, state, 'realtime.response-completed'); assert.equal(completed.completed_rounds, round);
  }
  const voiceMessages = [...f.store.messages.values()].filter(message => message.provider === 'volcengine-realtime');
  assert.equal(voiceMessages.length, 24);
  const answers = voiceMessages.filter(message => message.actor === 'ASSISTANT');
  assert.equal(new Set(answers.map(message => message[effectiveChatSource])).size, 12);
  assert.ok(answers.every(message => f.store.messages.get(message[effectiveChatSource])?.actor === 'USER'));
  await f.request(`/realtime-calls/${id}/end`, 'POST', {});
  await nextEvent(reader, state, 'realtime.closed');
  const usage = [...f.store.dailyChatUsage.values()][0];
  assert.equal(usage.chat_rounds, 12); assert.equal(usage.reserved_input_tokens, 0);
  assert.equal(f.store.entitlementLedgers.size, 0);
});

test('native dial carries the active romantic persona and address preference into the provider system role', async (t) => {
  const f = await fixture(t);
  const character = f.store.characters.get(f.character.character_id);
  character.persona = { ...character.persona, relationship_to_user: '用户的女朋友', personality: '温柔但有主见', expression_style: '亲密自然' };
  f.store.userPreferences.set(`acct_dev_alice:${character.character_id}`, { account_id: 'acct_dev_alice', character_id: character.character_id, address_terms: { character_to_user: '亲爱的' }, version: 1 });
  const result = await f.request(`/conversations/${f.conversation.conversation_id}/realtime-calls`, 'POST', {});
  assert.equal(result.status, 201);
  const response = await fetch(f.base + result.body.stream_url, { headers: { authorization: 'Bearer alice' } });
  const reader = response.body.getReader(); const state = { buffer: '' };
  await nextEvent(reader, state, 'realtime.ready');
  assert.match(f.options.instructions, /"与用户的关系":"用户的女朋友"/);
  assert.match(f.options.instructions, /温柔但有主见/);
  assert.match(f.options.instructions, /亲爱的/);
  assert.match(f.options.instructions, /不得默认成好朋友或普通助手/);
  assert.match(f.options.speakingStyle, /亲密自然/);
  assert.match(f.options.speakingStyle, /亲爱的/);
  await f.request(`/realtime-calls/${result.body.session_id}/end`, 'POST', {});
  await nextEvent(reader, state, 'realtime.closed');
});

test('native wrong relationship is not played or persisted and a correct subsequent round stays on the same call', async (t) => {
  const f = await fixture(t);
  const candidateCountBefore = f.store.candidates.size;
  f.store.characters.get(f.character.character_id).persona.relationship_to_user = '用户的女朋友';
  const result = await f.request(`/conversations/${f.conversation.conversation_id}/realtime-calls`, 'POST', {});
  const response = await fetch(f.base + result.body.stream_url, { headers: { authorization: 'Bearer alice' } });
  const reader = response.body.getReader(); const state = { buffer: '' }; await nextEvent(reader, state, 'realtime.ready');
  const publishRound = (number, text, userText = '我们是什么关系？') => {
    const questionId = `q${number}`, replyId = `r${number}`, segmentId = `s${number}`;
    for (const event of [{ type: 'speech-start', questionId }, { type: 'transcript', role: 'user', text: userText, final: true, questionId }, { type: 'sentence-start', text, questionId, replyId, segmentId }, { type: 'audio', bytes: Buffer.alloc(480), sampleRate: 24000, format: 'pcm_s16le', questionId, replyId, segmentId }, { type: 'sentence-end', questionId, replyId, segmentId }, { type: 'response-complete', questionId, replyId }]) f.options.onEvent(event);
  };
  publishRound(1, '我们只是好朋友。');
  assert.deepEqual(await nextEvent(reader, state, 'realtime.response-rejected'), { question_id: 'q1', reply_id: 'r1', code: 'OOC_RELATIONSHIP_CONFLICT' });
  await nextEvent(reader, state, 'realtime.response-skipped');
  assert.equal([...f.store.messages.values()].filter(m => m.provider === 'volcengine-realtime').length, 0);
  assert.equal(f.store.candidates.size, candidateCountBefore);
  assert.equal([...f.store.dailyChatUsage.values()][0].chat_rounds, 1); // One live reservation; the rejected round was released.
  publishRound(2, '我们是恋人呀。');
  assert.equal((await nextEvent(reader, state, 'realtime.response-completed')).completed_rounds, 1);
  const messages = [...f.store.messages.values()].filter(m => m.provider === 'volcengine-realtime');
  assert.equal(messages.length, 2); assert.equal(messages.find(m => m.actor === 'ASSISTANT').text, '我们是恋人呀。');
  publishRound(3, '我们只是好朋友。', '我们分手吧。');
  assert.equal((await nextEvent(reader, state, 'realtime.response-completed')).completed_rounds, 2);
  assert.equal([...f.store.messages.values()].filter(m => m.provider === 'volcengine-realtime').length, 4);
  await f.request(`/realtime-calls/${result.body.session_id}/end`, 'POST', {}); await nextEvent(reader, state, 'realtime.closed');
  assert.equal([...f.store.dailyChatUsage.values()][0].chat_rounds, 2);
  assert.equal([...f.store.dailyChatUsage.values()][0].reserved_input_tokens, 0);
});

test('native unavailable, nontrial and missing moderator are explicit and no provider call happens', async (t) => {
  for (const overrides of [{ realtimeCallEnabled: false }, { realtimeProvider: null }, { textModerator: null }]) {
    const f = await fixture(t, overrides);
    const response = await f.request(`/conversations/${f.conversation.conversation_id}/realtime-calls`, 'POST', {});
    assert.equal(response.status, 503); assert.equal(f.options, undefined);
  }
});

test('native capture stops on account pause and no raw audio is persisted', async (t) => {
  const f = await fixture(t);
  const created = await f.request(`/conversations/${f.conversation.conversation_id}/realtime-calls`, 'POST', {});
  const response = await fetch(f.base + created.body.stream_url, { headers: { authorization: 'Bearer alice' } });
  const reader = response.body.getReader(); const state = { buffer: '' }; await nextEvent(reader, state, 'realtime.ready');
  f.store.account('acct_dev_alice').user_pause_state = 'PAUSED';
  await new Promise(resolve => setTimeout(resolve, 300));
  const upload = await f.request(`/realtime-calls/${created.body.session_id}/audio`, 'POST', { sequence: 0, audio_base64: Buffer.alloc(3200).toString('base64') });
  assert.equal(upload.status, 403); assert.equal(f.sent, 0);
  await f.request(`/realtime-calls/${created.body.session_id}/end`, 'POST', {}); await nextEvent(reader, state, 'realtime.closed');
  assert.equal(f.store.mediaAssets.size, 0);
});

test('background event creation and embedding metadata preserve a call, but an injected fact revision stops it', async t => {
  const f = await fixture(t);
  const asset = { asset_id: 'asset_injected', account_id: 'acct_dev_alice', character_id: f.character.character_id, type: 'boundary', state: 'ACTIVE', version: 1, display_text: '不要替我决定工作。' };
  f.store.assets.set(asset.asset_id, asset);
  const created = await f.request(`/conversations/${f.conversation.conversation_id}/realtime-calls`, 'POST', {});
  const response = await fetch(f.base + created.body.stream_url, { headers: { authorization: 'Bearer alice' } });
  const reader = response.body.getReader(); const state = { buffer: '' }; await nextEvent(reader, state, 'realtime.ready');
  assert.ok(f.options.instructions.includes(asset.display_text));
  f.store.lifeEvents.set('background', { event_id: 'background', account_id: 'acct_dev_alice', character_id: f.character.character_id, status: 'PLANNED', version: 1, title: '后台新增经历' });
  asset.index_state = 'READY'; asset.embedding_model = 'background-index';
  const upload = await f.request(`/realtime-calls/${created.body.session_id}/audio`, 'POST', { sequence: 0, audio_base64: Buffer.alloc(3200).toString('base64') });
  assert.equal(upload.status, 200); assert.equal(f.sent, 1);
  asset.version = 2; asset.display_text = '新边界。';
  await new Promise(resolve => setTimeout(resolve, 300));
  const rejected = await f.request(`/realtime-calls/${created.body.session_id}/audio`, 'POST', { sequence: 1, audio_base64: Buffer.alloc(3200).toString('base64') });
  assert.equal(rejected.status, 409); assert.equal(rejected.body.error.code, 'REALTIME_CONTEXT_CHANGED');
  assert.equal(f.sent, 1);
  assert.equal((await nextEvent(reader, state, 'realtime.closed')).reason, 'REALTIME_CONTEXT_CHANGED');
});

test('native rollback during PCM-only checks ends the stream at expiry, before forwarding more audio', {timeout:10000}, async t => {
  const f = await fixture(t);
  const start = Date.now();
  let wall = start, tick = 3000, checks = 0;
  t.mock.method(Date, 'now', () => wall);
  t.mock.method(performance, 'now', () => tick);
  f.store.account('acct_dev_alice').realtime_context_version = 1;
  f.store.checkRealtimeAccess = async snapshot => {
    checks++;
    return snapshot.realtimeContextVersion === 1;
  };
  const asset = { asset_id: 'bound', account_id: 'acct_dev_alice', character_id: f.character.character_id,
    type: 'boundary', state: 'ACTIVE', version: 1, display_text: '禁止提到雾蓝色雨伞。', valid_until: new Date(start + 1500) };
  f.store.assets.set(asset.asset_id, asset);
  const call = await connectNative(f);
  assert.ok(f.options.instructions.includes(asset.display_text));
  wall -= 2000;
  tick += 1499;
  const previous = checks;
  assert.equal((await call.upload(0)).status, 200);
  assert.equal(checks, previous + 1);
  tick++;
  const rejected = await call.upload(1);
  assert.equal(rejected.status, 409);
  assert.equal(rejected.body.error.code, 'REALTIME_CONTEXT_CHANGED');
  assert.equal((await call.next('realtime.closed')).reason, 'REALTIME_CONTEXT_CHANGED');
  assert.equal(f.sent, 1);
  assert.equal(f.closed, 1);
  assert.equal(f.store.messages.size, 0);
});

test('facts clipped by prompt budget and older messages outside bridge/history do not invalidate a call', async t => {
  const f = await fixture(t);
  const huge = { asset_id: 'clipped', account_id: 'acct_dev_alice', character_id: f.character.character_id, type: 'memory', state: 'ACTIVE', version: 1, display_text: '超长未注入事实'.repeat(900) };
  f.store.assets.set(huge.asset_id, huge);
  // Keep the source history inside retention. Exclusion must come from the
  // prompt budget, not from pruning an expired calendar-date fixture.
  const historyTime = new Date(Date.now() - 86400000).toISOString();
  for (let index = 0; index < 100; index++) {
    const id = `old-${String(index).padStart(3, '0')}`;
    f.store.messages.set(id, { message_id: id, conversation_id: f.conversation.conversation_id, actor: index % 2 ? 'ASSISTANT' : 'USER', text: `历史${index}`, created_at: historyTime });
  }
  const created = await f.request(`/conversations/${f.conversation.conversation_id}/realtime-calls`, 'POST', {});
  const response = await fetch(f.base + created.body.stream_url, { headers: { authorization: 'Bearer alice' } });
  const reader = response.body.getReader(); const state = { buffer: '' }; await nextEvent(reader, state, 'realtime.ready');
  assert.equal(f.options.instructions.includes('超长未注入事实'), false);
  assert.equal(f.options.instructions.includes('old-000'), false);
  assert.equal(f.store.messages.get('old-000')?.text, '历史0');
  huge.version++; huge.display_text = '被裁掉事实修改';
  f.store.messages.get('old-000').text = '未注入旧消息修改';
  assert.equal((await f.request(`/realtime-calls/${created.body.session_id}/audio`, 'POST', { sequence: 0, audio_base64: Buffer.alloc(3200).toString('base64') })).status, 200);
  await f.request(`/realtime-calls/${created.body.session_id}/end`, 'POST', {});
  assert.equal((await nextEvent(reader, state, 'realtime.closed')).reason, 'USER_HANGUP');
});

test('an injected summary retains its underlying message revocation checks', async t => {
  const f = await fixture(t);
  const historyTime = new Date(Date.now() - 86400000).toISOString();
  const messages = Array.from({ length: 60 }, (_, index) => ({ message_id: `summary-${String(index).padStart(3, '0')}`, conversation_id: f.conversation.conversation_id, actor: index % 2 ? 'ASSISTANT' : 'USER', text: `来源${index}`, created_at: historyTime }));
  for (const message of messages) f.store.messages.set(message.message_id, message);
  const summary = require('../src/domain/conversation-summary').createSummary({ summaryId: 'summary-source', accountId: 'acct_dev_alice', conversationId: f.conversation.conversation_id, messages, revocationEpoch: f.store.account('acct_dev_alice').revocation_epoch, text: '已核验摘要', modelRouteId: 'mock', promptVersion: 'v2', retentionExpiresAt: '2099-01-01T00:00:00Z' });
  f.store.conversationSummaries.set(summary.summary_id, summary);
  const created = await f.request(`/conversations/${f.conversation.conversation_id}/realtime-calls`, 'POST', {});
  const response = await fetch(f.base + created.body.stream_url, { headers: { authorization: 'Bearer alice' } });
  const reader = response.body.getReader(); const state = { buffer: '' }; await nextEvent(reader, state, 'realtime.ready');
  assert.ok(f.options.instructions.includes('已核验摘要'));
  messages[0].text = '摘要来源已修改';
  await new Promise(resolve => setTimeout(resolve, 300));
  const result = await f.request(`/realtime-calls/${created.body.session_id}/audio`, 'POST', { sequence: 0, audio_base64: Buffer.alloc(3200).toString('base64') });
  assert.equal(result.status, 409); assert.equal(f.sent, 0);
  assert.equal((await nextEvent(reader, state, 'realtime.closed')).reason, 'REALTIME_CONTEXT_CHANGED');
});

test('expired conversation from HTTP listing is renewed by browser preparation before realtime connects', async t => {
  const f=await fixture(t);
  const expired='2000-01-01T00:00:00.000Z';
  f.store.conversations.get(f.conversation.conversation_id).retention_expires_at=expired;
  const list=(await f.request('/conversations')).body.conversations;
  assert.equal(list[0].retention_expires_at,expired);
  const fs=require('node:fs'),vm=require('node:vm');
  const source=fs.readFileSync(require('node:path').join(__dirname,'../../web/app.js'),'utf8');
  const state={conversation:list[0],messages:[]};
  const ctx={state,Date,bearerToken:()=>"alice",characterId:()=>f.character.character_id,conversationId:()=>state.conversation?.conversation_id,uuid:()=> 'renew',unwrap:p=>p.conversation,api:async(path,opts)=>(await f.request(path,opts.method,opts.body)).body};
  vm.createContext(ctx);vm.runInContext(source.slice(source.indexOf('async function ensureConversation()'),source.indexOf('async function consumeSseStream(')),ctx);
  const fresh=await ctx.ensureConversation();assert.notEqual(fresh.conversation_id,f.conversation.conversation_id);
  assert.ok(Date.parse(fresh.retention_expires_at)>Date.now());
  const created=await f.request(`/conversations/${fresh.conversation_id}/realtime-calls`,'POST',{});assert.equal(created.status,201);
  const stream=await fetch(f.base+created.body.stream_url,{headers:{authorization:'Bearer alice'}});
  const reader=stream.body.getReader(),buffer={buffer:''};
  await nextEvent(reader,buffer,'realtime.ready');
  assert.ok(f.options);
  await f.request(`/realtime-calls/${created.body.session_id}/end`,'POST',{});await reader.cancel();
  assert.equal(f.store.conversations.get(f.conversation.conversation_id).retention_expires_at,expired);
});

test('Chrome renews expired API conversation and captures/uploads/plays realtime audio', async t => {
 const f=await fixture(t);f.store.conversations.get(f.conversation.conversation_id).retention_expires_at='2000-01-01T00:00:00.000Z';
 const {isolatedChrome}=require('./helpers/cn-browser.cjs');
 const {browser,close}=await isolatedChrome({channel:'chrome',headless:true,args:['--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream','--disable-background-networking','--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost']});
 t.after(close);
 const page=await browser.newPage();await page.goto(f.base);
 const fs=require('node:fs'),source=fs.readFileSync(require('node:path').join(__dirname,'../../web/app.js'),'utf8');
 const prepare=source.slice(source.indexOf('async function ensureConversation()'),source.indexOf('async function consumeSseStream('));
 await page.route('**/test-conversation-prepare.js',route=>route.fulfill({contentType:'application/javascript',body:'export function bind(state,api,characterId,conversationId,uuid,unwrap){const bearerToken=()=>"alice";'+prepare+';return ensureConversation}'}));
 await page.evaluate(async ({prepare,characterIdValue})=>{
  const {RealtimeCallClient}=await import('/realtime-call-client.js');
  const api=async(path,options={})=>{const r=await fetch('/api/v1'+path,{method:options.method||'GET',headers:{authorization:'Bearer alice','Content-Type':'application/json','Idempotency-Key':crypto.randomUUID()},body:options.body?JSON.stringify(options.body):undefined});return r.json()};
  const state={conversation:(await api('/conversations')).conversations[0],messages:[]};
  const characterId=()=>characterIdValue,conversationId=()=>state.conversation?.conversation_id,uuid=()=>crypto.randomUUID(),unwrap=p=>p.conversation;
  const {bind}=await import('/test-conversation-prepare.js');
  const ensure=bind(state,api,characterId,conversationId,uuid,unwrap);
  window.probe={events:[],starts:0,old:conversationId()};
  window.client=new RealtimeCallClient({apiBase:'/api/v1',authHeaders:()=>({authorization:'Bearer alice'}),prepareConversation:async()=>{const c=await ensure();window.probe.fresh=c.conversation_id;return c.conversation_id},onEvent:e=>window.probe.events.push(e.type),contextFactory:()=>{const c=new AudioContext();const make=c.createBufferSource.bind(c);c.createBufferSource=()=>{const b=make();const start=b.start.bind(b);b.start=(...args)=>{window.probe.starts++;return start(...args)};return b};return c}});
  document.body.innerHTML='<button id="verify-call">开始验证通话</button>';document.querySelector('button').onclick=()=>client.start().catch(e=>window.probe.error=e.message);
 },{prepare,characterIdValue:f.character.character_id});
 await page.locator('#verify-call').click();await page.waitForFunction(()=>window.client.phase==='ready'||window.probe.error,{},{timeout:15000});
 assert.equal(await page.evaluate(()=>window.probe.error),undefined);
 await page.waitForFunction(()=>window.client.sequence>0,{},{timeout:10000});
 const q='browser-q',r='browser-r',s='browser-s';
 for(const event of [{type:'speech-start',questionId:q},{type:'transcript',role:'user',text:'你好',final:true,questionId:q},{type:'sentence-start',text:'你好。',questionId:q,replyId:r,segmentId:s},{type:'audio',bytes:Buffer.alloc(24000),sampleRate:24000,format:'pcm_s16le',questionId:q,replyId:r,segmentId:s},{type:'sentence-end',questionId:q,replyId:r,segmentId:s},{type:'response-complete',questionId:q,replyId:r}])f.options.onEvent(event);
 await page.waitForFunction(()=>window.probe.starts>0,{},{timeout:10000});
 const result=await page.evaluate(()=>({...window.probe,context:client.context.state,sequence:client.sequence}));assert.notEqual(result.old,result.fresh);assert.equal(result.context,'running');assert.ok(f.sent>0);
 const path = require('node:path');
 const evidenceDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'qiyu-chrome-'));
 t.diagnostic('Synthetic microphone receipt ' + evidenceDir);
 fs.writeFileSync(path.join(evidenceDir,'chrome-evidence.json'),JSON.stringify({renewed:true,starts:result.starts,context:result.context,uploaded:f.sent,provider:'MOCK',microphone:'SYNTHETIC'},null,2));
 await page.evaluate(()=>{
  const mute=document.createElement('button');mute.id='verify-mute';mute.textContent='静音';mute.onclick=()=>{client.setMuted(!client.muted);mute.textContent=client.muted?'取消静音':'静音'};document.body.append(mute);
  const interrupt=document.createElement('button');interrupt.id='verify-interrupt';interrupt.textContent='打断';interrupt.onclick=()=>client.bargeIn();document.body.append(interrupt);
 });
 await page.locator('#verify-mute').click();assert.equal(await page.evaluate(()=>client.mic.stream.getAudioTracks().every(t=>!t.enabled)),true);
 await page.locator('#verify-mute').click();assert.equal(await page.evaluate(()=>client.mic.stream.getAudioTracks().every(t=>t.enabled)),true);
 await page.locator('#verify-interrupt').click();assert.equal(await page.evaluate(()=>client.phase),'ready');
 assert.equal(await page.evaluate(()=>client.blockedReplies.has('browser-r')),true);
 await page.evaluate(()=>client.hangup());
});


test('archiving a live native call closes provider and rejects stale uploads after restore', async t => {
 const previous=process.env.QIYU_CHARACTER_LIFECYCLE; process.env.QIYU_CHARACTER_LIFECYCLE='enabled';
 t.after(()=>{if(previous===undefined)delete process.env.QIYU_CHARACTER_LIFECYCLE;else process.env.QIYU_CHARACTER_LIFECYCLE=previous;});
 const f=await fixture(t); const id=f.character.character_id;
 const created=await f.request(`/conversations/${f.conversation.conversation_id}/realtime-calls`,'POST',{});
 const stream=await fetch(f.base+created.body.stream_url,{headers:{authorization:'Bearer alice'}});
 const reader=stream.body.getReader(); const state={buffer:''}; await nextEvent(reader,state,'realtime.ready');
 const conflict=await f.request(`/characters/${id}/archive`,'POST',{expected_version:999});
 assert.equal(conflict.status,409); assert.equal(f.closed,0);
 const archived=await f.request(`/characters/${id}/archive`,'POST',{expected_version:f.character.version});
 assert.equal(archived.status,200); assert.equal(f.closed,1);
 assert.equal((await nextEvent(reader,state,'realtime.closed')).reason,'CHARACTER_ARCHIVED');
 const restored=await f.request(`/characters/${id}/restore`,'POST',{expected_version:archived.body.character.version});
 assert.equal(restored.status,200);
 const upload=await f.request(`/realtime-calls/${created.body.session_id}/audio`,'POST',{sequence:0,audio_base64:Buffer.alloc(3200).toString('base64')});
 assert.notEqual(upload.status,200); assert.equal(f.sent,0);
 assert.equal(f.closed,1);
 const fresh=await f.request(`/conversations/${f.conversation.conversation_id}/realtime-calls`,'POST',{});
 assert.equal(fresh.status,201); assert.notEqual(fresh.body.session_id,created.body.session_id);
 await f.request(`/realtime-calls/${fresh.body.session_id}/end`,'POST',{});
});
