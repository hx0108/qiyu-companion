'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { WebSocket } = require('ws');

const EXPECTED_WAV = '8734f4bb5ffaabc1271a62c24991829f539e92db48241e2230642f0dfb96d7e5';
const input = path.resolve(__dirname, '../../../output/automatic-memory-v2-voice/wo-zhoumo-changqu-panyan.wav');

function sample() {
  const wav = fs.readFileSync(input);
  assert.equal(createHash('sha256').update(wav).digest('hex'), EXPECTED_WAV, 'unexpected synthetic sample');
  let pcm;
  for (let offset = 12; offset + 8 <= wav.length;) {
    const tag = wav.toString('ascii', offset, offset + 4);
    const length = wav.readUInt32LE(offset + 4);
    if (tag === 'data') pcm = wav.subarray(offset + 8, offset + 8 + length);
    offset += 8 + length + (length % 2);
  }
  assert.equal(pcm?.length, 80800);
  return { wav, pcm };
}

async function* events(response) {
  if (!response.ok || !response.body) throw new Error(`VOICE_STREAM_HTTP_${response.status}`);
  const decoder = new TextDecoder();
  let pending = '';
  for await (const chunk of response.body) {
    pending += decoder.decode(chunk, { stream: true }).replace(/\r\n/g, '\n');
    let boundary;
    while ((boundary = pending.indexOf('\n\n')) >= 0) {
      const block = pending.slice(0, boundary);
      pending = pending.slice(boundary + 2);
      const name = block.match(/^event: (.+)$/m)?.[1];
      const data = block.match(/^data: (.+)$/m)?.[1];
      if (name && data) yield { name, data: JSON.parse(data) };
    }
  }
}

async function uploadNative(base, session, pcm, signal) {
  const url = new URL(session.audio_socket_url, base);
  assert.equal(url.origin.replace(/^ws/, 'http'), base.origin);
  url.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(url, [session.audio_socket_protocol, `ticket.${session.audio_socket_ticket}`], {
    origin: base.origin, perMessageDeflate: false, handshakeTimeout: 3000
  });
  let failure;
  let ack = 0;
  const close = () => socket.terminate();
  signal.addEventListener('abort', close, { once: true });
  socket.on('error', (error) => { failure = error; });
  socket.on('message', (bytes) => {
    try {
      const value = JSON.parse(bytes.toString());
      if (value.type === 'audio.ack' && Number.isInteger(value.next_sequence)) ack = value.next_sequence;
    } catch { failure = new Error('INVALID_MEDIA_ACK'); }
  });
  try {
    await new Promise((resolve, reject) => {
      socket.once('open', resolve);
      socket.once('error', reject);
      socket.once('close', () => reject(new Error('MEDIA_CLOSED')));
    });
    const input = Buffer.concat([pcm, Buffer.alloc(16000)]);
    const start = performance.now();
    const packets = Math.ceil(input.length / 640);
    for (let sequence = 0; sequence < packets; sequence += 1) {
      await delay(Math.max(0, start + sequence * 20 - performance.now()), undefined, { signal });
      if (failure || socket.readyState !== WebSocket.OPEN || sequence - ack >= 10) throw new Error('MEDIA_UPLOAD_FAILED');
      const frame = Buffer.alloc(644);
      frame.writeUInt32BE(sequence);
      input.copy(frame, 4, sequence * 640, sequence * 640 + 640);
      socket.send(frame);
    }
    for (let check = 0; check < 20 && ack < packets && !failure; check += 1) await delay(20, undefined, { signal });
    assert.equal(ack, packets, 'all media frames must be acknowledged');
    return { packets, close };
  } catch (error) {
    close();
    throw error;
  } finally {
    signal.removeEventListener('abort', close);
  }
}

async function main() {
  if (!process.argv.includes('--execute-approved')) {
    const { pcm } = sample();
    console.log(JSON.stringify({ dry_run: true, sample_ms: pcm.length / 32, external_calls: 0 }));
    return;
  }
  const evidence = await runProbe({
    mode: process.env.QIYU_V2_VOICE_PROBE_MODE,
    token: process.env.QIYU_V2_VOICE_PROBE_TOKEN,
    base: new URL(process.env.QIYU_V2_VOICE_PROBE_ORIGIN)
  });
  console.log(JSON.stringify(evidence));
}

async function runProbe({ mode, token, base, verifyAsset, verifySourceDeletion, setupOnly = false, onPhase = () => {} }) {
  const { wav, pcm } = sample();
  assert.ok(['ordinary', 'native'].includes(mode) && token, 'require mode and a fresh synthetic invite account token');
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(base.hostname), 'require isolated loopback or tunnel');
  // Account preparation and cleanup can wait for the database without consuming the voice window.
  const request = async (route, method = 'GET', body, signal = AbortSignal.timeout(25000)) => {
    const url = new URL(route, base);
    assert.equal(url.origin, base.origin);
    const response = await fetch(url, { method, redirect: 'error', signal, headers: {
      authorization: `Bearer ${token}`, 'content-type': 'application/json', 'idempotency-key': randomUUID()
    }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!response.ok) throw new Error(`VOICE_PROBE_HTTP_${response.status}`);
    return response;
  };
  const get = async (route) => (await request('/api/v1' + route)).json();
  const post = async (route, body = {}, signal) => (await request('/api/v1' + route, 'POST', body, signal)).json();
  onPhase('CHECK_FRESH_ACCOUNT');
  assert.equal((await get('/conversations')).conversations.length, 0, 'require a fresh synthetic account');
  onPhase('DISPLAY_REQUIRED_NOTICE');
  const notice = (await get('/required-notices')).notices[0];
  if (notice) await post(`/required-notices/${notice.notice_id}/displayed`, { notice_version: notice.notice_version });
  onPhase('DECLARE_AGE');
  await post('/age/declarations', { date_of_birth: '1990-01-01', confirmed_18_plus: true });
  onPhase('CREATE_CHARACTER');
  const { character } = await post('/characters', {
    name: '语音记忆验收角色',
    persona: { expression_style: '用一句不超过十个字的中文短句回应，只说一句，不追问。' }
  });
  onPhase('CREATE_CONVERSATION');
  const { conversation } = await post('/conversations', { character_id: character.character_id });
  const route = `/conversations/${conversation.conversation_id}`;
  const context = { get, post, character, conversation,
    mutate: async (path, method, body) => (await request('/api/v1' + path, method, body)).json() };
  let endRoute;
  let media;
  let evidence;
  try {
    onPhase('SET_MEMORY_PREFERENCE');
    await post('/privacy/automatic-memory', { enabled: true });
    onPhase('VOICE_SETUP_COMPLETE');
    if (setupOnly) return { mode, setup_only: true, external_calls: 0 };
    const started = performance.now();
    const signal = AbortSignal.timeout(15000);
    let audio = false;
    let completed = false;
    if (mode === 'ordinary') {
      const { call } = await post(`${route}/calls`, {}, signal);
      endRoute = `/calls/${call.call_id}/end`;
      const { turn } = await post(`/calls/${call.call_id}/turns`, {}, signal);
      const turnRoute = `/calls/${call.call_id}/turns/${turn.turn_id}`;
      await post(`${turnRoute}/audio-chunks`, { chunk_index: 0, audio_base64: wav.toString('base64') }, signal);
      const final = await post(`${turnRoute}/finalize`, {}, signal);
      onPhase('ORDINARY_AUDIO_FINALIZED');
      for await (const { name, data } of events(await request(final.stream.stream_url, 'GET', undefined, signal))) {
        if (name === 'call.turn.failed') {
          const reason = typeof data.code === 'string' && /^[A-Z0-9_]+$/.test(data.code)
            ? data.code : 'ORDINARY_TURN_FAILED';
          throw new Error(reason);
        }
        if (name === 'call.turn.transcript') onPhase('VOICE_TRANSCRIPT_RECEIVED');
        if (name === 'call.turn.audio' && !audio) { audio = true; onPhase('VOICE_AUDIO_RECEIVED'); }
        if (name === 'call.turn.completed') completed = !data.tts_degraded;
      }
    } else {
      const session = await post(`${route}/realtime-calls`, {}, signal);
      endRoute = `/realtime-calls/${session.session_id}/end`;
      for await (const { name } of events(await request(session.stream_url, 'GET', undefined, signal))) {
        if (name === 'realtime.ready' && !media) media = await uploadNative(base, session, pcm, signal);
        if (name === 'realtime.audio' && !audio) { audio = true; onPhase('VOICE_AUDIO_RECEIVED'); }
        if (name === 'realtime.response-completed') {
          completed = true;
          await post(endRoute, {}, signal);
          endRoute = null;
          break;
        }
      }
    }
    assert.ok(audio && completed, 'voice round did not complete');
    onPhase('VOICE_ROUND_COMPLETE');
    const voiceMs = Math.round(performance.now() - started);
    if (endRoute) { await post(endRoute); endRoute = null; }
    const deadline = performance.now() + 30000;
    let found;
    while (performance.now() < deadline) {
      found = (await get('/relationship-assets')).assets.find((asset) =>
        asset.origin === 'AUTOMATIC' && asset.automatic_policy_version === 'v2' && /攀岩/.test(asset.display_text));
      if (found) break;
      await delay(500);
    }
    assert.ok(found?.automatic_source_message_id, 'V2 voice asset was not persisted');
    onPhase('MEMORY_ASSET_VISIBLE');
    const { message } = await get(`/messages/${found.automatic_source_message_id}`);
    assert.equal(message.conversation_id, conversation.conversation_id);
    assert.equal(message.actor, 'USER');
    assert.match(message.text, /攀岩/);
    await verifyAsset?.(found, context);
    evidence = { mode, voice_ms: voiceMs, memory_visible_ms: Math.round(performance.now() - started), source_verified: true };
  } finally {
    media?.close();
    if (endRoute) await post(endRoute).catch(() => {});
    await request('/api/v1' + route, 'DELETE');
  }
  assert.equal((await get('/relationship-assets')).assets.length, 0, 'source deletion must revoke automatic memory');
  await verifySourceDeletion?.(context);
  return { ...evidence, source_deletion_verified: true };
}

if (require.main === module) main().catch((error) => { console.error(JSON.stringify({ passed: false, error: error.code || error.message })); process.exitCode = 1; });
module.exports = { runProbe, sample };
