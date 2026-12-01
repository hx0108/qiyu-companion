'use strict';

const { createApp, callAudioRegistry, reapExpiredVoiceCalls, idempotent, executeRoomMessage } = require('./app');
const { assertRuntimeConfiguration, assertLocalSyntheticRuntimeAllowed } = require('./production/startup');
const { createPersistenceFromEnvironment } = require('./persistence/composition');
const { createQwenConversationSummaryGenerator, createQwenEmbeddingProvider, createQwenEmotionJudge, createQwenLifeEventExtractor, createQwenFollowupComposer, createQwenReplyGenerator, createQwenSkillDistiller, createQwenStreamingReplyGenerator } = require('./providers/qwen-adapter');
const { createTencentImageModeratorFromEnvironment, createTencentTextModeratorFromEnvironment } = require('./providers/tencent-moderation-adapter');
const { createVolcengineRealtimeAdapterFromEnvironment } = require('./providers/volcengine-realtime-adapter');
const { createTencentAsrTranscriberFromEnvironment } = require('./providers/tencent-asr-adapter');
const { createTencentTtsGeneratorFromEnvironment } = require('./providers/tencent-tts-adapter');
const { createTencentHunyuanImageGeneratorFromEnvironment } = require('./providers/tencent-hunyuan-image-adapter');
const { createTencentSmsSenderFromEnvironment } = require('./providers/tencent-sms-adapter');
const { createTencentCosPrivateImageStoreFromEnvironment } = require('./media/tencent-cos-private-image-store');
const { createTencentCosPrivateMediaStoreFromEnvironment } = require('./media/tencent-cos-private-media-store');
const { fetchTencentGeneratedImage } = require('./media/tencent-image-result-fetcher');
const { assertImagePipelineConfiguration } = require('./production/image-pipeline-config');
const { MediaEntitlementService } = require('./domain/media-entitlement-service');
const { startRetentionWorker } = require('./domain/retention-worker');
const { startConversationSummaryWorker } = require('./domain/conversation-summary-worker');
const { startLifeEventExtractionWorker } = require('./domain/life-event-extraction-worker');
const { startFollowupWorker } = require('./domain/followup-worker');
const { startAssetEmbeddingWorker } = require('./domain/asset-embedding-worker');
const { startAccountDeletionCleanupWorker } = require('./domain/deletion-orchestration');
const { DEV_FLAG_NAMES, parseDevFlags } = require('./development/dev-flags');

const port = Number(process.env.PORT || 3000);
// Keep direct development launches local-only, while container deployments
// can explicitly bind their published API port to the container interface.
const host = process.env.HOST || '127.0.0.1';
const runtime = assertLocalSyntheticRuntimeAllowed(assertRuntimeConfiguration(process.env));
const store = createPersistenceFromEnvironment(process.env);
const emailAuthEnabled = process.env.QIYU_TRIAL_AUTH === 'email';
if (emailAuthEnabled && (process.env.QIYU_PERSISTENCE !== 'postgres' || !/^[a-f0-9]{64}$/i.test(process.env.QIYU_EMAIL_AUTH_KEY || ''))) {
  throw new Error('Email login requires persistent PostgreSQL and QIYU_EMAIL_AUTH_KEY');
}
const emailDelivery = emailAuthEnabled ? require('./providers/email-otp-delivery').createEmailOtpDelivery() : null;
const replyGenerator = createQwenReplyGenerator(process.env) || undefined;
// 真流式生成器（技术设计 7.5）：请求 body.stream:true 且已配置 Qwen 时启用。
const streamingReplyGenerator = createQwenStreamingReplyGenerator(process.env) || null;
const summaryGenerator = createQwenConversationSummaryGenerator(process.env) || undefined;
// P1 语音情绪判断：仅 Qwen 配置时启用；失败/非法输出由 createTtsJob 回退世界状态。
const emotionJudge = createQwenEmotionJudge(process.env) || null;
// 高光沉淀提炼器（方向二）：仅 Qwen 配置时启用；失败回退确定性模式文案。
const skillDistiller = createQwenSkillDistiller(process.env) || null;
// 语义向量（P1-4）：Qwen 配置时索引与查询同源；未配置回退确定性开发嵌入。
const usesDeepSeek = process.env.QWEN_BASE_URL === 'https://api.deepseek.com';
const embeddingProvider = usesDeepSeek ? null : createQwenEmbeddingProvider(process.env) || null;
// 真实短信通道（P2-10）：QIYU_SMS_PROVIDER=tencent 时验证码真实发送（随机 6 位）；
// 未配置回退开发固定码并如实标注。
const smsSender = createTencentSmsSenderFromEnvironment(process.env) || null;
const textModerator = createTencentTextModeratorFromEnvironment(process.env) || undefined;
const roomProvider = require('./providers/qwen-room-provider').createQwenRoomProvider(process.env,{moderateText:textModerator});
const interactionProviders = require('./providers/qwen-interaction-provider').createQwenInteractionProviders(process.env,{moderateText:textModerator});
const asrTranscriber = createTencentAsrTranscriberFromEnvironment(process.env) || undefined;
const ttsGenerator = createTencentTtsGeneratorFromEnvironment(process.env) || undefined;
require('./providers/room-media-budget-gate').assertRoomMediaBudgetReady(process.env);
const roomMediaRuntime = require('./providers/room-media-runtime').createRoomMediaRuntime(process.env,{asrTranscriber,ttsGenerator,roomProvider,textModerator});
const realtimeProvider = createVolcengineRealtimeAdapterFromEnvironment(process.env, { maxSessionMs: require('./domain/call-session').CALL_MAX_DURATION_MS });
assertImagePipelineConfiguration(process.env);
const imageGenerator = createTencentHunyuanImageGeneratorFromEnvironment(process.env) || undefined;
const imageModerator = createTencentImageModeratorFromEnvironment(process.env) || undefined;
const imageStore = createTencentCosPrivateImageStoreFromEnvironment(process.env) || undefined;
const mediaStore = createTencentCosPrivateMediaStoreFromEnvironment(process.env) || undefined;
const imageResultFetcher = imageGenerator ? fetchTencentGeneratedImage : undefined;
// 外层权益服务仅对进程内内存存储有效；Postgres 模式由 withAccountTransaction
// 在每个请求作用域 store 上挂载实例（请求级账本与订阅都在其中加载）。
const mediaEntitlementService = process.env.QIYU_PERSISTENCE === 'postgres' ? null : new MediaEntitlementService({ store });
// 六项能力开发开关：默认全关；QIYU_DEV_FLAGS/QIYU_DEV_FLAG_ACCOUNTS 控制开启与账户白名单。
const devFlags = parseDevFlags(process.env);
const isolatedRoomInputHandler = require('./development/isolated-room-input').createIsolatedRoomInputHandler(process.env,{store,moderate:textModerator,idempotent,executeRoomMessage});
createApp({ isolatedRoomInputHandler, store, replyGenerator, streamingReplyGenerator, summaryGenerator, emotionJudge, skillDistiller, summaryEnabled: runtime.mode !== 'production' || runtime.featureFlags.CONVERSATION_SUMMARY_WRITE, textModerator, asrTranscriber, ttsGenerator, mediaStore, imageGenerator, imageModerator, imageStore, imageResultFetcher, imageEntitlementService: mediaEntitlementService, emailAuthEnabled, emailDelivery, trialAuthEnabled: emailAuthEnabled || process.env.QIYU_TRIAL_AUTH === 'invite', embeddingProvider, featureFlags: runtime.featureFlags, smsSender, voiceCallEnabled: process.env.QIYU_VOICE_CALL_ENABLED === '1', realtimeProvider, realtimeCallEnabled: process.env.QIYU_REALTIME_CALL_ENABLED === '1', devFlags, ...roomMediaRuntime, interactionProviders:{...interactionProviders,...(roomProvider?{room:roomProvider}:{})} }).listen(port, host, () => {
  console.log(`栖语 M1 本地合成 API 已监听 http://${host}:${port}`);
  console.log(`运行模式：${runtime.mode}；外部高风险能力默认关闭，必须经生产配置门禁启用。`);
  console.log(`持久化：${process.env.QIYU_PERSISTENCE || 'memory'}；模型：${usesDeepSeek ? 'deepseek-flash' : process.env.QIYU_LLM_PROVIDER === 'qwen' ? 'qwen' : 'mock'}。`);
  const enabledFlags = DEV_FLAG_NAMES.filter((name) => devFlags.enabled[name]);
  console.log(`六项能力开发开关：${enabledFlags.length ? enabledFlags.join('、') : '全部关闭'}${devFlags.accounts && devFlags.accounts.size ? `（仅白名单账户 ${[...devFlags.accounts].join('、')}）` : ''}。`);
  console.log(`生活事件提取：${devFlags.enabled.LIFE_EVENTS ? (lifeEventExtractor ? `已启动（${lifeEventExtractor.promptVersion}）` : '开关开启但未配置提取模型——任务将堆积等待 Worker') : '未开启'}。`);
  console.log(`跟进调度：${devFlags.enabled.FOLLOWUP_DISPATCH ? `已启动（措辞 ${followupComposer ? followupComposer.promptVersion : '模板回退——未配置模型'}）` : '未开启'}。`);
});

// 保留期主动清理：仅进程内内存存储可运行；Postgres 请求作用域存储需独立 Worker 部署。
if (process.env.QIYU_PERSISTENCE !== 'postgres') startRetentionWorker(store);
if (process.env.QIYU_PERSISTENCE !== 'postgres') startConversationSummaryWorker(store, summaryGenerator);
// 生活事件提取 Worker（六项能力 A1）：仅内存模式 + LIFE_EVENTS 开关开启 +
// 已配置提取模型时启动；PG 模式由 run-workers 在账户事务内 drain。
const lifeEventExtractor = devFlags.enabled.LIFE_EVENTS ? createQwenLifeEventExtractor(process.env) : null;
if (process.env.QIYU_PERSISTENCE !== 'postgres' && lifeEventExtractor) {
  startLifeEventExtractionWorker(store, lifeEventExtractor);
}
// 跟进调度 Worker（六项能力 A2）：仅内存模式 + FOLLOWUP_DISPATCH 开关开启时
// 启动；composer 未配置模型时为 null，措辞走固定模板回退（决策仍在域层）。
// PG 模式由 run-workers 的 postgres-followup-repository 承担同语义。
const followupComposer = devFlags.enabled.FOLLOWUP_DISPATCH ? createQwenFollowupComposer(process.env) : null;
if (process.env.QIYU_PERSISTENCE !== 'postgres' && devFlags.enabled.FOLLOWUP_DISPATCH) {
  startFollowupWorker(store, followupComposer);
}
// 资产向量 Worker：仅进程内内存存储可运行；Postgres 模式须独立 Worker 部署。
// Qwen 配置时用供应商语义向量（索引与查询同 model_version）；否则确定性开发嵌入。
if (process.env.QIYU_PERSISTENCE !== 'postgres') {
  startAssetEmbeddingWorker(store, embeddingProvider ? embeddingProvider.embed : undefined, embeddingProvider ? { modelVersion: embeddingProvider.modelVersion, expectedDimensions: embeddingProvider.dimensions } : {});
}
// 账户注销生产清理（P0 删除编排）：内存模式进程内执行；PG 模式由独立 Worker 部署。
if (process.env.QIYU_PERSISTENCE !== 'postgres') startAccountDeletionCleanupWorker(store, { mediaStore, imageStore });

// 通话兜底清扫：进程内音频缓冲按 TTL 丢弃（注册表是 API 进程本地状态，两种
// 持久化模式都要跑）；孤儿通话越限结清仅内存模式内嵌——PG 模式的请求作用域
// 存储不适合后台轮询，由 run-workers 进程在账户事务内承担。
setInterval(() => callAudioRegistry.sweepExpired(), 60_000).unref();
if (process.env.QIYU_PERSISTENCE !== 'postgres') {
  setInterval(() => {
    if ([...store.callSessions.values()].some((call) => call.state === 'ACTIVE')) {
      reapExpiredVoiceCalls(store, (accountId) => store.account(accountId), summaryGenerator);
    }
  }, 60_000).unref();
}
