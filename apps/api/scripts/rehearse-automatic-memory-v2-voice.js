'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { Pool } = require('pg');
const { createApp } = require('../src/app');
const { PostgresStore } = require('../src/persistence/postgres-store');
const { PostgresRepository } = require('../src/persistence/postgres-repository');
const { runProbe, sample } = require('./verify-automatic-memory-v2-voice');

const transcript = '我周末常去攀岩';
const reply = '我听到了。';
const recallQuestion = '你还记得我周末的攀岩习惯吗？';
const corrected = '我周末偶尔去攀岩';

async function seed(pool, accountId) {
  const client = await pool.connect();
  const repository = new PostgresRepository(client);
  try {
    await repository.beginAccountScope(accountId);
    await repository.seedDevelopmentAccount(accountId, randomUUID());
    await repository.commit();
  } catch (error) {
    await repository.rollback();
    throw error;
  } finally { client.release(); }
}

function fakeNative(pcm, counts) {
  const padded = Buffer.alloc(Math.ceil((pcm.length + 16000) / 640) * 640);
  pcm.copy(padded);
  return {
    model: 'synthetic-native',
    async createSession({ onEvent }) {
      let offset = 0;
      const questionId = 'synthetic-question';
      const replyId = 'synthetic-reply';
      const segmentId = 'synthetic-segment';
      return {
        close() {},
        async sendAudio(bytes) {
          assert.equal(bytes.length, 640);
          assert.deepEqual(bytes, padded.subarray(offset, offset + bytes.length));
          offset += bytes.length;
          counts.nativeFrames += 1;
          if (offset !== padded.length) return;
          setImmediate(() => {
            onEvent({ type: 'speech-start', questionId });
            onEvent({ type: 'transcript', role: 'user', text: transcript, final: true, questionId });
            onEvent({ type: 'sentence-start', text: reply, questionId, replyId, segmentId });
            onEvent({ type: 'audio', bytes: Buffer.alloc(480), sampleRate: 24000, format: 'pcm_s16le', questionId, replyId, segmentId });
            onEvent({ type: 'sentence-end', questionId, replyId, segmentId });
            onEvent({ type: 'response-complete', questionId, replyId });
          });
        }
      };
    }
  };
}

function startWorker(url, allowlist, v3) {
  const program = `
    const quote = ${JSON.stringify(transcript)};
    global.fetch = async (_url, options) => {
      const body = JSON.parse(options.body);
      if (body.input !== undefined && body.model === 'text-embedding-v4') {
        return Response.json({ model: body.model, data: [{ embedding: [1, ...Array(1023).fill(0)] }] });
      }
      const input = JSON.parse(body.messages.at(-1).content);
      let result;
      if (Array.isArray(input.assets)) {
        if (input.assets.length !== 1 || input.assets[0].display_text !== quote) throw new Error('Unexpected voice consolidation evidence');
        result = { operations: [{ operation: 'BUILD_TOPIC_VIEW', topic_key: 'interests', asset_ids: [input.assets[0].asset_id] }] };
      } else {
        if (![quote, ${JSON.stringify(recallQuestion)}].includes(input.current_message)) throw new Error('Unexpected synthetic transcript');
        result = { candidates: input.current_message === quote
          ? [{ category: 'interest', subject: 'self', assertion: 'explicit', quote, topic: '攀岩' }] : [] };
      }
      return Response.json({ model: 'synthetic-memory', choices: [{ message: { content: JSON.stringify(result) } }] });
    };
    process.on('message', (message) => {
      if (message === 'stop') { process.emit('SIGINT'); process.disconnect(); }
    });
    process.on('disconnect', () => process.emit('SIGINT'));
    require(${JSON.stringify(require.resolve('./run-workers'))});
  `;
  const child = spawn(process.execPath, ['-e', program], {
    env: {
      SystemRoot: process.env.SystemRoot, PATH: process.env.PATH,
      DATABASE_URL: url.toString(), QIYU_PERSISTENCE: 'postgres', QIYU_LLM_PROVIDER: 'qwen',
      QWEN_API_KEY: 'synthetic-only', QWEN_BASE_URL: 'https://synthetic.invalid/compatible-mode/v1',
      QIYU_AUTOMATIC_MEMORY_V2: 'active', QIYU_AUTOMATIC_MEMORY_V2_ACCOUNTS: allowlist,
      QIYU_MEMORY_V3_MODE: v3 ? 'active' : 'off', QIYU_MEMORY_V3_ACCOUNTS: allowlist
    },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc']
  });
  const exit = new Promise((resolve) => {
    child.once('exit', (code) => resolve(code));
    child.once('error', () => resolve(null));
  });
  return async () => {
    if (child.connected) child.send('stop', () => {});
    const timeout = setTimeout(() => child.kill(), 10000);
    try { assert.equal(await exit, 0, 'voice rehearsal Worker must exit cleanly'); }
    finally { clearTimeout(timeout); }
  };
}

async function recallVoiceMemory({ post, get, character }, expectReferences = true) {
  const { conversation } = await post('/conversations', { character_id: character.character_id });
  const { assistant_message: message } = await post(`/conversations/${conversation.conversation_id}/messages`,
    { content: { text: recallQuestion }, stream: false });
  const path = `/messages/${message.message_id}/memory-references`;
  if (!expectReferences) {
    await assert.rejects(get(path), { message: 'VOICE_PROBE_HTTP_404' });
    return { message, references: [] };
  }
  return { message, references: (await get(path)).references };
}

async function verifyV3Voice(asset, context, pool) {
  const { get, mutate, character } = context;
  const topicPath = `/memory-topics?character_id=${character.character_id}`;
  const start = performance.now();
  let source;
  while (performance.now() - start < 90000) {
    const { topics } = await get(topicPath);
    source = topics.find((topic) => topic.topic_key === 'interests')?.entries.find((entry) => entry.asset_id === asset.asset_id);
    if (source) break;
    await delay(500);
  }
  assert.equal(source?.message_id, asset.automatic_source_message_id, 'The V3 topic must retain the exact voice transcript source');
  const consolidationMs = Math.round(performance.now() - start);
  const { rows: [job] } = await pool.query('SELECT state, result_code, attempts FROM memory_consolidation_jobs WHERE character_id = $1', [character.character_id]);
  assert.deepEqual(job, { state: 'COMPLETED', result_code: 'ACTIVE_TOPICS_1', attempts: 1 });
  const before = await recallVoiceMemory(context);
  assert.equal(before.message.text, transcript);
  assert.deepEqual(before.references.map(({ id, available }) => [id, available]), [[asset.asset_id, true]]);

  const { revision } = await mutate(`/relationship-assets/${asset.asset_id}`, 'PATCH',
    { expected_version: asset.version, display_text: corrected });
  assert.deepEqual((await get(topicPath)).topics, [], 'Correction must invalidate the old topic immediately');
  const { references: [superseded] } = await get(`/messages/${before.message.message_id}/memory-references`);
  assert.equal(superseded.reason, 'SUPERSEDED');
  assert.equal(superseded.display_text, undefined);
  const after = await recallVoiceMemory(context);
  assert.equal(after.message.text, corrected);
  assert.deepEqual(after.references.map(({ id, available }) => [id, available]), [[revision.asset_id, true]]);
  return { consolidationMs, revisedMessageId: after.message.message_id, revisedAssetId: revision.asset_id };
}

async function main() {
  const v3 = process.argv.includes('--v3');
  const url = new URL(process.env.QIYU_PG_TEST_DATABASE_URL || '');
  const dbName = v3 ? /^\/qiyu_v3_voice_[a-f0-9]+$/u : /^\/qiyu_auto_voice_\d{14}$/u;
  assert.ok(url.hostname === '127.0.0.1' && dbName.test(url.pathname), 'require a fresh disposable loopback database');
  const { wav, pcm } = sample();
  const pool = new Pool({ connectionString: url.toString() });
  const accounts = new Map([['ordinary', randomUUID()], ['native', randomUUID()]]);
  const failureAccountId = randomUUID();
  const tokens = new Map([...accounts.values()].map((accountId) => [randomUUID(), accountId]));
  const failureToken = randomUUID();
  tokens.set(failureToken, failureAccountId);
  const allowlist = [...tokens.values()].join(',');
  process.env.QIYU_AUTOMATIC_MEMORY_V2 = 'active';
  process.env.QIYU_AUTOMATIC_MEMORY_V2_ACCOUNTS = allowlist;
  if (v3) Object.assign(process.env, { QIYU_MEMORY_V3_MODE: 'active', QIYU_MEMORY_V3_ACCOUNTS: allowlist,
    QIYU_MEMORY_V3_WRITE: 'on', QIYU_MEMORY_V3_RECALL: 'on' });
  const counts = { asr: 0, nativeFrames: 0 };
  let rejectAsr = false;
  const server = createApp({
    store: new PostgresStore({ pool }), trialAuthEnabled: true, summaryEnabled: false,
    trialAuth: { resolveAccessToken: async (token) => tokens.get(token) || null },
    voiceCallEnabled: true, realtimeCallEnabled: true, realtimeProvider: fakeNative(pcm, counts),
    textModerator: async () => ({ decision: 'PASS' }),
    asrTranscriber: async ({ bytes }) => {
      assert.deepEqual(bytes, wav, 'ordinary ASR must receive the fixed WAV bytes');
      counts.asr += 1;
      if (rejectAsr) throw new Error('synthetic provider failure');
      return { text: transcript, providerRequestId: 'synthetic-asr' };
    },
    replyGenerator: async (text, context) => {
      const recalled = [...context.confirmed_assets, ...context.automatic_assets].find((asset) => asset.display_text.includes('攀岩'));
      return { reply_text: text === recallQuestion ? recalled?.display_text ?? '我没有可用的记忆。' : reply,
        provider: 'synthetic-chat', model_version: 'synthetic-chat', ai_generated: true };
    },
    ttsGenerator: async ({ onAudioSegment }) => {
      const bytes = Buffer.from('synthetic-audio');
      onAudioSegment?.(bytes);
      return { asset: { bytes }, providerRequestId: 'synthetic-tts' };
    },
    mediaStore: {
      async createPendingJob() {},
      async updateJob() {},
      async putAudio({ bytes }) {
        return { objectKey: 'synthetic-local-audio', checksum: createHash('sha256').update(bytes).digest('hex'), byteLength: bytes.length, mimeType: 'audio/mpeg' };
      }
    }
  });
  let stopWorker;
  try {
    if (v3) assert.equal((await pool.query('SELECT count(*)::int AS n FROM accounts')).rows[0].n, 0);
    for (const accountId of tokens.values()) await seed(pool, accountId);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    stopWorker = startWorker(url, allowlist, v3);
    const base = new URL(`http://127.0.0.1:${server.address().port}`);
    for (const [mode, accountId] of accounts) {
      const token = [...tokens].find(([, id]) => id === accountId)[0];
      let v3Evidence;
      const evidence = await runProbe({
        mode, token, base, async verifyAsset(asset, context) {
          const { rows } = await pool.query('SELECT state, attempts FROM automatic_memory_jobs WHERE account_id = $1 AND message_id = $2',
            [accountId, asset.automatic_source_message_id]);
          assert.deepEqual(rows, [{ state: 'COMPLETED', attempts: 1 }]);
          if (v3) v3Evidence = await verifyV3Voice(asset, context, pool);
        },
        verifySourceDeletion: v3 ? async (context) => {
          const { references: [deleted] } = await context.get(`/messages/${v3Evidence.revisedMessageId}/memory-references`);
          assert.equal(deleted.id, v3Evidence.revisedAssetId);
          assert.equal(deleted.reason, 'DELETED');
          assert.equal(deleted.display_text, undefined);
          const after = await recallVoiceMemory(context, false);
          assert.equal(after.message.text, '我没有可用的记忆。');
        } : undefined
      });
      console.log(JSON.stringify({ ...evidence, postgres_job_verified: true, provider_simulated: true,
        ...(v3Evidence ? { consolidation_ms: v3Evidence.consolidationMs, topic_verified: true, correction_verified: true } : {}) }));
    }
    assert.equal(counts.asr, 1);
    assert.equal(counts.nativeFrames, 152);
    rejectAsr = true;
    const phases = [];
    await assert.rejects(runProbe({ mode: 'ordinary', token: failureToken, base, onPhase: (phase) => phases.push(phase) }),
      { message: 'ASR_TRANSCRIPTION_FAILED' });
    assert.deepEqual(phases.slice(-2), ['VOICE_SETUP_COMPLETE', 'ORDINARY_AUDIO_FINALIZED']);
    assert.equal(counts.asr, 2, 'one ASR attempt for each ordinary call');
    const { rows } = await pool.query(`SELECT
      (SELECT count(*)::int FROM conversations WHERE account_id = $1 AND deleted_at IS NOT NULL) AS deleted_conversations,
      (SELECT count(*)::int FROM automatic_memory_jobs WHERE account_id = $1) AS memory_jobs,
      (SELECT count(*)::int FROM relationship_assets WHERE account_id = $1) AS memory_assets`, [failureAccountId]);
    assert.deepEqual(rows, [{ deleted_conversations: 1, memory_jobs: 0, memory_assets: 0 }]);
    console.log(JSON.stringify({ simulated_failure: 'ASR_TRANSCRIPTION_FAILED', phases, cleanup_verified: true, external_calls: 0 }));
    console.log(JSON.stringify({ rehearsed_modes: 2, asr_wav_matches: true, native_frames_verified: counts.nativeFrames, external_calls: 0 }));
  } finally {
    try { if (stopWorker) await stopWorker(); }
    finally {
      server.closeAllConnections();
      if (server.listening) await new Promise((resolve) => server.close(resolve));
      await pool.end();
    }
  }
}

main().catch((error) => { console.error(error.stack); process.exitCode = 1; });
