'use strict';

const { Pool } = require('pg');
const { PostgresStore } = require('../persistence/postgres-store');
const { createEmailSessionReader } = require('./email-session-reader');
const { assertRuntimeConfiguration } = require('./startup');
const { createQwenReplyGenerator, createQwenStreamingReplyGenerator } = require('../providers/qwen-adapter');
const { createTencentTextModeratorFromEnvironment } = require('../providers/tencent-moderation-adapter');
const { createVolcengineRealtimeAdapterFromEnvironment } = require('../providers/volcengine-realtime-adapter');
const { CALL_MAX_DURATION_MS } = require('../domain/call-session');
const { createApp } = require('../app');

// Static files must also be present in the application's exact static-file map.
const grantPolicy = require('./chat-provider-grant');
const reads = new Set([
  'trial-access', 'notifications', 'required-notices', 'age/status', 'characters', 'conversations',
  'memory-candidates', 'relationship-assets', 'timeline', 'trial-feedback', 'subscription/catalog', 'subscriptions/current', 'entitlements'
]);
const writes = new Set([
  'chat-provider-grants', 'chat-provider-grants/revoke', 'age/declarations', 'age/appeals', 'characters', 'conversations', 'subscription-trials', 'interaction-activity/heartbeat'
]);
function emailBusinessPolicy({ method, pathname, staticFile }) {
  if (method === 'GET' && (staticFile || pathname === '/health')) return true;
  const prefix = '/api/v1/';
  if (!pathname.startsWith(prefix)) return false;
  const route = pathname.slice(prefix.length);
  if (method === 'GET') return reads.has(route) || /^realtime-calls\/rt_[\w-]+\/stream$/.test(route) ||
    /^(?:characters\/[\w-]+\/(?:world-state|reference-images)|conversations\/[\w-]+\/messages|conversation-streams\/[\w-]+)$/.test(route);
  if (method === 'POST') return writes.has(route) || /^realtime-calls\/rt_[\w-]+\/end$/.test(route) ||
    /^(?:required-notices\/[\w-]+\/displayed|conversations\/[\w-]+\/(?:messages|resume|pause|realtime-calls))$/.test(route);
  return false;
}

async function assertBusinessRole(pool) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE qiyu_app');
    const result = await client.query('SELECT app.email_business_role_ready() AS ready');
    if (result.rows[0]?.ready !== true) throw new Error('Restricted business database login is required');
  } finally {
    try { await client.query('ROLLBACK'); } finally { client.release(); }
  }
}

function createProductionChat(environment, fetchImpl, checkGrant, claimGrant) {
  const runtime = assertRuntimeConfiguration(environment, { protectedEmailChat: true });
  const enabled = Object.entries(runtime.featureFlags).filter(([, on]) => on).map(([name]) => name).sort();
  if (runtime.mode !== 'production' || enabled.join(',') !== 'LLM_CHAT,TEXT_MODERATION' ||
      runtime.providerBindings.LLM !== 'deepseek' || runtime.providerBindings.TEXT_MODERATION !== 'tencent') {
    throw new Error('The approved DeepSeek and Tencent text moderation bindings are required');
  }
  if (environment.QWEN_BASE_URL !== 'https://api.deepseek.com' || !environment.TENCENT_TEXT_MODERATION_BIZ_TYPE) {
    throw new Error('DeepSeek endpoint and Tencent text policy are required');
  }
  const training = JSON.parse(environment.QIYU_PROVIDER_CONFIG_JSON).providers.find(row => row.id === 'deepseek').capabilities.LLM.dataPolicy.trainingUse;
  const modelFetch = training ? grantPolicy.guardedFetch(fetchImpl, checkGrant, environment.QWEN_MODEL) : fetchImpl;
  const sync = createQwenReplyGenerator(environment, { fetchImpl: modelFetch });
  const stream = createQwenStreamingReplyGenerator(environment, { fetchImpl: modelFetch });
  const tencent = createTencentTextModeratorFromEnvironment(environment, { fetchImpl });
  const textModerator = tencent && Object.assign(async input => {
    const grant = grantPolicy.context.getStore();
    if (grant) await checkGrant(grant);
    return tencent({ ...input, accountId: require('node:crypto').randomUUID() });
  }, tencent);
  if (!sync || !stream || !textModerator) throw new Error('Real text adapters are required');
  const records = JSON.parse(environment.QIYU_PROVIDER_CONFIG_JSON).providers;
  const record = (id, capability) => records.find(row => row.id === id).capabilities[capability];
  const moderation = record('tencent', 'TEXT_MODERATION');
  if (record('deepseek', 'LLM').version !== sync.modelVersion ||
      moderation.version !== textModerator.modelVersion || moderation.region !== environment.TENCENT_REGION ||
      (environment.QWEN_MODEL && environment.QWEN_MODEL !== sync.modelVersion)) {
    throw new Error('Provider approval must match the configured model, moderation version and region');
  }
  // The shared protocol adapter also serves Qwen in development; keep production attribution accurate.
  const label = reply => ({
    ...reply, provider: reply.ai_generated ? 'deepseek' : 'deepseek-schema-fallback',
    disclaimer: reply.ai_generated ? '这是由 DeepSeek 生成的 AI 内容。' : '本次未能生成有效的 AI 回复。'
  });
  let privateSync, privateStream;
  if (environment.QIYU_BAILIAN_API_KEY) {
    const config = JSON.parse(environment.QIYU_PROVIDER_CONFIG_JSON);
    config.providerBindings.LLM = 'qwen';
    assertRuntimeConfiguration({ ...environment, QIYU_PROVIDER_CONFIG_JSON: JSON.stringify(config) });
    const privateEnv = { QIYU_LLM_PROVIDER:'qwen', QWEN_API_KEY:environment.QIYU_BAILIAN_API_KEY,
      QWEN_BASE_URL:'https://dashscope.aliyuncs.com/compatible-mode/v1' };
    const privateFetch = async (url, init) => {
      const grant = grantPolicy.context.getStore();
      if (grant?.notice !== grantPolicy.privateVersion || url !== privateEnv.QWEN_BASE_URL + '/chat/completions') {
        throw Error('Private text destination or grant mismatch');
      }
      await checkGrant(grant);
      return fetchImpl(url, { ...init, redirect:'error' });
    };
    privateSync = createQwenReplyGenerator(privateEnv, {fetchImpl:privateFetch});
    privateStream = createQwenStreamingReplyGenerator(privateEnv, {fetchImpl:privateFetch});
    if (!training || !privateSync || !privateStream || record('qwen','LLM').version !== privateSync.modelVersion) {
      throw Error('Private text binding requires the approved Bailian model and per-send grants');
    }
  }
  const usePrivate = () => grantPolicy.context.getStore()?.notice === grantPolicy.privateVersion;
  const replyGenerator = async (...args) => usePrivate() ? privateSync(...args) : label(await sync(...args));
  Object.assign(replyGenerator, { training, privateEnabled:Boolean(privateSync), claimGrant, provider: 'deepseek', modelVersion: sync.modelVersion, promptVersion: sync.promptVersion });
  return { replyGenerator, streamingReplyGenerator: { generateStream: async (...args) => usePrivate() ? privateStream.generateStream(...args) : label(await stream.generateStream(...args)) },
    textModerator, featureFlags: runtime.featureFlags };
}

async function createProductionEmailBusiness({ pool, readerPool, grantPool = pool, environment = process.env, fetchImpl = globalThis.fetch }) {
  const runGrantQuery = async (binding, operation) => {
    const client = await grantPool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE qiyu_app');
      await client.query("SELECT set_config('app.account_id',$1,true)", [binding.account]);
      await operation(client, binding);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  };
  const adapters = createProductionChat(environment, fetchImpl,
    binding => runGrantQuery(binding, grantPolicy.verify), binding => runGrantQuery(binding, grantPolicy.claim));
  const realtimeCallEnabled = environment.QIYU_REALTIME_CALL_ENABLED === '1';
  const realtimeProvider = realtimeCallEnabled && createVolcengineRealtimeAdapterFromEnvironment(environment, { maxSessionMs: CALL_MAX_DURATION_MS });
  if (realtimeCallEnabled && !realtimeProvider) throw new Error('Realtime voice credentials required');
  await assertBusinessRole(pool);
  const emailSessionReader = await createEmailSessionReader(readerPool);
  return createApp({ store: new PostgresStore({ pool }), emailSessionReader, publicRequestPolicy: emailBusinessPolicy,
    summaryEnabled: false, realtimeProvider, realtimeCallEnabled, ...adapters });
}

async function start() {
  const env = process.env;
  if (!env.QIYU_BUSINESS_DATABASE_URL || !env.QIYU_EMAIL_READER_DATABASE_URL) throw new Error('Database credentials required');
  const port = Number(env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid service port');
  const connect = connectionString => {
    const pool = new Pool({ connectionString, connectionTimeoutMillis: 5000, statement_timeout: 15000 });
    pool.on('error', () => console.error('Idle business database connection failed'));
    return pool;
  };
  const pool = connect(env.QIYU_BUSINESS_DATABASE_URL);
  const readerPool = connect(env.QIYU_EMAIL_READER_DATABASE_URL);
  const grantPool = connect(env.QIYU_BUSINESS_DATABASE_URL);
  const cleanup = () => Promise.all([pool.end(), readerPool.end(), grantPool.end()]);
  try {
    const server = await createProductionEmailBusiness({ pool, readerPool, grantPool });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, env.HOST || '127.0.0.1', resolve);
    });
    const close = () => server.close(() => cleanup().catch(() => { process.exitCode = 1; }));
    process.once('SIGTERM', close);
    process.once('SIGINT', close);
  } catch (error) {
    await cleanup();
    throw error;
  }
}
if (require.main === module) start().catch(() => {
  console.error('Production email business startup failed. Check provider approvals, database roles and migrations.');
  process.exitCode = 1;
});
module.exports = { createProductionEmailBusiness, emailBusinessPolicy };
