'use strict';
const { createApp, idempotent, executeRoomMessage } = require('../app');
const { PostgresStore } = require('../persistence/postgres-store');
const { createEmailSessionReader } = require('./email-session-reader');
const { requireEmailMemoryV41 } = require('./email-memory-v41-readiness');
const { createEmailInteractionProviders } = require('../providers/email-interaction-providers');
const { createTencentTextModeratorFromEnvironment } = require('../providers/tencent-moderation-adapter');
const { createEmailRoomMediaRuntime } = require('../providers/room-media-runtime');
const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const roomCallRead = new RegExp('^room-calls/'+uuid+'$','i');
const roomReplyReading = new RegExp('^rooms/'+uuid+'/messages/'+uuid+'/reading$','i');
const privateReplyRead = new RegExp('^messages/'+uuid+'/private-reading$','i');
const roomCallWrite = new RegExp('^(?:rooms/'+uuid+'/calls|room-calls/'+uuid+'/(?:interrupt|resume|end|lease|audio-turns|continue)|calls/'+uuid+'/played)$','i');

function emailInteractionPolicy({method, pathname}) {
  const prefix='/api/v1/';
  if (!pathname.startsWith(prefix)) return method==='GET' && pathname==='/health';
  const path=pathname.slice(prefix.length);
  if (path==='privacy/private-reading') return method==='GET' || method==='POST';
  if (method==='POST' && privateReplyRead.test(path)) return true;
  if (method==='POST' && roomReplyReading.test(path)) return true;
  if (method==='GET' && roomCallRead.test(path) || method==='POST' && roomCallWrite.test(path)) return true;
  if (method==='POST' && path==='rooms/voice-preference') return true;
  if (method==='GET' && /^activities(?:\/[\w-]+(?:\/messages)?)?$/.test(path)) return true;
  if (method==='POST' && /^activities(?:\/[\w-]+\/actions)?$/.test(path)) return true;
  if (method==='GET' && /^rooms(?:\/(?:catalog|[\w-]+)(?:\/events)?)?$/.test(path)) return true;
  if (method==='POST' && /^rooms(?:\/[\w-]+\/(?:messages|stop))?$/.test(path)) return true;
  if (method==='GET') return /^(?:journal-entries(?:\/(?:catalog|[\w-]+))?|journal-active-job|companion-jobs\/[\w-]+)$/.test(path);
  if (method==='POST') return path==='journal-entries' || /^companion-jobs\/[\w-]+\/cancel$/.test(path);
  return method==='PATCH' && /^journal-entries\/[\w-]+$/.test(path);
}

function emailUploadPolicy({method,pathname}) {
  if (method==='GET' && pathname==='/health') return true;
  const paths = method==='POST' ? ['conversations/'+uuid+'/(?:context-images|asr-jobs)','asr-jobs/'+uuid+'/confirm']
    : method==='GET' ? ['media-assets/'+uuid+'/content'] : [];
  return paths.some(path=>new RegExp('^/api/v1/'+path+'$','i').test(pathname));
}

async function requireInteractionMemory(pool,environment) {
  if (environment.QIYU_MEMORY_V41_MODE!=='rollout') return requireEmailMemoryV41(null,environment);
  if (!require('../domain/memory-v41-scope').rollout(environment)) {
    throw Object.assign(Error('MEMORY_V41_POLICY_INVALID'),{code:'MEMORY_V41_POLICY_INVALID'});
  }
  const client=await pool.connect();
  try {
    await client.query('BEGIN READ ONLY');
    await client.query('SET LOCAL ROLE qiyu_app');
    await requireEmailMemoryV41(client,environment);
  } finally { try { await client.query('ROLLBACK'); } finally { client.release(); } }
}

async function createEmailInteractionServer({pool, readerPool, environment=process.env, fetchImpl=globalThis.fetch}) {
  await requireInteractionMemory(pool,environment);
  if (environment.QIYU_CN_MEMBERSHIP_ENABLED==='true') await require('../domain/cn-membership').requireMonthSchema(pool,environment);
  const reader = await createEmailSessionReader(readerPool);
  if (environment.QIYU_EMAIL_UPLOADS==='enabled') {
    const imageStore=require('../media/tencent-cos-private-image-store').createTencentCosPrivateImageStoreFromEnvironment(environment,{emailUploads:true});
    const mediaStore=require('../media/tencent-cos-private-media-store').createTencentCosPrivateMediaStoreFromEnvironment(environment,{emailUploads:true});
    const imageModerator=require('../providers/tencent-moderation-adapter').createTencentImageModeratorFromEnvironment(environment,{fetchImpl});
    const asrTranscriber=require('../providers/tencent-asr-adapter').createTencentAsrTranscriberFromEnvironment(environment,{fetchImpl});
    if (!imageStore || !mediaStore || !imageModerator || !asrTranscriber) throw Error('EMAIL_UPLOAD_CONFIGURATION_INCOMPLETE');
    return createApp({store:new PostgresStore({pool,cnMembershipEnabled:environment.QIYU_CN_MEMBERSHIP_ENABLED==='true'}),emailSessionReader:reader,publicRequestPolicy:emailUploadPolicy,
      imageStore,mediaStore,imageModerator,asrTranscriber,summaryEnabled:false});
  }
  const moderateText = createTencentTextModeratorFromEnvironment({...environment,QIYU_TEXT_MODERATION_PROVIDER:'tencent'},{fetchImpl});
  const providers = createEmailInteractionProviders({bailianKey:environment.QIYU_BAILIAN_API_KEY,moderateText,fetchImpl});
  const media = createEmailRoomMediaRuntime(environment,{roomProvider:providers.room,textModerator:moderateText,fetchImpl});
  const store = new PostgresStore({pool,cnMembershipEnabled:environment.QIYU_CN_MEMBERSHIP_ENABLED==='true'});
  const privateMedia = require('../media/tencent-cos-private-media-store').createTencentCosPrivateMediaStoreFromEnvironment(environment,{emailPrivateReading:true});
  const reading = privateMedia ? {mediaStore:privateMedia,textModerator:moderateText,
    emailPrivateReading:require('./email-private-reading').createPrivateReading(environment)} : {};
  const emailRoomInputHandler = createEmailRoomInputHandler(store, moderateText);
  return createApp({store,emailRoomInputHandler,emailSessionReader:reader,publicRequestPolicy:emailInteractionPolicy,...media,...reading,
    emailActivityContent:require('../content/email-activity-content').emailActivityContent(),emailInteractionProviders:providers,summaryEnabled:false});
}
function createEmailRoomInputHandler(store, moderateText) {
  const {processRoomInputRequest} = require('../persistence/postgres-room-input-service');
  const {makeRoomInputRouteAdapter} = require('../domain/room-input-route-adapter');
  return async ({context,accountId,roomId,body}) => {
    const requestKey=context.req.headers['idempotency-key'];
    if (typeof requestKey !== 'string' || !requestKey.trim() || Array.from(requestKey).length>128) {
      throw Object.assign(Error('需要有效的请求标识'),{code:'IDEMPOTENCY_KEY_INVALID',status:400});
    }
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(roomId)) throw Object.assign(Error('房间不存在'),{code:'RESOURCE_NOT_FOUND',status:404});
    const authorizeGrant = async scoped => {
      const result=await scoped.client.query("SELECT 1 FROM companion_feature_access WHERE account_id=$1 AND feature='text' AND notice_version IN ('bailian-tencent-v1','bailian-kimi-tencent-v2') AND enabled",[accountId]);
      if (!result.rowCount) throw Object.assign(Error('请先开启文字功能。'),{code:'FEATURE_NOT_ENABLED',status:403});
    };
    const submit=makeRoomInputRouteAdapter({context,account:{account_id:accountId},roomId,body,requestKey,idempotent,executeRoomMessage});
    const result=await processRoomInputRequest({store,accountId,roomId,requestKey,body,authorizeReservation:authorizeGrant,authorizeReplay:authorizeGrant,
      moderate:({text})=>moderateText({text,accountId,direction:'INPUT'}),
      execute:async scoped=>{await authorizeGrant(scoped);return submit(scoped);}});
    if (result.blocked) throw Object.assign(Error('此消息未通过审核'),{code:'ROOM_INPUT_REJECTED',status:409});
    return result.safety ? {status:200,body:result} : result;
  };
}
module.exports={createEmailInteractionServer,emailInteractionPolicy};
async function start(environment=process.env) {
  const {Pool} = require('pg');
  const {QIYU_BUSINESS_DATABASE_URL, QIYU_EMAIL_READER_DATABASE_URL} = environment;
  if (!QIYU_BUSINESS_DATABASE_URL || !QIYU_EMAIL_READER_DATABASE_URL) throw Error('DATABASE_BINDINGS_REQUIRED');
  const pool=new Pool({connectionString:QIYU_BUSINESS_DATABASE_URL,max:8,connectionTimeoutMillis:5000,statement_timeout:15000});
  const readerPool=new Pool({connectionString:QIYU_EMAIL_READER_DATABASE_URL,max:3,connectionTimeoutMillis:5000,statement_timeout:15000});
  const cleanup=()=>Promise.all([pool.end(),readerPool.end()]);
  try {
    const server=await createEmailInteractionServer({pool,readerPool,environment});
    await new Promise((resolve,reject)=>{
      server.once('error',reject);
      server.listen(Number(environment.PORT || 3000),environment.HOST || '127.0.0.1',resolve);
    });
    const close=()=>server.close(()=>server.interactionRuntime.drain().finally(cleanup));
    process.once('SIGTERM',close);
    process.once('SIGINT',close);
  } catch(error) {
    await cleanup();
    throw error;
  }
}
if (require.main===module) start().catch(error=>{console.error('Email interaction startup failed',error.code || error.name);process.exitCode=1;});
