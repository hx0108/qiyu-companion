'use strict';

const { createRequire } = require('node:module');
const api = createRequire('/app/apps/api/package.json');
const { Pool } = api('pg');
const { createApp } = api('./src/app');
const { PostgresStore } = api('./src/persistence/postgres-store');
const { createEmailSessionReader } = api('./src/production/email-session-reader');
const { companionPolicy } = require('./companion-policy');
const { createQwenReplyGenerator, createQwenStreamingReplyGenerator } = api('./src/providers/qwen-adapter');
const { createTencentTextModeratorFromEnvironment } = api('./src/providers/tencent-moderation-adapter');
const { createVolcengineRealtimeAdapterFromEnvironment } = api('./src/providers/volcengine-realtime-adapter');
const { CALL_MAX_DURATION_MS } = api('./src/domain/call-session');

async function main() {
  const env = process.env;
  for (const name of ['QWEN_API_KEY','TENCENT_SECRET_ID','TENCENT_SECRET_KEY','TENCENT_TEXT_MODERATION_BIZ_TYPE','VOLCENGINE_REALTIME_API_KEY']) {
    if (!env[name]?.trim()) throw Error('Missing service binding: ' + name);
  }
  const model = { QIYU_LLM_PROVIDER:'qwen', QWEN_API_KEY:env.QWEN_API_KEY, QWEN_BASE_URL:'https://dashscope.aliyuncs.com/compatible-mode/v1' };
  const replyGenerator = createQwenReplyGenerator(model);
  const streamingReplyGenerator = createQwenStreamingReplyGenerator(model);
  const moderate = createTencentTextModeratorFromEnvironment({...env,QIYU_TEXT_MODERATION_PROVIDER:'tencent'});
  const realtimeProvider = createVolcengineRealtimeAdapterFromEnvironment(env, {maxSessionMs:CALL_MAX_DURATION_MS});
  if (!replyGenerator || !streamingReplyGenerator || !moderate || !realtimeProvider) throw Error('Missing real service adapter');
  const textModerator = Object.assign(input => moderate({...input,accountId:require('node:crypto').randomUUID()}),moderate);
  function connect(connectionString) {
    const url = new URL(connectionString);
    url.pathname = '/qiyu_email_pilot_20261127';
    return new Pool({connectionString:url.href,max:8,connectionTimeoutMillis:5000,statement_timeout:15000});
  }
  const pool = connect(env.QIYU_BUSINESS_DATABASE_URL);
  const readerPool = connect(env.QIYU_EMAIL_READER_DATABASE_URL);
  const reader = await createEmailSessionReader(readerPool);
  const client = await pool.connect();
  try {
    await client.query('BEGIN READ ONLY');
    await client.query('SET LOCAL ROLE qiyu_app');
    if (!(await client.query('SELECT app.email_business_role_ready() AS ready')).rows[0].ready) throw Error('Business role unavailable');
  } finally { try { await client.query('ROLLBACK'); } finally { client.release(); } }
  const imageStore = env.QIYU_EMAIL_IMAGE_MESSAGES === "enabled" ? api("./src/media/tencent-cos-private-image-store").createTencentCosPrivateImageStoreFromEnvironment(env, {emailUploads:true}) : null;
  if (env.QIYU_EMAIL_IMAGE_MESSAGES === "enabled" && !imageStore) throw Error("Missing email image storage");
  const server = createApp({imageStore,store:new PostgresStore({pool}),emailSessionReader:reader,publicRequestPolicy:request => companionPolicy(request) || Boolean(imageStore && request.method === "DELETE" && /^\/api\/v1\/context-images\/[0-9a-f-]{36}$/.test(request.pathname)),publicProfile:'email-companion',
    replyGenerator,streamingReplyGenerator,textModerator,realtimeProvider,realtimeCallEnabled:true,summaryEnabled:false,
    featureFlags:{LLM_CHAT:true,TEXT_MODERATION:true}});
  server.listen(3000,'0.0.0.0');
  process.once('SIGTERM',()=>server.close(()=>Promise.all([pool.end(),readerPool.end()])));
}
main().catch(error=>{console.error('Email business startup failed:',error.code || error.name);process.exit(1);});
