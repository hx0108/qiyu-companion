'use strict';

const { createRequire } = require('node:module');
const api = createRequire('/app/apps/api/package.json');
const { Pool } = api('pg');
const { createApp } = api('./src/app');
const { PostgresStore } = api('./src/persistence/postgres-store');
const { createEmailSessionReader } = api('./src/production/email-session-reader');
const { requireEmailMemoryV41 } = api('./src/production/email-memory-v41-readiness');
const { companionPolicy } = require('./companion-policy');
const { emailReplyProviders } = api('./src/providers/email-reply-providers');
const { emailRoleCreation, requireEmailRoleSchema } = api('./src/role-creation/config');
const { createTencentTextModeratorFromEnvironment } = api('./src/providers/tencent-moderation-adapter');
const { createVolcengineRealtimeAdapterFromEnvironment } = api('./src/providers/volcengine-realtime-adapter');
const { CALL_MAX_DURATION_MS } = api('./src/domain/call-session');

async function main() {
  const env = process.env;
  if (env.QIYU_MEMORY_V41_MODE==='rollout' && !api('./src/domain/memory-v41-scope').rollout(env)) {
    throw Object.assign(Error('MEMORY_V41_POLICY_INVALID'),{code:'MEMORY_V41_POLICY_INVALID'});
  }
  for (const name of ['QWEN_API_KEY','TENCENT_SECRET_ID','TENCENT_SECRET_KEY','TENCENT_TEXT_MODERATION_BIZ_TYPE','VOLCENGINE_REALTIME_API_KEY']) {
    if (!env[name]?.trim()) throw Error('Missing service binding: ' + name);
  }
  const moderate = createTencentTextModeratorFromEnvironment({...env,QIYU_TEXT_MODERATION_PROVIDER:'tencent'});
  const realtimeProvider = createVolcengineRealtimeAdapterFromEnvironment(env, {maxSessionMs:CALL_MAX_DURATION_MS});
  if (!moderate || !realtimeProvider) throw Error('Missing real service adapter');
  const textModerator = Object.assign(input => moderate({...input,accountId:require('node:crypto').randomUUID()}),moderate);
  const roleCreation = emailRoleCreation(env,textModerator);
  const {replyGenerator,streamingReplyGenerator} = emailReplyProviders(env,roleCreation);
  if (!replyGenerator || !streamingReplyGenerator) throw Error('Missing real reply provider');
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
    await requireEmailRoleSchema(client,roleCreation);
    await requireEmailMemoryV41(client,env);
  } finally { try { await client.query('ROLLBACK'); } finally { client.release(); } }
  const imageStore = env.QIYU_EMAIL_IMAGE_MESSAGES === "enabled" ? api("./src/media/tencent-cos-private-image-store").createTencentCosPrivateImageStoreFromEnvironment(env, {emailUploads:true}) : null;
  if (env.QIYU_EMAIL_IMAGE_MESSAGES === "enabled" && !imageStore) throw Error("Missing email image storage");
  if (env.QIYU_CN_MEMBERSHIP_ENABLED==='true') await api('./src/domain/cn-membership').requireMonthSchema(pool,env);
  const cnMembership=env.QIYU_CN_MEMBERSHIP_ENABLED==='true'
    ? api('./src/production/cn-membership-http').configure(env) : null;
  // Keep the existing domestic theater when replacing its released entry point.
  const storyV2=env.QIYU_EMAIL_STORY_V2==='enabled'
    ? await api('./src/production/email-story-channel').createPublicStory(pool,env,globalThis.fetch) : null;
  const storyRoute=storyV2 && api('./src/production/email-story-policy').storyRoute;
  const server = createApp({storyV2,imageStore,cnMembership,store:new PostgresStore({pool,cnMembershipEnabled:Boolean(cnMembership)}),emailSessionReader:reader,publicRequestPolicy:request => (storyV2 && storyRoute(request)) || companionPolicy(request) || Boolean(imageStore && request.method === "DELETE" && /^\/api\/v1\/context-images\/[0-9a-f-]{36}$/.test(request.pathname)),publicProfile:'email-companion',
    replyGenerator,streamingReplyGenerator,textModerator,roleCreation,realtimeProvider,realtimeCallEnabled:true,summaryEnabled:false,
    featureFlags:{LLM_CHAT:true,TEXT_MODERATION:true}});
  server.listen(3000,'0.0.0.0');
  process.once('SIGTERM',()=>server.close(async()=>{try{await server.storyRuntime?.shutdown()}finally{await Promise.all([pool.end(),readerPool.end()])}}));
}
main().catch(error=>{console.error('Email business startup failed:',error.code || error.name);process.exit(1);});
