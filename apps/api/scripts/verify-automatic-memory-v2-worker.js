'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { Pool } = require('pg');
const { createApp } = require('../src/app');
const { PostgresStore } = require('../src/persistence/postgres-store');
const { PostgresRepository } = require('../src/persistence/postgres-repository');
const { runAutomaticMemoryBatch } = require('../src/domain/automatic-memory-v2');

const QUOTE = '我每月练习陶艺';
const STREAM_QUOTE = '我周末常去攀岩';
const HOBBY_PROMPT = '问问我的爱好';
const HOBBY_QUESTION = '你平时喜欢做什么？';
const YOGURT_PARAPHRASES = ['我喜欢吃无糖酸奶', '我偏爱无糖酸奶', '现在我不喜欢吃无糖酸奶'];
const SYNTHETIC = ['我很爱听爵士乐', '我偏爱爵士乐', '现在我不喜欢听爵士乐', '我计划二〇九六年二月二十九日参加考试', HOBBY_PROMPT, '陶艺', ...YOGURT_PARAPHRASES];

async function main() {
  const url = new URL(process.env.QIYU_PG_TEST_DATABASE_URL || '');
  assert.ok(url.hostname === '127.0.0.1' && url.pathname.startsWith('/qiyu_auto_'), 'require disposable local database');
  let pool = new Pool({ connectionString: url.toString() });
  const accountId = randomUUID();
  const token = randomUUID();
  const env = {
    ...process.env,
    QIYU_AUTOMATIC_MEMORY_V2: 'active',
    QIYU_AUTOMATIC_MEMORY_V2_ACCOUNTS: accountId,
    QIYU_AUTOMATIC_MEMORY_V2_PERCENT: '0',
    DATABASE_URL: url.toString(),
    QIYU_PERSISTENCE: 'postgres',
    QIYU_LLM_PROVIDER: 'qwen',
    QWEN_API_KEY: 'synthetic-only',
    QWEN_BASE_URL: 'https://synthetic.invalid/compatible-mode/v1'
  };
  process.env.QIYU_AUTOMATIC_MEMORY_V2 = env.QIYU_AUTOMATIC_MEMORY_V2;
  process.env.QIYU_AUTOMATIC_MEMORY_V2_ACCOUNTS = accountId;
  const real = process.argv.includes('--real-qwen-via-ssh');
  const streamRestart = process.argv.includes('--stream-restart-via-ssh');
  assert.ok(!(real && streamRestart), 'choose one real Qwen probe');
  let store = new PostgresStore({ pool });
  const contexts = new Map();
  const reply = (text, context) => {
    if (streamRestart) contexts.set(text, context);
    return { reply_text: real && text === HOBBY_PROMPT ? HOBBY_QUESTION : '好的。', provider: 'mock', model_version: 'mock', ai_generated: true };
  };
  const makeServer = () => createApp({
    store, summaryEnabled: false, trialAuthEnabled: !(real || streamRestart),
    trialAuth: { resolveAccessToken: async (candidate) => candidate === token ? accountId : null },
    replyGenerator: async (text, context) => reply(text, context),
    streamingReplyGenerator: streamRestart ? { async generateStream(text, context, onFragment) {
      const result = reply(text, context);
      await onFragment(result.reply_text);
      return result;
    } } : null
  });
  let server = makeServer();
  const listen = () => new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const stop = () => new Promise((resolve) => server.close(resolve));
  try {
    const client = await pool.connect();
    const repo = new PostgresRepository(client);
    try {
      await repo.beginAccountScope(accountId);
      await repo.seedDevelopmentAccount(accountId, randomUUID());
      await repo.commit();
    } catch (error) {
      await repo.rollback();
      throw error;
    } finally { client.release(); }
    await listen();
    const fetchLocal = (route, body, method) => {
      assert.ok(route.startsWith('/api/v1/'));
      return fetch(`http://127.0.0.1:${server.address().port}` + route, {
        method, redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'idempotency-key': randomUUID() },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
    };
    const request = async (route, body, method = body === undefined ? 'GET' : 'POST') => {
      const response = await fetchLocal('/api/v1' + route, body, method);
      const payload = await response.json();
      assert.ok(response.ok, payload.error?.code || `HTTP_${response.status}`);
      return payload;
    };
    const { notices: [notice] } = await request('/required-notices');
    await request(`/required-notices/${notice.notice_id}/displayed`, { notice_version: notice.notice_version });
    await request('/age/declarations', { date_of_birth: '1990-01-01', confirmed_18_plus: true });
    const { character } = await request('/characters', { name: 'Worker 验收角色' });
    const { conversation } = await request('/conversations', { character_id: character.character_id });
    if (streamRestart) {
      await verifyStreamingRestart({
        store, pool, accountId, character, conversation, request, fetchLocal, contexts,
        restart: async () => {
          await stop();
          await pool.end();
          pool = new Pool({ connectionString: url.toString() });
          store = new PostgresStore({ pool });
          server = makeServer();
          await listen();
        }
      });
      return;
    }
    if (real) {
      await verifyRealQwen({ pool, store, accountId, conversation, request });
      return;
    }
    const { user_message: source } = await request(`/conversations/${conversation.conversation_id}/messages`, { content: { text: QUOTE } });
    const program = `
      global.fetch = async (_url, options) => {
        let data;
        try { data = JSON.parse(JSON.parse(options.body).messages.at(-1).content); } catch {}
        const quote = ${JSON.stringify(QUOTE)};
        if (data?.current_message !== quote) return new Response('', { status: 503 });
        return Response.json({ id: 'mock-worker', model: 'mock-worker', usage: { prompt_tokens: 8, completion_tokens: 8 },
          choices: [{ message: { content: JSON.stringify({ candidates: [{ category: 'interest', subject: 'self', assertion: 'explicit', quote, topic: '陶艺' }] }) } }] });
      };
      process.argv.push('worker-entry', '--once');
      require(${JSON.stringify(require.resolve('./run-workers'))});
    `;
    const child = spawn(process.execPath, ['-e', program], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.pipe(process.stdout);
    child.stderr.pipe(process.stderr);
    const timeout = setTimeout(() => child.kill(), 20000);
    try {
      const result = await new Promise((resolve, reject) => {
        child.once('exit', (code, signal) => resolve({ code, signal }));
        child.once('error', reject);
      });
      assert.deepEqual(result, { code: 0, signal: null }, 'worker must exit cleanly');
    } finally { clearTimeout(timeout); }
    const { rows: [job] } = await pool.query('SELECT state FROM automatic_memory_jobs WHERE message_id = $1', [source.message_id]);
    const { assets } = await request('/relationship-assets');
    assert.equal(job?.state, 'COMPLETED');
    assert.ok(assets.some((asset) => asset.automatic_policy_version === 'v2' && asset.automatic_source_message_id === source.message_id));
    console.log(JSON.stringify({ worker_entrypoint: true, clean_exit: true, v2_asset_persisted: true, external_calls: 0 }));
  } finally {
    if (server.listening) await stop();
    await pool.end();
  }
}

async function verifyStreamingRestart({ store, pool, accountId, character, conversation, request, fetchLocal, contexts, restart }) {
  const original = `/conversations/${conversation.conversation_id}`;
  assert.equal((await request('/privacy/automatic-memory')).enabled, true);
  const sent = await request(original + '/messages', { content: { text: STREAM_QUOTE }, stream: true });
  assert.equal(sent.stream.mode, 'live');
  const sourceId = sent.user_message.message_id;
  const stream = await fetchLocal(sent.stream.stream_url, undefined, 'GET');
  assert.equal(stream.status, 200);
  assert.match(await stream.text(), /^event: message.completed$/m);

  let providerResult;
  let attempted = false;
  const completed = await runAutomaticMemoryBatch({ store, accountId, mode: 'active', async extract(text, context) {
    assert.equal(text, STREAM_QUOTE);
    assert.deepEqual(context, []);
    assert.equal(attempted, false, 'probe must not retry extraction');
    attempted = true;
    providerResult = await invokeRemoteQwen({ text, context, source: readFileSync(require.resolve('../src/providers/qwen-adapter')).toString('base64') });
    return providerResult;
  } });
  assert.deepEqual(completed, ['COMPLETED']);
  const { rows } = await pool.query('SELECT state, attempts FROM automatic_memory_jobs WHERE message_id = $1', [sourceId]);
  assert.deepEqual(rows, [{ state: 'COMPLETED', attempts: 1 }]);
  const { assets } = await request('/relationship-assets');
  const asset = assets.find(({ automatic_source_message_id }) => automatic_source_message_id === sourceId);
  assert.equal(asset?.automatic_policy_version, 'v2');

  await restart();
  assert.equal((await request('/privacy/automatic-memory')).enabled, true);
  const persisted = (await request('/relationship-assets')).assets.find(({ asset_id }) => asset_id === asset.asset_id);
  assert.equal(persisted?.automatic_source_message_id, sourceId);
  const { conversation: next } = await request('/conversations', { character_id: character.character_id });
  const prompt = '周末有什么可以聊的';
  const afterDelete = '今天聊点什么';
  await request(`/conversations/${next.conversation_id}/messages`, { content: { text: prompt } });
  assert.ok(contexts.get(prompt).automatic_assets.some(({ asset_id }) => asset_id === asset.asset_id));
  await request(original, undefined, 'DELETE');
  await request(`/conversations/${next.conversation_id}/messages`, { content: { text: afterDelete } });
  assert.ok(!contexts.get(afterDelete).automatic_assets.some(({ asset_id }) => asset_id === asset.asset_id));
  assert.ok(!(await request('/relationship-assets')).assets.some(({ asset_id }) => asset_id === asset.asset_id));
  console.log(JSON.stringify({ real_qwen: true, model_calls: 1, model: providerResult.modelVersion, latency_ms: providerResult.latencyMs,
    stream_completed: true, source_and_job_verified: true, api_and_pool_recreated: true, new_conversation_recalled: true,
    source_deletion_removed_from_recall: true, chat_reply_simulated: true }));
}

async function verifyRealQwen({ pool, store, accountId, conversation, request }) {
  const calls = [];
  const attempted = new Set();
  const route = `/conversations/${conversation.conversation_id}`;
  const source = readFileSync(require.resolve('../src/providers/qwen-adapter')).toString('base64');
  const extract = async (text, context) => {
    assert.ok(SYNTHETIC.includes(text), 'only fixed synthetic text may leave the test process');
    assert.ok(context.every((item) => item.actor === 'USER' ? SYNTHETIC.includes(item.text) :
      item.actor === 'ASSISTANT' && [HOBBY_QUESTION, '好的。'].includes(item.text)), 'unexpected synthetic context');
    if (attempted.has(text)) throw new Error('SYNTHETIC_PROBE_RETRY_DISABLED');
    attempted.add(text);
    const result = await invokeRemoteQwen({ text, context, source });
    calls.push({ model: result.modelVersion, latencyMs: result.latencyMs });
    return result;
  };
  const sources = [];
  try {
    assert.equal((await request('/privacy/automatic-memory')).enabled, true);
    for (const text of SYNTHETIC) {
      const sent = await request(route + '/messages', { content: { text } });
      sources.push(sent);
    }
    for (let batch = 0; batch < SYNTHETIC.length / 3; batch += 1) {
      assert.deepEqual(await runAutomaticMemoryBatch({ store, accountId, mode: 'active', extract }), Array(3).fill('COMPLETED'));
    }
    const { assets } = await request('/relationship-assets');
    const jazz = assets.filter((asset) => asset.value.fact_key === 'v2:preference:爵士乐');
    assert.equal(jazz.length, 1);
    assert.equal(jazz[0].value.fact_value, 'dislike');
    assert.equal(jazz[0].automatic_source_message_id, sources[2].user_message.message_id);
    const { rows: prior } = await pool.query(`SELECT state, superseded_by FROM relationship_assets
      WHERE account_id = $1 AND value_json->>'fact_key' = 'v2:preference:爵士乐' AND state = 'SUPERSEDED'`, [accountId]);
    assert.equal(prior.length, 1, 'equivalent paraphrases should not produce an additional version');
    assert.equal(prior[0].superseded_by, jazz[0].asset_id);
    const dated = assets.find((asset) => asset.automatic_source_message_id === sources[3].user_message.message_id);
    assert.equal(dated?.valid_until, '2096-03-01T00:00:00.000Z');
    const hobby = assets.find((asset) => asset.value.fact_key === 'v2:preference:陶艺');
    assert.equal(hobby?.automatic_source_message_id, sources[5].user_message.message_id);
    assert.equal(hobby.value.context_message_id, sources[4].assistant_message.message_id);
    const yogurt = assets.filter((asset) => asset.value.fact_key === 'v2:preference:无糖酸奶');
    assert.equal(yogurt.length, 1);
    assert.equal(yogurt[0].value.fact_value, 'dislike');
    assert.equal(yogurt[0].automatic_source_message_id, sources[8].user_message.message_id);
    const { rows: priorYogurt } = await pool.query(`SELECT superseded_by FROM relationship_assets
      WHERE account_id = $1 AND value_json->>'fact_key' = 'v2:preference:无糖酸奶' AND state = 'SUPERSEDED'`, [accountId]);
    assert.deepEqual(priorYogurt, [{ superseded_by: yogurt[0].asset_id }]);
    assert.equal(calls.length, SYNTHETIC.length);
  } finally {
    await request(route, undefined, 'DELETE');
  }
  assert.equal((await request('/relationship-assets')).assets.length, 0);
  console.log(JSON.stringify({ real_qwen: true, isolated_postgres: true, model_calls: calls.length,
    models: [...new Set(calls.map((item) => item.model))], latency_ms: calls.map((item) => item.latencyMs),
    paraphrase_deduplicated: true, ordered_revision: true, food_alias_revision: true, explicit_date: true,
    cross_turn_sources: true, source_delete_verified: true }));
}

function invokeRemoteQwen({ text, context, source }) {
  const program = `
    const { createRequire } = require('node:module');
    const adapter = { exports: {} };
    new Function('require','module','exports',Buffer.from(${JSON.stringify(source)},'base64').toString('utf8'))(
      createRequire('/app/apps/api/src/providers/qwen-adapter.js'), adapter, adapter.exports);
    (async()=>{
      const extract = adapter.exports.createQwenAutomaticMemoryExtractor();
      if (!extract) throw new Error('QWEN_NOT_CONFIGURED');
      const begin = performance.now();
      const result = await extract(${JSON.stringify(text)}, ${JSON.stringify(context)});
      console.log(JSON.stringify({ candidates: result.candidates, modelVersion: result.modelVersion,
        usage: result.usage, latencyMs: Math.round(performance.now() - begin) }));
    })().catch((error)=>{ console.error(error.code || error.name); process.exitCode=1; });
  `;
  return new Promise((resolve, reject) => {
    const child = spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', 'ai-repair',
      'sudo -n docker exec -i -w /app/apps/api qiyu-beta-worker node -'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '';
    let errorText = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { errorText += chunk; });
    child.stdin.on('error', () => {});
    const timeout = setTimeout(() => child.kill(), 12000);
    child.once('error', (error) => { clearTimeout(timeout); reject(error); });
    child.once('close', (code) => {
      clearTimeout(timeout);
      if (code !== 0) {
        const reason = errorText.trim();
        return reject(new Error(/^[A-Z0-9_]+$/.test(reason) ? reason : 'REMOTE_QWEN_FAILED'));
      }
      try { resolve(JSON.parse(output)); } catch (error) { reject(error); }
    });
    child.stdin.end(program);
  });
}

main().catch((error) => { console.error(error.code || error.message); process.exitCode = 1; });
