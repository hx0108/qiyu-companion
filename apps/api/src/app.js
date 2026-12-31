const {createShareGrantFromBody,listShareGrants,revokeShareGrantFromBody,validateCreateShareGrantBody}=require('./domain/companion-share-grant-api');
'use strict';
const { withinAssetWindow, nextTurnTime, retentionExpired, candidateExpired } = require('./domain/memory-validity');
const { compareMessages } = require('./domain/summary-sources');
const { isRoleRoute } = require('./role-creation/routes');
const emailArchive = require('./production/email-character-archive');
const { journalListOptions, journalListPage } = require('./domain/interaction-journal-list');
const { allocateCharacterSlot, characterCapacityForAccount } = require('./domain/character-capacity');
const { changeCharacterState } = require('./domain/character-lifecycle');
const { createActivity, actActivity, ownActivity, publicActivity, activityCatalog } = require('./domain/interaction-activity-api');
const { resolveCharacterScope } = require('./domain/character-scope');
const { journalSourceResolver, resolveJournalSources } = require('./domain/interaction-journal-sources');
const { readJournal, editJournal, saveJournal } = require('./domain/interaction-journal');
const { enqueueJournalJob, getJournalJob, cancelJournalJob } = require('./domain/interaction-journal-jobs');
const { createRoom, acceptRoomInput, stopRoom } = require('./domain/room-service');
const { roomContext } = require('./domain/room-context');
const { publicChainJob } = require('./domain/interaction-chain-jobs');
const { createInteractionRuntime } = require('./domain/interaction-runtime');
const { readRoomEvents } = require('./domain/room-events');
const { createRoomCallService } = require('./domain/room-call-service');
const { createRoomCallMediaCoordinator, commitPlayedRoomMedia } = require('./domain/room-call-media');
const { createRoomCallUsage, hasRoomSpeechMinutes } = require('./domain/room-call-usage');

const http = require('node:http');
const { randomUUID, createHash, createHmac, timingSafeEqual } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { generateReply, mockPlanProposer } = require('./domain/mock-adapter');
const { assessSafety, responseForExistingSafetyMode } = require('./domain/safety-policy');
const { assessModelOutputAuthority } = require('./domain/model-output-policy');
const { DevelopmentStore } = require('./domain/store');
const { LocalPrivateMediaStore } = require('./media/local-private-media-store');
const { applyRawInteractionRetention } = require('./domain/retention');
const { MAX_ASR_AUDIO_BYTES, VOICE_FORMATS } = require('./providers/tencent-asr-adapter');
const { DailyChatUsageError, commitDailyChatUsage, currentDailyChatUsage, estimateInputTokens, inputTokensFromProviderUsage, releaseDailyChatUsage, reserveDailyChatUsage } = require('./domain/daily-chat-usage');
const { SubscriptionLifecycle } = require('./domain/subscription-lifecycle');
const { MediaEntitlementService } = require('./domain/media-entitlement-service');
const cnUsage = require('./domain/cn-membership-usage');
const personaRelease = require('./domain/persona-release-service');
const { evaluateProactiveDispatch } = require('./domain/proactive-policy');
const { PROACTIVE_TEMPLATES } = require('./domain/proactive-templates');
const { AuthService } = require('./domain/auth-service');
const { MemoryTrialInviteAuth, TrialAuthError } = require('./domain/trial-invite-auth');
const { tagWithAigcMetadata, tagPngWithAigcMetadata, tagJpegWithAigcMetadata, AIGC_MARK_VERSION_AUDIO, AIGC_MARK_VERSION_IMAGE } = require('./media/aigc-metadata');
const { rankRelationshipAssets, lexicalPhrases } = require('./domain/relationship-recall');
const { recallSubject, selectThreadEvidence, fuseRankings, boundedAssets } = require('./domain/memory-v31-recall');
const memoryV41 = require('./domain/memory-v41-recall');
const v41Scope = require('./domain/memory-v41-scope');
const v41Write = require('./domain/memory-v41-write');
const v41Interactions = require('./domain/memory-v41-interactions');
const v41Controls = require('./domain/memory-v41-controls');
const { registerAccountDeletionTargets, registerDeletionTargets, completeDeletionTarget, failDeletionTarget, runAccountDeletionCleanup, deletionReceipt } = require('./domain/deletion-orchestration');
const { advanceImageJob, releaseImageEntitlement, assertImageCharacter } = require('./domain/image-job-advance');
const { recordOperationMetric, providerName, providerModelVersion, moderateTextWithMetric, moderateImageWithMetric } = require('./domain/operation-metrics');
const { observeReply } = require('./domain/chat-usage');
const { automaticAllowed, admitMemoryTurn, canExtract, completeMemoryTurn, startRejection, rejectionElapsed, rejectionStamp } = require('./domain/memory-turn');
const { normalizeFact, isFactBlocked, sameFact, isMemoryRefusal, applyMemoryFactControls, factRecallFilter, keepOriginalFact, isExplicitResave, normalizedFactValue, conflictingAssets, validFactSource, hasFactConflict } = require('./domain/memory-fact-controls');
const { eligibleLegacyCandidate, confirmOnce } = require('./domain/legacy-candidate-policy');
const { markEffectiveChatTurn } = require('./domain/effective-chat-turn');
const { resolveEmotion, emotionSpeedHint, isSupportedEmotionCategory, sanitizeTtsText, truncateForTts, mp3DurationSeconds } = require('./domain/tts-delivery');
const { invalidateSummaries, validSummary } = require('./domain/conversation-summary');
const { cancelConversationSummaryJobs, enqueueConversationSummary, replayConversationSummaryDeadLetter } = require('./domain/conversation-summary-worker');
const { DEVELOPMENT_EMBEDDING_MODEL_VERSION, cosineSimilarity, deterministicEmbedding, enqueueAssetEmbedding, invalidateAssetEmbedding, replayAssetEmbeddingDeadLetter, startAssetEmbeddingWorker } = require('./domain/asset-embedding-worker');
const { scheduleAccountNotifications } = require('./domain/notification-scheduler');
const { buildCostReport, parseRateCard } = require('./domain/cost-accounting');
const reviewerIdentity = require('./domain/reviewer-identity');
const { inspectContextImage } = require('./domain/context-image-policy');
const { guardPersonaReply, createPersonaStreamGuard, oocFallback } = require('./domain/persona-output-guard');
const { deriveEpisodeCandidate, eligibleEpisodeForRecall } = require('./domain/episode-memory');
const { explicitFact, deriveFactCandidate, unresolvedFactKeys, contextBridge } = require('./domain/memory-quality');
const { decideAutomaticMemory, automaticMemoryCandidate } = require('./domain/automatic-memory-policy');
const { enqueueLifeEventExtraction } = require('./domain/life-event-extraction-worker');
const { enqueueAutomaticMemory } = require('./domain/automatic-memory-v2');
const { confirmLifeEventFromCandidate, listLifeEvents, getLifeEvent, reviseLifeEvent, deleteLifeEvent, findLifeEvent, publicLifeEvent, lifeEventDisplayText } = require('./domain/life-event-service');
const { messageMemoryReferences, budgetMemoryRefs, replyMemoryRefs, recordRecallDelivery, createOutboundMemoryGuard, VERIFY_OUTBOUND, recordMessageMemoryRefs, blockedMemorySource } = require('./domain/memory-reference-service');
const { filterRevokedMessages } = require('./domain/memory-deletion');
const { privateSharedContext, assertPrivateSharedContext } = require('./domain/private-shared-context');
const { memoryV3ReadEnabled } = require('./domain/memory-v3-rollout');
const { validateFollowupGrantRequest } = require('./domain/followup-schema');
const { grantFollowup, revokeFollowup, listFollowupStatus, invalidateFollowupsOnRevision, publicFollowupGrant, publicFollowupJob, computeLocalDateInZone, claimDailySlot } = require('./domain/followup-service');
// 六项能力 A3：计划/卡片/审批（方案 §4.4-4.6）。plan-service 是
// companionPlans/Steps/artifactCards 投影唯一写者；action-gate 拥有动作白名单。
const { validatePlanDraftRequest, validateStepPatch, validateAcceptRequest } = require('./domain/plan-schema');
const { createPlanDraft, acceptPlan, pausePlan, resumePlan, cancelPlan, completePlan, patchPlanStep, listPlans, getPlan, findPlan: findCompanionPlan, planSteps, ensureArtifactCard, pausePlansOnEventCancellation, publicPlan, publicArtifactCard } = require('./domain/plan-service');
const { buildEventCard, buildReadingLogCard, buildPlanCard, renderCardMarkdown, validateCardActions } = require('./domain/artifact-card');
const { ACTION_TYPE_REGISTRY, canonicalParametersDigest, proposeAction, lapseIfExpired, approveAction, rejectAction, cancelAction, assertExecutable, recordTransparentAction, publicActionRequest } = require('./domain/action-gate');
const { composePlanProposal } = require('./domain/plan-composer');
const { assessMultimodalConsistency } = require('./domain/multimodal-consistency-gate');
const { safeDevFlags, parseDevFlags, devFlagEnabled } = require('./development/dev-flags');
const { CALL_AUDIO_MAX_TURN_BYTES, CallAudioBufferRegistry } = require('./domain/call-audio-buffer');
const { CallSessionError, TURN_TERMINAL_STATES, callTurns, createCall, createTurn, endCall, ensureCallWithinLimits, ownCall, ownTurn, publicCall, publicTurn, reapExpiredCalls, requireActiveCall, settleTurn, transitionTurn } = require('./domain/call-session');
const { CALL_AUDIO_MIME_TYPE, executeCallTurn, executeGreeting, previewGreeting, settleTurnSafely } = require('./domain/call-turn-engine');
const { RealtimeCallRegistry, REALTIME_MAX_DURATION_MS, providerSessionContext } = require('./domain/realtime-call');
const { bindRealtimeSources, bindCompletedPair, realtimeSourceRevision } = require('./domain/realtime-sources');
const chatGrant = require('./production/chat-provider-grant');
const { attachRealtimeMediaWebSocket } = require('./domain/realtime-media-websocket');

const TOKENS = new Map([
  ['dev-alice-token', 'acct_dev_alice'],
  ['dev-bob-token', 'acct_dev_bob']
]);
// 一次性 SSE 回放令牌：短 TTL、绑定账户与助手消息，进程级存储（不落库、不跨实例）。
const STREAM_TOKEN_TTL_MS = 30_000;
const streamTokens = new Map();
// 通话回合一次性 SSE 令牌与上行音频缓冲：与 streamTokens 同口径的进程级存储
// （单实例部署假设），令牌 TTL 30 秒、绑定账户与回合，未消费零副作用。
const CALL_TURN_STREAM_TOKEN_TTL_MS = 30_000;
const callTurnTokens = new Map();
const callAudioRegistry = new CallAudioBufferRegistry();
const SUBSCRIPTION_CATALOG = Object.freeze({
  currency: 'CNY', auto_renew_default: false, plans: [
    { sku: 'qiyu_public_monthly_v1', label: '公开 V1 月订阅', price_fen: 3900, billing_cycle: 'MONTH', image_quota: 15, tts_minutes: 30, asr_minutes: 15 },
    { sku: 'qiyu_public_quarterly_v1', label: '公开 V1 季度订阅', price_fen: 10800, billing_cycle: 'QUARTER', image_quota: 15, tts_minutes: 30, asr_minutes: 15 }
  ], policy: 'development-simulated-checkout-only; real Alipay/WeChat payment is disabled' });
const TRIAL_PRODUCT = Object.freeze({
  sku: 'qiyu_full_experience_trial_7d_v1', label: '7 天完整体验档', duration_days: 7,
  // 账本仍保留基线发放量用于历史审计；有效试用期内语音能力按 quota_policy
  // 明确不做额度预留/扣减。图片仍按 3 张计量，正式订阅仍按目录额度计量。
  image_quota: 3, tts_minutes: 30, asr_minutes: 10, voice_quota_policy: 'UNLIMITED_DURING_TRIAL'
});
const TRIAL_DISCLOSURE_VERSION = 'trial_full_experience_7d_v1';
const DEVELOPMENT_TRIAL_CHANNEL = 'DEVELOPMENT_TRIAL';

// A locally generated secret keeps the development callback unforgeable even
// when no explicit test secret is configured. It is deliberately process-local
// and never represents a real payment-channel credential.
const DEVELOPMENT_PAYMENT_FALLBACK_SECRET = randomUUID();

// This is a deliberately closed local-development allowlist, not a general file server.
// API paths never pass through this mapping.
const STATIC_FILES = new Map([
  ['/', { file: path.resolve(__dirname, '../../web/index.html'), type: 'text/html; charset=utf-8' }],
  ['/favicon.svg', { file: path.resolve(__dirname, '../../web/favicon.svg'), type: 'image/svg+xml' }],
  ['/app.js', { file: path.resolve(__dirname, '../../web/app.js'), type: 'text/javascript; charset=utf-8' }],
  ['/journal-ui.js', { file: path.resolve(__dirname, '../../web/journal-ui.js'), type: 'text/javascript; charset=utf-8' }],
  ['/character-appearance.js', { file: path.resolve(__dirname, '../../web/character-appearance.js'), type: 'text/javascript; charset=utf-8' }],
  ...['male-01', 'male-02', 'male-03', 'female-01', 'female-02', 'female-03'].map((id) => [`/assets/portraits/${id}.png`, { file: path.resolve(__dirname, `../../web/assets/portraits/${id}.png`), type: 'image/png' }]),
  ['/encrypted-session.js', { file: path.resolve(__dirname, '../../web/encrypted-session.js'), type: 'text/javascript; charset=utf-8' }],
  ['/media-input.js', { file: path.resolve(__dirname, '../../web/media-input.js'), type: 'text/javascript; charset=utf-8' }],
  ['/call-client.js', { file: path.resolve(__dirname, '../../web/call-client.js'), type: 'text/javascript; charset=utf-8' }],
  ['/realtime-call-client.js', { file: path.resolve(__dirname, '../../web/realtime-call-client.js'), type: 'text/javascript; charset=utf-8' }],
  ['/memory-panel.js', { file: path.resolve(__dirname, '../../web/memory-panel.js'), type: 'text/javascript; charset=utf-8' }],
  ['/companion-cards.js', { file: path.resolve(__dirname, '../../web/companion-cards.js'), type: 'text/javascript; charset=utf-8' }],
  ['/interaction-ui.js', { file: path.resolve(__dirname, '../../web/interaction-ui.js'), type: 'text/javascript; charset=utf-8' }],
  ['/room-ui.js', { file: path.resolve(__dirname, '../../web/room-ui.js'), type: 'text/javascript; charset=utf-8' }],
  ['/room-call-client.js', { file: path.resolve(__dirname, '../../web/room-call-client.js'), type: 'text/javascript; charset=utf-8' }],
  ['/room-call-transport.js', { file: path.resolve(__dirname, '../../web/room-call-transport.js'), type: 'text/javascript; charset=utf-8' }],
  ['/room-voice-session.js', { file: path.resolve(__dirname, '../../web/room-voice-session.js'), type: 'text/javascript; charset=utf-8' }],
  ['/room-event-client.js', { file: path.resolve(__dirname, '../../web/room-event-client.js'), type: 'text/javascript; charset=utf-8' }],
  ['/manifest.webmanifest', { file: path.resolve(__dirname, '../../web/manifest.webmanifest'), type: 'application/manifest+json; charset=utf-8' }],
  ['/service-worker.js', { file: path.resolve(__dirname, '../../web/service-worker.js'), type: 'text/javascript; charset=utf-8' }],
  ['/styles.css', { file: path.resolve(__dirname, '../../web/styles.css'), type: 'text/css; charset=utf-8' }],
  ['/prototype-restoration.css', { file: path.resolve(__dirname, '../../web/prototype-restoration.css'), type: 'text/css; charset=utf-8' }],
  ['/apricot.css', { file: path.resolve(__dirname, '../../web/apricot.css'), type: 'text/css; charset=utf-8' }],
  ['/apricot-ui.js', { file: path.resolve(__dirname, '../../web/apricot-ui.js'), type: 'text/javascript; charset=utf-8' }],
  ['/assets/apricot-reference.png', { file: path.resolve(__dirname, '../../web/assets/apricot-reference.png'), type: 'image/png' }],
  ['/assets/qiyu-character.png', { file: path.resolve(__dirname, '../../web/assets/qiyu-character.png'), type: 'image/png' }],
  ['/assets/qiyu-night-scene.png', { file: path.resolve(__dirname, '../../web/assets/qiyu-night-scene.png'), type: 'image/png' }],
  ['/assets/player-play-filled.svg', { file: path.resolve(__dirname, '../../web/assets/player-play-filled.svg'), type: 'image/svg+xml' }],
  ['/assets/player-pause-filled.svg', { file: path.resolve(__dirname, '../../web/assets/player-pause-filled.svg'), type: 'image/svg+xml' }],
  ['/tokens.css', { file: path.resolve(__dirname, '../../web/tokens.css'), type: 'text/css; charset=utf-8' }],
  // Deprecated URL retained for cached older clients; no filesystem dependency.
  ['/designs/qiyu-v1-handoff/tokens/tokens.css', { file: path.resolve(__dirname, '../../web/tokens.css'), type: 'text/css; charset=utf-8' }]
]);

function createApp({ cnMembership = null, storyV2 = null, roleCreation = null, store = new DevelopmentStore(), replyGenerator = generateReply, streamingReplyGenerator = null, summaryGenerator = null, summaryEnabled = true, summaryReadEnabled = summaryEnabled, textModerator = null, asrTranscriber = null, ttsGenerator = null, emotionJudge = null, skillDistiller = null, mediaStore = new LocalPrivateMediaStore(), imageGenerator = null, imageModerator = null, imageStore = null, imageResultFetcher = null, imageEntitlementService = null, trialAuthEnabled = false, trialAuth = null, emailAuthEnabled = false, emailSessionReader = null, publicRequestPolicy = null, publicProfile = null, emailDelivery = null, emailAuthKey = process.env.QIYU_EMAIL_AUTH_KEY, embeddingProvider = null, featureFlags = null, smsSender = null, voiceCallEnabled = false, realtimeProvider = null, realtimeCallEnabled = false, devFlags = null, planProposer = mockPlanProposer, interactionProviders = null, emailInteractionProviders = null, emailActivityContent = null, emailRoomInputHandler = null, emailPrivateReading = null, interactionStoryRegistry = null, roomVoiceResolver = null, roomMediaProviders = null, syntheticRoomInputHandler = null, isolatedRoomInputHandler = null, syntheticRoomVoiceBudget = null } = {}) {
  // 六项能力开发开关：未注入时全关，所有新路径惰性（既有行为零变化）。
  const emailLogin = emailAuthEnabled ? new (require('./persistence/email-login').EmailLogin)({
    pool: store.pool, delivery: emailDelivery, key: emailAuthKey
  }) : null;
  if (emailSessionReader && (emailLogin || typeof emailSessionReader.resolveSession !== 'function')) {
    throw new TypeError('Select one email authentication service');
  }
  if (publicProfile === 'email-companion' && (!emailSessionReader || !publicRequestPolicy)) {
    throw new Error('The email companion requires an email session reader and a public request policy');
  }
  trialAuthEnabled ||= emailAuthEnabled || Boolean(emailSessionReader);
  const resolvedDevFlags = trialAuthEnabled ? parseDevFlags({ QIYU_TRIAL_AUTH: 'invite' }) : devFlags || safeDevFlags();
  if (!summaryEnabled) summaryGenerator = null;
  const realtimeRegistry = createRealtimeRegistry({ store, summaryGenerator, textModerator, trialAuthEnabled, devFlags: resolvedDevFlags, provider: realtimeProvider });
  if (emailInteractionProviders && (!emailSessionReader || !publicRequestPolicy)) {
    throw new TypeError('Email interaction providers require an authenticated public route policy');
  }
  const interactionRuntime = createInteractionRuntime({ store, providers: emailInteractionProviders || (trialAuthEnabled ? {} : interactionProviders || {}) });
  const emailRoomService = Boolean(emailSessionReader && publicRequestPolicy && emailRoomInputHandler && emailInteractionProviders);
  // CN-D1 is unresolved. Only synthetic account IDs may enter the local candidate.
  const localEmailStory=storyV2?.localEmailFixture===true && emailSessionReader && publicRequestPolicy && store.pool;
  const publicStory=storyV2 && emailSessionReader && publicRequestPolicy &&
    require('./production/email-story-channel').isPublicStory(storyV2,store.pool);
  const storyRuntime = publicStory
    ? require('./domain/story-v2').createRuntime(store,{...storyV2,checkText:requireEmailTextAccess,maintenance:true})
    : storyV2 && ((!trialAuthEnabled && !publicRequestPolicy)||localEmailStory) && process.env.NODE_ENV!=='production'
    ? require('./domain/story-v2').createRuntime(store,{...storyV2,checkText:localEmailStory?requireEmailTextAccess:null}) : null;
  const roomMediaDeps = {...((emailRoomService || !trialAuthEnabled) && roomMediaProviders || {}),voiceResolver:roomVoiceResolver,usage:createRoomCallUsage(),costBudget:process.env.NODE_ENV === 'test' && syntheticRoomVoiceBudget ? syntheticRoomVoiceBudget : require('./persistence/postgres-room-voice-budget').createRoomVoiceBudget(process.env)};
  let realtimeMediaTransport;
  // Only the dedicated domestic email companion can mount the five exact routes.
  if (cnMembership && (!emailSessionReader || !publicRequestPolicy || publicProfile!=='email-companion' ||
      store.cnMembershipEnabled!==true)) throw Error('CN_MEMBERSHIP_SCOPE_REQUIRED');
  const monthApi=cnMembership && require('./production/cn-membership-http');
  const server = http.createServer(async (req, res) => {
    const requestId = validRequestId(req.headers['x-request-id']) || `req_${randomUUID()}`;
    try {
      const url = new URL(req.url, 'http://localhost');
      const staticFile = req.method === 'GET' && (STATIC_FILES.get(url.pathname) || (storyRuntime && require('./domain/story-v2/http').assets.get(url.pathname)));
      const storyRoute = storyRuntime && /^\/api\/v1\/story-runs(?:\/|$)/.test(url.pathname);
      if(storyRuntime&&!publicStory)require('./domain/story-v2/http').localOnly(req);
      if (monthApi && monthApi.accepts(req.method,url.pathname)) {
        return await monthApi.handle({req,res,path:url.pathname,store,reader:emailSessionReader,config:cnMembership,send,requestId});
      }
      if (publicRequestPolicy && !publicRequestPolicy({ method: req.method, pathname: url.pathname, staticFile })) {
        throw apiError(404, 'ROUTE_NOT_FOUND', '接口不存在');
      }
      if (staticFile) return await sendStatic(res, staticFile, requestId);
      const body = storyRoute && req.method === 'POST' ? await require('./domain/story-v2/http').read(req) : publicRequestPolicy && req.method === 'POST'
        ? await require('./production/request-json').readObject(req, roleBodyLimit(req.method,url.pathname) ||
            (/^\/api\/v1\/conversations\/[\w-]+\/context-images$/.test(url.pathname) ? 11 * 1024 * 1024 : 3 * 1024 * 1024))
        : await readJson(req, url.pathname);
      const result = await routeWithPersistence({ req, body, url, store, cnMembership, storyRuntime, roleCreation, replyGenerator, streamingReplyGenerator, summaryGenerator, summaryEnabled, summaryReadEnabled, textModerator, asrTranscriber, ttsGenerator, emotionJudge, skillDistiller, mediaStore, imageGenerator, imageModerator, imageStore, imageResultFetcher, imageEntitlementService, trialAuthEnabled, trialAuth, emailLogin, emailSessionReader, publicRequestPolicy, publicProfile, embeddingProvider, featureFlags, smsSender, voiceCallEnabled, realtimeProvider, realtimeCallEnabled, realtimeRegistry, realtimeMediaTransport, devFlags: resolvedDevFlags, planProposer, interactionRuntime, emailActivityContent, emailRoomInputHandler, emailPrivateReading, interactionStoryRegistry: emailActivityContent?.storyRegistry || (trialAuthEnabled ? null : interactionStoryRegistry), roomVoiceResolver, roomMediaDeps, requestId, syntheticRoomInputHandler: process.env.NODE_ENV === 'test' ? syntheticRoomInputHandler : (process.env.NODE_ENV === 'development' ? isolatedRoomInputHandler : null) });
      if (result.sseLive) return sendLiveEventStream(res, result, requestId);
      if (result.sse) return sendEventStream(res, result, requestId);
      if (result.binary) return sendBinary(res, result, requestId);
      send(res, result.status, result.body, requestId, result.contentType);
    } catch (error) {
      const status = error.status || 500;
      if (status === 413) res.setHeader('Connection', 'close');
      send(res, status, { error: {
        code: error.code || 'INTERNAL_ERROR',
        // 域层主动抛出的 API 错误带 status/code（如登录失败、权限不足、状态机
        // 拒绝），如实透出；未预期的崩溃仍隐藏细节。
        message: error.expose || error.status ? error.message : '开发服务发生未预期错误',
        request_id: requestId,
        retryable: Boolean(error.retryable),
        details: error.details || {}
      } }, requestId);
    }
  });
  if (publicRequestPolicy && !(realtimeCallEnabled && realtimeProvider)) {
    server.on('upgrade', (_request, socket) => socket.destroy());
  } else {
    if (publicRequestPolicy) server.on('upgrade', (request, socket) => {
      if (!/^\/api\/v1\/realtime-calls\/rt_[A-Za-z0-9-]+\/audio-socket$/.test(request.url)) socket.destroy();
    });
    realtimeMediaTransport = attachRealtimeMediaWebSocket(server, { registry: realtimeRegistry });
  }
  server.interactionRuntime = interactionRuntime;
  if(storyRuntime)server.storyRuntime=storyRuntime;
  if (realtimeCallEnabled && realtimeProvider && store.subscribeRealtimeRevocations) {
    const unsubscribe = store.subscribeRealtimeRevocations(id => realtimeRegistry.invalidate(id));
    server.once('close', unsubscribe);
  }
  server.on('close', () => interactionRuntime.close());
  return server;
}

async function routeWithPersistence(context) {
  const { req, body, store, url, trialAuth, trialAuthEnabled } = context;
  // Postgres 模式的认证仓库由 store 延迟提供；登录、刷新和后续 Bearer
  // 校验必须复用同一个仓库，不能只在创建会话的路由里临时解析。
  if (context.emailSessionReader && url.pathname.startsWith('/api/v1/auth/')) {
    throw apiError(404, 'ROUTE_NOT_FOUND', '接口不存在');
  }
  if (context.emailLogin && url.pathname.startsWith('/api/v1/auth/')) {
    if (req.method === 'POST') {
      if (url.pathname === '/api/v1/auth/email-challenges') {
        return ok(await context.emailLogin.challenge(body, req.socket.remoteAddress));
      }
      if (url.pathname === '/api/v1/auth/email-sessions') {
        return created(await context.emailLogin.session(body, req.headers.authorization));
      }
      if (url.pathname === '/api/v1/auth/email-sessions/refresh') {
        return ok(await context.emailLogin.refresh(body));
      }
    }
    throw apiError(404, 'ROUTE_NOT_FOUND', '接口不存在');
  }
  const emailIdentity = context.emailSessionReader || context.emailLogin;
  const resolvedTrialAuth = emailIdentity || trialAuth || (trialAuthEnabled ? trialAuthFor(store) : null);
  // 邀请码封测不能回退到旧的开发 token 或开发支付回调；两种认证模型必须互斥。
  const paymentCallback = req.method === 'POST' && url.pathname === '/api/v1/callbacks/payments/development-simulated';
  const emailSession = emailIdentity && await emailIdentity.resolveSession(String(req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
  context.emailAuthenticated = Boolean(emailSession?.account_id);
  context.closedTrialAccess = emailIdentity ? Boolean(emailSession?.has_trial_access) : trialAuthEnabled;
  // The separate production reader grants signed-in realtime access. The legacy
  // combined email login keeps the invitation entitlement for this capability.
  context.realtimeAccess = context.emailSessionReader ? context.emailAuthenticated : context.closedTrialAccess;
  const accountId = paymentCallback
    ? (!trialAuthEnabled ? verifiedDevelopmentCallbackAccountId(req, url, body, store) : null)
    : emailIdentity ? emailSession?.account_id : await accountIdForRequest(req, store, resolvedTrialAuth, { allowDevelopmentTokens: !trialAuthEnabled });
  if (context.storyRuntime && /^\/api\/v1\/story-runs(?:\/|$)/.test(url.pathname)) return context.storyRuntime.handle(accountId,context);
  // A pre-migration email process can outlive the rollout. Resolve its
  // read-only compatibility scope before both V3 and legacy dispatch.
  if (!context.roleCreation && context.emailAuthenticated && context.publicProfile==='email-companion' && store.pool &&
      (isRoleRoute(req.method,url.pathname) || require('./role-creation').scopeFor(req.method,url.pathname) ||
       (req.method==='POST' && ['/api/v1/characters','/api/v1/characters/imports','/api/v1/privacy/companion-features'].includes(url.pathname)))) {
    context.roleCreation=await require('./role-creation/config').disabledEmailRoleConfig(store.pool);
  }
  if (isRoleRoute(req.method,url.pathname)) {
    return require('./role-creation').dispatch(context,accountId,{
      createCharacter,createConversation,emptyPreferences,sanitizePreferences
    });
  }
  if (req.method === 'POST' && url.pathname === '/api/v1/development/offer-events') {
    const syntheticAccount = accountId && [...TOKENS.values()].some(id => store.resolveAccountId?.(id) === accountId);
    if (trialAuthEnabled || !store.pool || !syntheticAccount || !['development', 'test'].includes(process.env.NODE_ENV)) {
      throw apiError(404, 'ROUTE_NOT_FOUND', '接口不存在');
    }
    const plan = typeof body?.sku === 'string' && findPlan(body.sku);
    if (!plan || !isUuid(body.exposure_id) || !['offer_viewed', 'checkout_clicked'].includes(body.event_type) ||
        Object.keys(body).length !== 3) throw apiError(400, 'VALIDATION_ERROR', '无效的开发报价事件');
    const { recordDevelopmentOffer } = require('./persistence/postgres-development-offers');
    return ok(await recordDevelopmentOffer(store.pool, accountId, {
      exposureId: body.exposure_id, plan, currency: SUBSCRIPTION_CATALOG.currency,
      clicked: body.event_type === 'checkout_clicked'
    }));
  }
  if (url.pathname === '/api/v1/privacy/trial-behavior' || url.pathname === '/api/v1/trial-behavior-events') {
    if (!trialAuthEnabled || !store.pool) throw apiError(404, 'ROUTE_NOT_FOUND', '接口不存在');
    if (!accountId) throw apiError(401, 'AUTH_REQUIRED', '需要有效的试用会话');
    const { trialBehavior, validTrialBehaviorEvent, trialBehaviorBatchLimit } = require('./persistence/postgres-trial-behavior');
    if (url.pathname.endsWith('/privacy/trial-behavior')) {
      if (req.method === 'GET') return ok(await trialBehavior(store.pool, accountId));
      if (req.method === 'POST' && typeof body?.enabled === 'boolean' &&
          (Object.keys(body).length === 1 || (Object.keys(body).length === 2 && body.enabled && body.include_relationship_actions === true))) {
        return ok(await trialBehavior(store.pool, accountId, { enabled: body.enabled,
          includeRelationshipActions: body.include_relationship_actions }));
      }
    } else if (req.method === 'POST' && body && !Array.isArray(body)) {
      if (validTrialBehaviorEvent(body)) return ok(await trialBehavior(store.pool, accountId, { event: body }));
      const events = body.events;
      if (Object.keys(body).length === 1 && Array.isArray(events) && events.length > 0 &&
          events.length <= trialBehaviorBatchLimit && events.every(validTrialBehaviorEvent) &&
          new Set(events.map(event => event.event_id.toLowerCase())).size === events.length) {
        return ok(await trialBehavior(store.pool, accountId, { events }));
      }
    }
    throw apiError(400, 'VALIDATION_ERROR', '无效的试用分析请求');
  }
  const guardedRoomMessage=req.method==='POST'&&/^\/api\/v1\/rooms\/([^/]+)\/messages$/.exec(url.pathname);
  if (guardedRoomMessage && context.emailAuthenticated && context.publicRequestPolicy) {
    if (process.env.QIYU_ROOMS !== 'enabled' || !context.emailRoomInputHandler) throw apiError(404,'ROUTE_NOT_FOUND','接口不存在');
    return context.emailRoomInputHandler({context,accountId,roomId:guardedRoomMessage[1],body});
  }
  if(accountId&&guardedRoomMessage&&['development','test'].includes(process.env.NODE_ENV)&&process.env.QIYU_ROOM_INPUT_PREMODERATION==='true'){
    if(process.env.QIYU_ROOMS!=='enabled'||trialAuthEnabled||!['acct_dev_alice','acct_dev_bob','00000000-0000-7000-8000-0000000000a1','00000000-0000-7000-8000-0000000000b2'].includes(accountId))throw apiError(404,'ROUTE_NOT_FOUND','接口不存在');
    const roomId=guardedRoomMessage[1],safety=require('./domain/safety-policy');
    const crisis=async scoped=>{
      const account=scoped.accounts.get(accountId),room=scoped.companionRooms.get(roomId);
      if(!account||!room||room.account_id!==accountId)throw apiError(404,'RESOURCE_NOT_FOUND','房间不存在');
      if(!safety.responseForExistingSafetyMode(account.safety_mode)&&!(typeof body?.text==='string'&&safety.assessSafety(body.text)))return null;
      return route({...context,store:scoped,trialAuth:resolvedTrialAuth,authenticatedAccountId:accountId});
    };
    let crisisResult;
    if(typeof store.withAccountTransaction==='function'){
      if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(roomId))throw apiError(400,'VALIDATION_ERROR','房间格式不正确');
      crisisResult=await store.withAccountTransaction(accountId,crisis,{lockMemory:true,roomScope:{roomId,clientActionId:body?.client_message_id}});
    }else crisisResult=await crisis(store);
    if(crisisResult)return crisisResult;
    if(['test','development'].includes(process.env.NODE_ENV)&&typeof context.syntheticRoomInputHandler==='function')return context.syntheticRoomInputHandler({context,accountId,roomId,body});
    // Cleanup and the full HTTP transaction path remain unverified.
    throw apiError(503,'ROOM_INPUT_MODERATION_UNAVAILABLE','房间输入审核尚不可启用');
  }
  const characterImpactPath=/^\/api\/v1\/characters\/([^/]+)\/deletion-impact$/.exec(url.pathname);
  if(accountId&&req.method==='GET'&&characterImpactPath){
    if(process.env.QIYU_CHARACTER_LIFECYCLE!=='enabled')throw apiError(404,'ROUTE_NOT_FOUND','接口不存在');
    const characterId=characterImpactPath[1];
    const read=scoped=>{const account=scoped.accounts.get(accountId);if(!account)throw apiError(404,'RESOURCE_NOT_FOUND','资源不存在');authorize(account,'DATA_RIGHTS',scoped);return ok({impact:require('./domain/character-deletion-impact').characterDeletionImpact(scoped,{accountId,characterId})});};
    return store.withAccountTransaction?store.withAccountTransaction(accountId,read,{characterDeletionImpactScope:{characterId}}):read(store);
  }
  const summaryPath=/^\/api\/v1\/rooms\/([^/]+)\/summaries$/.exec(url.pathname);
  if(accountId&&summaryPath&&['POST','GET'].includes(req.method)){
    if(process.env.QIYU_ROOMS!=='enabled'||trialAuthEnabled||!['acct_dev_alice','acct_dev_bob','00000000-0000-7000-8000-0000000000a1','00000000-0000-7000-8000-0000000000b2'].includes(accountId))throw apiError(404,'ROUTE_NOT_FOUND','接口不存在');
    const roomId=summaryPath[1],uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if(!uuid.test(roomId))throw apiError(400,'VALIDATION_ERROR','房间格式不正确');
    const check=scoped=>{authorize(scoped.accounts.get(accountId),req.method==='POST'?'SEND_MESSAGE':'DATA_RIGHTS',scoped);const room=scoped.companionRooms.get(roomId);if(!room||room.account_id!==accountId)throw apiError(404,'RESOURCE_NOT_FOUND','房间不存在');return require('./domain/room-summary').roomSummaryMetadata(scoped,accountId).filter(x=>x.room_id===roomId);};
    const metadata=store.withAccountTransaction?await store.withAccountTransaction(accountId,check,{roomScope:{roomId}}):check(store);
    if(req.method==='GET')return ok({summaries:metadata});
    const requestId=req.headers['idempotency-key'];
    if(typeof requestId!=='string'||!requestId.trim()||requestId.length>128||!body||Object.keys(body).some(k=>!['sources','expected_epoch'].includes(k))||!Number.isSafeInteger(body.expected_epoch)||body.expected_epoch<1||!Array.isArray(body.sources)||!body.sources.length||body.sources.length>100||body.sources.some(r=>!r||Object.keys(r).some(k=>!['message_id','version'].includes(k))||!uuid.test(r.message_id)||!Number.isSafeInteger(r.version)||r.version<1))throw apiError(400,'VALIDATION_ERROR','摘要来源、版本及幂等键必填');
    const summary=await context.interactionRuntime.runRoomSummary({accountId,roomId,requestId,expectedEpoch:body.expected_epoch,sourceIds:body.sources.map(r=>r.message_id),sourceVersions:body.sources.map(r=>r.version)});
    const projected=require('./domain/room-summary').roomSummaryMetadata({companionRoomSummaries:new Map([[summary.summary_id,summary]])},accountId)[0];
    return created({summary:projected});
  }
  const readingPath=req.method==='POST'&&/^\/api\/v1\/rooms\/([\da-f-]{36})\/messages\/([\da-f-]{36})\/reading$/i.exec(url.pathname);
  if(accountId&&readingPath){
    if(!context.emailAuthenticated||!roomCallsAvailable(context,accountId))throw apiError(404,'ROUTE_NOT_FOUND','接口不存在');
    const requestId=req.headers['idempotency-key'];
    if(typeof requestId!=='string'||!requestId.length||requestId.length>128||!body||Object.keys(body).some(key=>!['part','cache_tag'].includes(key))||(body.cache_tag!==undefined&&!/^[a-f0-9]{64}$/.test(body.cache_tag))||!Number.isSafeInteger(body.part)||body.part<0)throw apiError(400,'VALIDATION_ERROR','朗读请求格式不正确');
    return ok(await require('./domain/room-message-reading').readRoomMessage({store,accountId,roomId:readingPath[1],messageId:readingPath[2],requestId,part:body.part,cacheTag:body.cache_tag,
      deps:{...context.roomMediaDeps,requireConsent:require('./production/email-room-voice-consent').requireRoomVoiceConsent}}));
  }
  const roomMediaPath = req.method === 'POST' && /^\/api\/v1\/room-calls\/([^/]+)\/(audio-turns|continue)$/.exec(url.pathname);
  if (accountId && roomMediaPath) {
    if (!roomCallsAvailable(context,accountId)) throw apiError(404,'ROUTE_NOT_FOUND','接口不存在');
    // The coordinator opens short transactions around each stage. Never hold
    // the outer account transaction while waiting for ASR, LLM or TTS.
    const deps = context.emailAuthenticated
      ? {...context.roomMediaDeps, requireConsent:require('./production/email-room-voice-consent').requireRoomVoiceConsent}
      : context.roomMediaDeps;
    const coordinator = createRoomCallMediaCoordinator({store,deps});
    return ok(await coordinator.generate({accountId,callId:roomMediaPath[1],body,continuation:roomMediaPath[2]==='continue'}));
  }
  // 通话音频分块只写进程内缓冲（不触任何表）：绕开账户事务，凭缓冲自身的
  // 归属绑定做账户隔离，避免长时间通话期间每 2 秒一次的块上传排队账户事务。
  if (accountId && req.method === 'POST' && /^\/api\/v1\/calls\/[^/]+\/turns\/[^/]+\/audio-chunks$/.test(url.pathname)) {
    return appendVoiceCallAudioChunk(accountId, url.pathname, body);
  }
  if (accountId && req.method === 'POST' && /^\/api\/v1\/realtime-calls\/[^/]+\/audio$/.test(url.pathname)) {
    const session = context.realtimeRegistry.own(accountId, url.pathname.split('/')[4]);
    await context.realtimeRegistry.audio(session, body?.sequence, Buffer.from(body?.audio_base64 || '', 'base64'));
    return ok({ next_sequence: session.sequence });
  }
  if (accountId && typeof store.withAccountTransaction === 'function') {
    const lockPayment = paymentCallback || (context.cnMembership && req.method==='POST' && url.pathname==='/api/v1/subscription-trials') || (req.method === 'POST' && /^\/api\/v1\/subscriptions\/[^/]+\/cancel-renewal$/.test(url.pathname));
    const lockDailyUsage = req.method === 'POST' && /^\/api\/v1\/conversations\/[^/]+\/(?:messages|realtime-calls|calls)$/.test(url.pathname);
    const activityPath = /^\/api\/v1\/activities(?:\/([^/]+)(?:\/(?:actions|messages))?)?$/.exec(url.pathname);
    const activityPage = req.method === 'GET' && activityPath && url.pathname.endsWith('/messages') ? activityMessagePage(url.searchParams) : null;
    const activityScope = activityPath && activityPath[1] !== 'catalog' ? { activityId: activityPath[1], characterId: body?.character_id || url.searchParams.get('character_id'), clientActionId: body?.client_action_id, ...(activityPage ? {includeMessages:true,afterSeq:activityPage.afterSeq,limit:activityPage.limit+1} : {}) } : null;
    const journalPath = /^\/api\/v1\/journal-entries(?:\/([^/]+))?$/.exec(url.pathname);
    const jobPath = /^\/api\/v1\/companion-jobs\/([^/]+)(?:\/cancel)?$/.exec(url.pathname);
    const journalScope = journalPath?.[1] && journalPath[1] !== 'catalog' ? { entryId: journalPath[1] } : null;
    const journalListScope = req.method === 'GET' && url.pathname === '/api/v1/journal-entries' ? journalListOptions(url.searchParams) : null;
    const roomJournalSourceScope = req.method === 'POST' && url.pathname === '/api/v1/journal-entries' && body?.room_id ? {roomId:body.room_id,sourceRefs:body.source_ids} : journalListScope?.roomId ? {roomId:journalListScope.roomId,sourceRefs:[]} : null;
    const activitySourceScope = req.method === 'POST' && url.pathname === '/api/v1/journal-entries' ? { sourceRefs: body?.source_ids } : null;
    const recovery = req.method === 'GET' && url.pathname === '/api/v1/journal-active-job' ? journalRecoveryOptions(url.searchParams) : null;
    const companionJobScope = recovery ? {recovery} : jobPath ? { jobId: jobPath[1] } : req.method === 'POST' && activityPath?.[1] && body?.action ? { activityId: activityPath[1] } : null;
    const interactionExportScope = req.method === 'GET' && url.pathname === '/api/v1/data-exports/relationship-profile';
    const roomPath = /^\/api\/v1\/rooms(?:\/([^/]+)(?:\/(?:messages|stop|events|calls|reply-streams))?)?$/.exec(url.pathname);
    const roomCallPath = /^\/api\/v1\/room-calls\/([^/]+)(?:\/(?:interrupt|resume|end|lease))?$/.exec(url.pathname) || /^\/api\/v1\/calls\/([^/]+)\/played$/.exec(url.pathname);
    const roomCallScope = roomCallPath ? {callId:roomCallPath[1]} : null;
    const roomEventScope = req.method === 'GET' && roomPath?.[1] && url.pathname.endsWith('/events') ? {roomId:roomPath[1],...roomEventOptions(url.searchParams,req.headers['last-event-id'])} : null;
    const requestedRoomTurn = url.searchParams.get('turn_id');
    const roomUuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
    if (roomPath && requestedRoomTurn && !roomUuid.test(requestedRoomTurn)) throw apiError(400,'VALIDATION_ERROR','房间轮次格式不正确');
    // Leave invalid snapshot identifiers to the authenticated 404 path. Never
    // bind them to a PostgreSQL UUID when preloading shared sources or summaries.
    const invalidSnapshot = req.method === 'GET' && roomPath?.[1] && url.pathname === '/api/v1/rooms/' + roomPath[1] && !roomUuid.test(roomPath[1]);
    const roomScope = roomPath?.[1] && !invalidSnapshot && !['catalog', 'voice-preference'].includes(roomPath[1]) && !roomEventScope ? { roomId: roomPath[1], clientActionId: body?.client_message_id, turnId: requestedRoomTurn } : null;
    const shareGrantPath = /^\/api\/v1\/share-grants(?:\/([^/]+)\/revoke)?$/.exec(url.pathname);
    if (shareGrantPath && req.method === 'POST' && !shareGrantPath[1]) {
      validateCreateShareGrantBody(body);
      if ([body.source_id,body.target_room_id,body.target_character_id].filter(Boolean).some(id=>!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))) throw apiError(400,'INVALID_SHARE_REQUEST','来源或目标格式不正确');
    }
    if (shareGrantPath?.[1] && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(shareGrantPath[1])) throw apiError(400,'INVALID_SHARE_REQUEST','授权标识格式不正确');
    const privateConversationPath = /^\/api\/v1\/conversations\/([^/]+)\/(?:messages|realtime-calls|calls)$/.exec(url.pathname);
    const historyReadScope=req.method==='GET'&&/^\/api\/v1\/conversations\/([^/]+)\/messages$/.test(url.pathname)?{conversationId:url.pathname.split('/')[4]}:null;
    const shareGrantScope = historyReadScope ? null : shareGrantPath ? (req.method === 'GET' ? {exportOnly:true} : shareGrantPath[1] ? {grantId:shareGrantPath[1]} : {targetRoomId:body?.target_room_id,targetCharacterId:body?.target_character_id,sourceRefs:body?.source_type && body?.source_id ? [{source_type:body.source_type,source_id:body.source_id}] : []}) : privateConversationPath ? {conversationId:privateConversationPath[1]} : /^\/api\/v1\/media-assets\/[^/]+(?:\/content)?$/.test(url.pathname)?{mediaAssetId:url.pathname.split('/')[4]}:/^\/api\/v1\/conversation-streams\/[^/]+$/.test(url.pathname)&&streamTokens.get(url.pathname.split('/')[4])?.accountId===accountId?{conversationId:streamTokens.get(url.pathname.split('/')[4]).conversationId}:null;
    const roomListScope = req.method === 'GET' && url.pathname === '/api/v1/rooms' ? roomListOptions(url.searchParams) : null;
    const characterDeletionPath=req.method==='POST'&&/^\/api\/v1\/characters\/([^/]+)\/deletion$/.exec(url.pathname);
    const characterDeletionScope=characterDeletionPath?{characterId:characterDeletionPath[1]}:null;
    const v41Lock = memoryV41.enabled(accountId) && (req.method !== 'GET' ||
      ['/api/v1/privacy/automatic-memory','/api/v1/home-bootstrap'].includes(url.pathname));
    const lockMemory = v41Lock || Boolean(context.roleCreation && req.method === 'POST' && url.pathname === '/api/v1/privacy/companion-features') || (req.method !== 'GET' && /^\/api\/v1\/(?:life-events|relationship-assets)\//.test(url.pathname)) || Boolean((activityPath || journalPath || jobPath || roomPath) && req.method !== 'GET') || (req.method === 'POST' && url.pathname === '/api/v1/characters') || (req.method === 'POST' && /^\/api\/v1\/characters\/[^/]+\/(archive|restore)$/.test(url.pathname)) || (req.method === 'POST' && (url.pathname === '/api/v1/privacy/automatic-memory' || /^\/api\/v1\/memory-candidates\/[^/]+\/(?:confirm|confirm-edited|reject|undo-reject)$/.test(url.pathname))) || (['PATCH', 'DELETE'].includes(req.method) && /^\/api\/v1\/relationship-assets\/[^/]+$/.test(url.pathname)) || (req.method === 'DELETE' && /^\/api\/v1\/conversations\/[^/]+$/.test(url.pathname));
    const characterWrite = (req.method === 'PATCH' && /^\/api\/v1\/characters\/([^/]+)$/.exec(url.pathname))
      || (context.emailAuthenticated && emailArchive.archiveRoute(req.method,url.pathname) && /^\/api\/v1\/characters\/([^/]+)\//.exec(url.pathname))
      || (req.method === 'POST' && /^\/api\/v1\/characters\/([^/]+)\/persona-versions(?:\/\d+\/restore)?$/.exec(url.pathname));
    const lockCharacterId = characterWrite ? characterWrite[1] : null;
    const pendingRealtimeSessions = [];
    try {
      const memoryReadScope = req.method === 'GET' &&
        /^\/api\/v1\/(?:home-bootstrap|relationship-assets|memory-candidates|memory-recall|timeline|memory-topics|memory-threads)(?:\/|$)/.test(url.pathname)
        ? { characterId:url.searchParams.get('character_id') || null,
            batchHome:context.emailAuthenticated === true && context.publicProfile === 'email-companion' &&
              url.pathname === '/api/v1/home-bootstrap' && v41Lock } : null;
      const decisionKey = req.headers['idempotency-key'];
      const refusalScope = req.method === 'POST' && typeof decisionKey === 'string' && decisionKey &&
        /^\/api\/v1\/memory-candidates\/[^/]+\/(?:reject|undo-reject)$/.test(url.pathname)
        ? { path:url.pathname, key:decisionKey } : null;
      const memoryDeletionScope = (req.method === 'DELETE' && /^\/api\/v1\/(?:conversations|relationship-assets|life-events)\/[^/]+$/.test(url.pathname)) ||
        (req.method === 'GET' && /^\/api\/v1\/(?:conversations|relationship-assets|life-events)\/[^/]+\/deletion-impact$/.test(url.pathname));
      const result = await store.withAccountTransaction(accountId, (scopedStore) => route({ ...context, store: scopedStore, trialAuth: resolvedTrialAuth, authenticatedAccountId: accountId, pendingRealtimeSessions }), { roleCreationScope:context.roleCreation && require('./role-creation').scopeFor(req.method,url.pathname), memoryReadScope, memoryDeletionScope, refusalScope, lockDailyUsage, lockCharacterId, lockMemory, lockPayment, activityScope, activitySourceScope, roomJournalSourceScope, journalScope, journalListScope, companionJobScope, interactionExportScope, roomScope, roomListScope, roomEventScope, roomCallScope, shareGrantScope, historyReadScope, characterDeletionScope });
      for (const session of pendingRealtimeSessions) context.realtimeRegistry.activate(session);
      return result;
    } catch (error) {
      for (const session of pendingRealtimeSessions) context.realtimeRegistry.discardUncommitted(session);
      throw error;
    }
  }
  return route({ ...context, trialAuth: resolvedTrialAuth, authenticatedAccountId: accountId });
}

async function route(context) {
  const capable=context.req.headers['x-memory-scope']==='v4.1';
  const { req, body, url, store, replyGenerator, streamingReplyGenerator, summaryGenerator, summaryEnabled, textModerator, asrTranscriber, ttsGenerator, emotionJudge, skillDistiller, mediaStore, imageGenerator, imageModerator, imageStore, imageResultFetcher, requestId, trialAuthEnabled, trialAuth, authenticatedAccountId, embeddingProvider, featureFlags, smsSender, voiceCallEnabled, realtimeProvider, realtimeCallEnabled, realtimeRegistry, devFlags, planProposer } = context;
  // 媒体权益服务：显式注入优先（测试），否则使用请求级 store 上挂载的实例（Postgres 请求作用域）。
  const baseEntitlementService = context.imageEntitlementService || store.mediaEntitlementService || null;
  const imageEntitlementService = withUnlimitedTrialVoice(store, baseEntitlementService || (trialAuthEnabled && store.subscriptions ? new MediaEntitlementService({ store }) : null), context.closedTrialAccess);
  const method = req.method;
  const path = url.pathname;
  if (method === 'GET' && path === '/health') return ok({ status: 'ok', mode: (context.emailLogin || context.emailSessionReader) ? 'email-otp' : 'local-synthetic-development-only' });
  if (method === 'GET' && path === '/api/v1/trial-access') return ok({ ...(context.storyRuntime ? {story_v2:true} : {}), ...(context.publicRequestPolicy ? { public_profile: context.publicProfile === 'email-companion' ? 'email-companion' : 'email-text', private_chat_notice: replyGenerator.privateEnabled ? chatGrant.privateVersion : null, chat_training_notice: replyGenerator.training ? chatGrant.version : null } : {}), enabled: Boolean(trialAuthEnabled), authentication: (context.emailLogin || context.emailSessionReader) ? 'email-otp' : trialAuthEnabled ? 'closed-trial-invite' : 'synthetic-development-token-only', ...(context.cnMembership ? {cn_membership:true} : {}), payment: context.cnMembership?.provider && !context.cnMembership.salesPaused ? 'alipay' : 'disabled', external_age_verification: 'disabled', voice_call_enabled: Boolean(voiceCallEnabled), realtime_call: { enabled: Boolean(realtimeCallEnabled && realtimeProvider && textModerator && context.realtimeAccess), mode: 'native-realtime', max_duration_ms: REALTIME_MAX_DURATION_MS, max_responses: null, reason: realtimeCallEnabled && realtimeProvider && textModerator && context.realtimeAccess ? null : 'REALTIME_TRIAL_UNAVAILABLE' } });
  // 渠道回调不带用户 Token：只信 HMAC 验签，且仅开发模拟通道存在。
  if (!trialAuthEnabled && method === 'POST' && path === '/api/v1/callbacks/payments/development-simulated') return developmentPaymentCallback(store, req, body, requestId);
  // 运营内部接口（技术设计 8.10）：独立审核员身份，与用户 Bearer 体系完全分离；
  // 生产部署须独立域名 + MFA + RBAC（迁移 024 的 qiyu_reviewer 角色已对齐）。
  if (path.startsWith('/internal/')) {
    seedDevelopmentReviewerAccounts(store);
    const ops = reviewerOpsFor(store);
    // 登录换取会话令牌：唯一的免鉴权内部接口（失败计数/锁定/审计在域层/仓库）。
    if (method === 'POST' && path === '/internal/auth/login') {
      if (process.env.QIYU_DEBUG_LOGIN) {
        const dbg = [...store.reviewerAccounts.values()].find((entry) => entry.username === String(body?.username || '').toLowerCase());
        console.error('[login-req]', JSON.stringify({ username: body?.username, password_len: String(body?.password || '').length, totp: body?.totp_code, found: Boolean(dbg), state: dbg?.state, mfa: dbg?.mfa_required, attempts: dbg?.failed_login_attempts, locked: dbg?.locked_until, verify: dbg ? require('./domain/reviewer-identity').verifyPassword(body?.password, dbg.password_hash) : null }));
      }
      return created(await ops.login({ username: body?.username, password: body?.password, totp_code: body?.totp_code, ip: requestIp(req) }));
    }
    const reviewer = await requireReviewer(req, store);
    for (const [routeMethod, pattern, permission] of INTERNAL_ROUTE_PERMISSIONS) {
      if (method === routeMethod && pattern.test(path)) requirePermission(reviewer, permission);
    }
    if (method === 'POST' && path === '/internal/auth/logout') return ok({ revoked: await ops.revokeSession(String(req.headers.authorization || '').replace(/^Bearer\s+/i, '')) });
    if (method === 'GET' && path === '/internal/auth/session') return ok({ reviewer, roles: reviewer.roles ?? [], note: '会话令牌有效期 8 小时，吊销后立即失效。' });
    if (method === 'GET' && path === '/internal/audit-events') return listOpsAuditEvents(store, ops, url, reviewer);
    if (method === 'GET' && path === '/internal/dual-approvals') return listDualApprovals(ops, url);
    if (method === 'POST' && path === '/internal/dual-approvals') return idempotent(context, { account_id: `reviewer:${reviewer.reviewer_id}` }, () => createDualApproval(store, ops, reviewer, body));
    if (method === 'POST' && /^\/internal\/dual-approvals\/[^/]+\/decisions$/.test(path)) return idempotent(context, { account_id: `reviewer:${reviewer.reviewer_id}` }, () => decideDualApproval(store, ops, reviewer, path, body));
    if (method === 'POST' && path === '/internal/reviewer-accounts') return idempotent(context, { account_id: `reviewer:${reviewer.reviewer_id}` }, () => createReviewerAccountRoute(store, reviewer, body));
    if (method === 'GET' && /^\/internal\/age-reviews\/[^/]+\/sensitive-material$/.test(path)) return viewAgeSensitiveMaterial(store, reviewer, path, req);
    if (method === 'GET' && path === '/internal/content-rights-reviews') return listInternalContentRightsReviews(store, url);
    if (method === 'POST' && /^\/internal\/content-rights-reviews\/[^/]+\/decisions$/.test(path)) return idempotent(context, { account_id: `reviewer:${reviewer.reviewer_id}` }, () => decideInternalContentRightsReview(store, reviewer, path, body));
    if (method === 'GET' && path === '/internal/deletion-jobs') return listInternalDeletionJobs(store, url);
    if (method === 'GET' && path === '/internal/deletion-exceptions') return listInternalDeletionExceptions(store);
    if (method === 'GET' && path === '/internal/complaints') return listInternalComplaints(store, url);
    if (method === 'GET' && path === '/internal/safety-events') return listInternalSafetyEvents(store);
    if (method === 'GET' && path === '/internal/provider-health') return internalProviderHealth(store);
    if (method === 'GET' && path === '/internal/feature-flags') return internalFeatureFlags(featureFlags);
    if (method === 'GET' && path === '/internal/metrics') return internalMetricsText(store);
    if (method === 'GET' && path === '/internal/cost-report') return internalCostReport(store);
    if (method === 'GET' && path === '/internal/conversation-summary-dead-letters') return listInternalConversationSummaryDeadLetters(store);
    if (method === 'POST' && /^\/internal\/conversation-summary-dead-letters\/[^/]+\/replay$/.test(path)) return idempotent(context, { account_id: 'reviewer:' + reviewer.reviewer_id }, () => replayInternalConversationSummaryDeadLetter(store, reviewer, path, body));
    if (method === 'GET' && path === '/internal/asset-embedding-dead-letters') return listInternalAssetEmbeddingDeadLetters(store);
    if (method === 'POST' && /^\/internal\/asset-embedding-dead-letters\/[^/]+\/replay$/.test(path)) return idempotent(context, { account_id: 'reviewer:' + reviewer.reviewer_id }, () => replayInternalAssetEmbeddingDeadLetter(store, reviewer, path, body));
    if (method === 'GET' && path === '/internal/age-reviews') return listInternalAgeReviews(store);
    if (method === 'POST' && /^\/internal\/age-reviews\/[^/]+\/decisions$/.test(path)) return idempotent(context, { account_id: `reviewer:${reviewer.reviewer_id}` }, () => decideInternalAgeReview(store, reviewer, path, body));
    if (method === 'POST' && (path === '/internal/subscriptions/manual-grant' || /^\/internal\/subscriptions\/[^/]+\/revoke$/.test(path))) {
      const operation = scoped => path === '/internal/subscriptions/manual-grant'
        ? manualGrantSubscription(scoped, reviewer, body) : revokeSubscriptionManually(scoped, reviewer, path, body);
      if (store.pool) return require('./persistence/manual-subscriptions').run(context, reviewer, operation);
      return idempotent(context, { account_id: `reviewer:${reviewer.reviewer_id}` }, () => operation(store));
    }
    if (method === 'GET' && path === '/internal/persona-releases') return listInternalPersonaReleases(store);
    if (method === 'POST' && /^\/internal\/persona-versions\/[^/]+\/\d+\/evaluate$/.test(path)) return idempotent(context, { account_id: `reviewer:${reviewer.reviewer_id}` }, () => evaluatePersonaDraft(store, reviewer, path, body));
    if (method === 'POST' && /^\/internal\/persona-versions\/[^/]+\/\d+\/shadow$/.test(path)) return idempotent(context, { account_id: `reviewer:${reviewer.reviewer_id}` }, () => shadowPersonaVersion(store, reviewer, path));
    if (method === 'POST' && /^\/internal\/persona-versions\/[^/]+\/\d+\/canary$/.test(path)) return idempotent(context, { account_id: `reviewer:${reviewer.reviewer_id}` }, () => canaryPersonaVersion(store, reviewer, path, body));
    if (method === 'POST' && /^\/internal\/persona-versions\/[^/]+\/\d+\/stable$/.test(path)) return idempotent(context, { account_id: `reviewer:${reviewer.reviewer_id}` }, () => stabilizePersonaVersion(store, reviewer, path, body));
    if (method === 'POST' && /^\/internal\/persona-versions\/[^/]+\/\d+\/rollback$/.test(path)) return idempotent(context, { account_id: `reviewer:${reviewer.reviewer_id}` }, () => rollbackPersonaVersion(store, reviewer, path, body));
    throw apiError(404, 'ROUTE_NOT_FOUND', '内部接口不存在');
  }
  // 封闭试用：邀请码和一次性初始口令均由运营线下发放；服务端仅保存哈希。
  if (trialAuthEnabled && method === 'POST' && path === '/api/v1/auth/trial-sessions') return createTrialSession(trialAuthFor(store, trialAuth), body);
  if (trialAuthEnabled && method === 'POST' && path === '/api/v1/auth/trial-sessions/refresh') return refreshTrialSession(trialAuthFor(store, trialAuth), body);
  // 旧短信骨架仅用于内存开发回归；封闭试用不暴露此注册路径。
  if (!trialAuthEnabled && method === 'POST' && path === '/api/v1/auth/sms-challenges') return idempotent(context, { account_id: 'public' }, () => createSmsChallenge(store, body, smsSender));
  if (!trialAuthEnabled && method === 'POST' && path === '/api/v1/auth/register') return idempotent(context, { account_id: 'public' }, () => registerAccount(store, body));
  if (!trialAuthEnabled && method === 'POST' && path === '/api/v1/auth/refresh') return idempotent(context, { account_id: 'public' }, () => refreshTokens(store, body));
  const account = requireAccount(req, store, authenticatedAccountId);
  const companion = context.emailAuthenticated && context.publicProfile === 'email-companion';
  if (context.publicProfile==='email-companion' && method==='POST' && /^\/api\/v1\/characters\/[^/]+\/(?:archive|restore|deletion)$/.test(path)) {
    const capacity=characterCapacityForAccount(account.account_id,{emailAuthenticated:context.emailAuthenticated,membership:store.cnMembership});
    if (!emailArchive.archiveRoute(method,path) || !emailArchive.enabled(context,account.account_id,capacity)) {
      throw apiError(404,'ROUTE_NOT_FOUND','接口不存在');
    }
    authorize(account,'CREATE_CHARACTER',store);
    emailArchive.confirm(body,apiError);
    return idempotent(context,account,async()=>ok({
      character:await emailArchive.transition(context,account.account_id,capacity,streamTokens,apiError)
    }));
  }
  let voiceGrant;
  if (companion) {
    const { companionFeatures, requireCompanionFeature } = require('./production/email-companion-features');
    if (path === '/api/v1/privacy/companion-features' && ['GET', 'POST'].includes(method)) {
      const allowKimi=require('./role-creation').switches(context.roleCreation,account.account_id).dialogue_model==='kimi-k3';
      return ok(await companionFeatures(store.client, account.account_id, apiError, method === 'POST' ? body ?? null : undefined,allowKimi));
    }
    voiceGrant = await requireCompanionFeature(store.client, account.account_id, method, path, apiError);
  }
  const privateReading = context.emailAuthenticated && context.emailPrivateReading;
  if (privateReading && path === '/api/v1/privacy/private-reading' && ['POST','GET'].includes(method)) {
    const { preference } = require('./production/email-private-reading');
    return ok(await preference(store, account.account_id, method==='POST' ? body || {} : undefined));
  }
  if (replyGenerator.training && method === 'POST' && path === '/api/v1/chat-provider-grants') {
    const conversation = ownConversation(store, account.account_id, body?.conversation_id);
    if (typeof body?.text === 'string' && (responseForExistingSafetyMode(account.safety_mode) || assessSafety(body.text))) return ok({local_only:true});
    authorize(account, 'SEND_MESSAGE', store);
    return created(await chatGrant.issue(store.client, account.account_id, conversation.conversation_id, body.text, body.notice_version, replyGenerator.privateEnabled));
  }
  if (replyGenerator.training && method === 'POST' && path === '/api/v1/chat-provider-grants/revoke') {
    await store.client.query('UPDATE chat_provider_grants SET revoked_at=clock_timestamp() WHERE account_id=$1 AND revoked_at IS NULL AND expires_at>now()', [account.account_id]);
    return ok({revoked:true});
  }
  applyRawInteractionRetention(store, account);
  if (!context.closedTrialAccess) expireTrials(store, account);
  if (companion && method === 'GET' && path === '/api/v1/home-bootstrap') return emailCompanionHome(context, account);

  if (context.emailAuthenticated && context.emailRoomInputHandler && method==='POST' && path==='/api/v1/rooms/voice-preference') {
    const {setRoomVoiceConsent}=require('./production/email-room-voice-consent');
    return ok(await setRoomVoiceConsent(store,account.account_id,body));
  }

  const createRoomCallPath = method === 'POST' && /^\/api\/v1\/rooms\/([^/]+)\/calls$/.exec(path);
  const controlRoomCallPath = /^\/api\/v1\/room-calls\/([^/]+)(?:\/(interrupt|resume|end|lease))?$/.exec(path);
  const playedRoomCallPath = method === 'POST' && /^\/api\/v1\/calls\/([^/]+)\/played$/.exec(path);
  if (createRoomCallPath || playedRoomCallPath || (controlRoomCallPath && ((method === 'GET' && !controlRoomCallPath[2]) || (method === 'POST' && controlRoomCallPath[2])))) {
    const operation = createRoomCallPath ? 'create' : playedRoomCallPath ? 'played' : controlRoomCallPath[2] || 'get';
    if (['create','resume'].includes(operation) && !roomCallsAvailable(context,account.account_id)) throw apiError(404,'ROUTE_NOT_FOUND','接口不存在');
    if (body && ['voice_id','voiceId','voices'].some(key => Object.hasOwn(body,key))) throw apiError(400,'VOICE_SNAPSHOT_SERVER_ONLY','音色由服务端授权配置决定');
    if (context.emailAuthenticated && ['create','resume'].includes(operation)) {
      await require('./production/email-room-voice-consent').requireRoomVoiceConsent(store,account.account_id);
      if (!hasRoomSpeechMinutes(store,account.account_id)) throw apiError(403,'ROOM_VOICE_MINUTES_REQUIRED','本次通话的订阅语音分钟不足，可以继续文字聊天。');
    }
    const service = createRoomCallService({store,voiceResolver:context.roomVoiceResolver,onPlayed:(scoped,request)=>commitPlayedRoomMedia(scoped,request,context.roomMediaDeps)});
    try {
      const value = await service[operation]({accountId:account.account_id,roomId:createRoomCallPath?.[1],callId:playedRoomCallPath?.[1] || controlRoomCallPath?.[1],expectedEpoch:body?.expected_epoch,turnId:body?.turn_id,speakerId:body?.speaker_id,segmentSeq:body?.segment_seq,reason:body?.reason,idempotencyKey:req.headers['idempotency-key']});
      return operation === 'create' ? created({call:value,media_connected:false}) : ok(['interrupt','played'].includes(operation) ? value : {call:value});
    } catch (error) {
      if (!error.code || !Number.isInteger(error.status)) throw error;
      // Expiry/revocation can end the call. Return the domain error as a result
      // so the surrounding account transaction commits that protective state.
      return {status:error.status,body:{error:{code:error.code,message:error.message,request_id:requestId,retryable:false}}};
    }
  }

  if (method === 'GET' && path === '/api/v1/share-grants') {
    authorize(account, 'DATA_RIGHTS', store);
    return ok({grants:listShareGrants(store,account.account_id)});
  }
  if (method === 'POST' && (path === '/api/v1/share-grants' || /^\/api\/v1\/share-grants\/[^/]+\/revoke$/.test(path))) {
    const revoke=path.endsWith('/revoke');
    if (!revoke && (process.env.QIYU_ROOMS !== 'enabled' || trialAuthEnabled)) throw apiError(404,'ROUTE_NOT_FOUND','接口不存在');
    authorize(account,revoke?'DATA_RIGHTS':'SEND_MESSAGE',store);
    return idempotent(context,account,()=>revoke ? ok({grant:revokeShareGrantFromBody(store,account.account_id,path.split('/')[4],body)}) : created({grant:createShareGrantFromBody(store,account.account_id,body)}));
  }

  if (method === 'GET' && path === '/api/v1/rooms/catalog') {
    if (!roomAvailableForAccount(context, account)) throw apiError(404, 'ROUTE_NOT_FOUND', '接口不存在');
    const voiceEnabled = roomCallsAvailable(context,account.account_id) && roomMediaReady(context);
    const consent = context.emailAuthenticated ? require('./production/email-room-voice-consent') : null;
    return ok({ enabled: true, development: !context.emailAuthenticated, generation_enabled: context.interactionRuntime.capabilities.room, voice_enabled: voiceEnabled,reading_enabled:Boolean(consent&&voiceEnabled),
      ...(consent ? {voice_minutes_available:voiceEnabled && hasRoomSpeechMinutes(store,account.account_id),
        voice_preference:{version:consent.version, enabled:await consent.hasRoomVoiceConsent(store,account.account_id)}} : {}) });
  }
  if (method === 'GET' && /^\/api\/v1\/rooms\/[^/]+\/events$/.test(path)) {
    authorize(account, 'DATA_RIGHTS', store);
    const replay = readRoomEvents(store, { accountId:account.account_id,roomId:path.split('/')[4],...roomEventOptions(url.searchParams,req.headers['last-event-id']) });
    return {status:200,sse:{events:[...replay.events.map(event => ({id:event.event_seq,event:event.type,data:{room_id:event.room_id,event_seq:event.event_seq,...event.payload}})),{event:'room.replay.completed',data:{next_after_seq:replay.next_after_seq,has_more:replay.has_more,last_event_seq:replay.last_event_seq}}]}};
  }
  if(method==='GET'&&/^\/api\/v1\/rooms\/[^/]+\/reply-streams$/.test(path)){
    authorize(account,'DATA_RIGHTS',store);const roomId=path.split('/')[4];const room=store.companionRooms.get(roomId);
    if(!room||room.account_id!==account.account_id)throw apiError(404,'RESOURCE_NOT_FOUND','房间不存在');
    return ok({streams:context.interactionRuntime.readReplyStreams(store,{accountId:account.account_id,roomId})});
  }
  if (method === 'GET' && path === '/api/v1/rooms') {
    authorize(account, 'DATA_RIGHTS', store);
    const options = roomListOptions(url.searchParams);
    const rows = store.roomListRows || [...store.companionRooms.values()].filter(item => item.account_id === account.account_id && (!options.before || item.room_id < options.before)).sort((a,b) => b.room_id.localeCompare(a.room_id));
    const rooms = rows.slice(0,options.limit).map(({room_id,participant_ids,domain,state,epoch,version}) => ({room_id,participant_ids,domain,state,epoch,version}));
    return ok({ rooms, next_cursor: rows.length > options.limit ? rooms.at(-1).room_id : null });
  }
  if (method === 'GET' && /^\/api\/v1\/rooms\/[^/]+$/.test(path)) {
    authorize(account, 'DATA_RIGHTS', store);
    const room = store.companionRooms.get(path.split('/')[4]);
    if (!room || room.account_id !== account.account_id) throw apiError(404, 'RESOURCE_NOT_FOUND', '房间不存在');
    const turn = [...store.companionRoomTurns.values()].find(item => item.account_id === account.account_id && item.room_id === room.room_id && item.epoch === room.epoch && ['PENDING','LEASED'].includes(item.state));
    const selectedTurn = url.searchParams.get('turn_id') ? store.companionRoomTurns.get(url.searchParams.get('turn_id')) : turn;
    const lastTurn = selectedTurn?.account_id === account.account_id && selectedTurn.room_id === room.room_id ? {turn_id:selectedTurn.turn_id,state:selectedTurn.state,epoch:selectedTurn.epoch,error_code:selectedTurn.error_code || null} : null;
    return ok({ room, messages: roomContext(store, { accountId: account.account_id, roomId: room.room_id, speakerId: room.participant_ids[0], includeShared:false }), pending_turn: turn ? {turn_id:turn.turn_id,state:turn.state,epoch:turn.epoch,error_code:turn.error_code || null} : null, last_turn: lastTurn });
  }
  if (method === 'POST' && (path === '/api/v1/rooms' || /^\/api\/v1\/rooms\/[^/]+\/(?:messages|stop)$/.test(path))) {
    const isStop = path.endsWith('/stop');
    if (!isStop && (!roomAvailableForAccount(context, account))) throw apiError(404, 'ROUTE_NOT_FOUND', '接口不存在');
    authorize(account, isStop || path.endsWith('/messages') ? 'DATA_RIGHTS' : 'SEND_MESSAGE', store);
    return idempotent(context, account, () => {
      if (path === '/api/v1/rooms') return created({ room: createRoom(store, { accountId: account.account_id, characterIds: body?.member_character_ids }) });
      const roomId = path.split('/')[4];
      if (isStop) {
        const room = store.companionRooms.get(roomId);
        if (!room || room.account_id !== account.account_id) throw apiError(404, 'RESOURCE_NOT_FOUND', '房间不存在');
        if (!Number.isInteger(body?.expected_epoch) || body.expected_epoch !== room.epoch) throw apiError(409, 'VERSION_CONFLICT', '房间轮次已更新');
        return ok({ room: stopRoom(store, { accountId: account.account_id, roomId }) });
      }
      return executeRoomMessage(context, account, roomId, body);
    });
  }

  if (method === 'GET' && path === '/api/v1/journal-active-job') {
    authorize(account, 'DATA_RIGHTS', store);
    const scope=journalRecoveryOptions(url.searchParams);
    if(Object.hasOwn(store,'journalRecoveryJob'))return ok({job:store.journalRecoveryJob?getJournalJob(store,{accountId:account.account_id,jobId:store.journalRecoveryJob.job_id}):null});
    const candidates=[...store.companionJobs.values()].filter(job=>job.account_id===account.account_id&&job.kind==='JOURNAL_GENERATE'&&['PENDING','RUNNING'].includes(job.state)&&job.domain===scope.domain&&(scope.domain==='ROOM_REAL'?job.room_id===scope.ownerId:job.character_id===scope.ownerId));
    const matches=candidates.filter(job=>scope.domain!=='FICTION'||Array.isArray(job.sources)&&job.sources.length>0&&job.sources.every(ref=>{const m=store.companionActivityMessages.get(ref.source_id);return ref.source_type==='ACTIVITY_MESSAGE'&&m?.account_id===account.account_id&&m.character_id===scope.ownerId&&m.activity_id===scope.activityId&&m.domain==='FICTION';}));
    matches.sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at)||b.job_id.localeCompare(a.job_id));
    return ok({job:matches.length?getJournalJob(store,{accountId:account.account_id,jobId:matches[0].job_id}):null});
  }
  if (method === 'GET' && /^\/api\/v1\/companion-jobs\/[^/]+$/.test(path)) {
    authorize(account, 'DATA_RIGHTS', store);
    return ok({ job: publicCompanionJob(store, account.account_id, path.split('/')[4]) });
  }
  if (method === 'GET' && path === '/api/v1/journal-entries/catalog') {
    if (!journalAvailableForAccount(context, account)) throw apiError(404, 'ROUTE_NOT_FOUND', '接口不存在');
    return ok({ enabled:true, development:!context.emailAuthenticated, generation_enabled:context.interactionRuntime.capabilities.journal, source_types:['MESSAGE','RELATIONSHIP_ASSET','LIFE_EVENT','ACTIVITY_MESSAGE','ROOM_MESSAGE'] });
  }
  if (method === 'POST' && /^\/api\/v1\/companion-jobs\/[^/]+\/cancel$/.test(path)) {
    authorize(account, 'DATA_RIGHTS', store);
    return idempotent(context, account, () => ok({ job: cancelJournalJob(store, { accountId: account.account_id, jobId: path.split('/')[4], expectedVersion: body?.expected_version }) }));
  }
  if (method === 'GET' && path === '/api/v1/journal-entries') {
    authorize(account, 'DATA_RIGHTS', store);
    const options = journalListOptions(url.searchParams);
    const owner = options.roomId ? store.companionRooms.get(options.roomId) : store.characters.get(options.characterId);
    if (!owner || owner.account_id !== account.account_id || owner.deleted_at || owner.status === 'DELETED') throw apiError(404, 'RESOURCE_NOT_FOUND', '记录归属不存在');
    const rows = store.journalListRows ?? [...store.companionJournalEntries.values()]
      .filter(item => item.account_id === account.account_id && (options.roomId?item.room_id===options.roomId:item.character_id === options.characterId) && item.state !== 'DELETED')
      .sort((a,b) => Date.parse(b.created_at)-Date.parse(a.created_at) || b.entry_id.localeCompare(a.entry_id))
      .filter(item => !options.before || Date.parse(item.created_at)<Date.parse(options.before.created_at) || (Date.parse(item.created_at)===Date.parse(options.before.created_at) && item.entry_id<options.before.entry_id))
      .slice(0,options.limit+1);
    return ok(journalListPage(rows,options.limit));
  }
  if (method === 'POST' && path === '/api/v1/journal-entries') {
    if (!journalAvailableForAccount(context, account)) throw apiError(404, 'ROUTE_NOT_FOUND', '接口不存在');
    authorize(account, 'SEND_MESSAGE', store);
    if (context.emailAuthenticated) {
      await requireEmailTextAccess(store,account.account_id);
    }
    return idempotent(context, account, () => {
      if(body?.room_id && body?.character_id)throw apiError(400,'JOURNAL_SCOPE_INVALID','请选择一个角色或房间');
      const options = body?.room_id ? {accountId:account.account_id,roomId:body.room_id,domain:body.domain||'ROOM_REAL'} : {accountId:account.account_id,characterId:resolveCharacterScope(store,account.account_id,{characterId:body?.character_id}).character.character_id,domain:body?.domain||'PRIVATE_REAL'};
      const sources = resolveJournalSources(store, { ...options, sourceIds: body?.source_ids });
      if (sources.some(s=>s.source_type==='ACTIVITY_MESSAGE' && store.companionActivities.get(store.companionActivityMessages.get(s.source_id)?.activity_id)?.story_protocol==='STORY_GRAPH_V2')) throw apiError(409,'STORY_MANUAL_JOURNAL_ONLY','请在剧场中亲自撰写感想');
      const job = enqueueJournalJob(store, { ...options, sources, sourceResolver: journalSourceResolver(store, options) });
      scheduleInteraction(context, 'journal', { accountId: account.account_id, jobId: job.job_id });
      return accepted({ job_id: job.job_id, job });
    });
  }
  if (['GET', 'PATCH'].includes(method) && /^\/api\/v1\/journal-entries\/[^/]+$/.test(path)) {
    authorize(account, 'DATA_RIGHTS', store);
    const entryId = path.split('/')[4];
    const entry = store.companionJournalEntries.get(entryId);
    if (!entry || entry.account_id !== account.account_id) throw apiError(404, 'RESOURCE_NOT_FOUND', '记录不存在');
    const options = { accountId: account.account_id, characterId: entry.character_id, roomId:entry.room_id, entryId, domain: entry.domain };
    const sourceResolver = journalSourceResolver(store, options);
    if (method === 'GET') return ok({ entry: readJournal(store, { ...options, sourceResolver }) });
    return idempotent(context, account, () => {
      if (!Number.isInteger(body?.expected_version) || (body.save !== undefined && typeof body.save !== 'boolean') || (!body.paragraphs && !body.save)) throw apiError(400, 'VALIDATION_ERROR', '请提交编辑内容或保存操作');
      if (body.paragraphs && !Array.isArray(body.paragraphs)) throw apiError(400, 'VALIDATION_ERROR', '段落格式不正确');
      const paragraphs = body.paragraphs?.map(paragraph => {
        const original = paragraph && entry.paragraphs.find(item => item.paragraph_id === paragraph.paragraph_id);
        const unchanged = original && paragraph.text === original.text && JSON.stringify(paragraph.source_keys) === JSON.stringify(original.source_keys);
        // Editing is user authorship; a client cannot certify newly written text as sourced fact.
        return paragraph && { ...paragraph, kind: unchanged ? original.kind : 'USER_AUTHORED' };
      });
      let edited = paragraphs ? editJournal(store, { ...options, expectedVersion: body.expected_version, paragraphs, sourceResolver }) : entry;
      if (body.save) edited = saveJournal(store, { ...options, expectedVersion: body.paragraphs ? edited.version : body.expected_version, sourceResolver });
      return ok({ entry: edited });
    });
  }

  if (method === 'GET' && path === '/api/v1/activities/catalog') {
    if (!activitiesAvailableForAccount(context, account)) throw apiError(404, 'ROUTE_NOT_FOUND', '接口不存在');
    authorize(account, 'DATA_RIGHTS', store);
    return ok({ catalog: activityCatalog({ chainEnabled: context.interactionRuntime.capabilities.chain, storyRegistry: context.interactionStoryRegistry, releaseContent:context.emailActivityContent }), development: !context.emailAuthenticated });
  }
  if (method === 'GET' && /^\/api\/v1\/activities\/[^/]+\/messages$/.test(path)) {
    authorize(account, 'DATA_RIGHTS', store);
    const activity = ownActivity(store, account.account_id, path.split('/')[4]);
    if (activity.story_protocol==='STORY_GRAPH_V2') throw apiError(409,'STORY_V2_REQUIRED','请通过剧场读取本局记录');
    const page = activityMessagePage(url.searchParams);
    const rows = [...store.companionActivityMessages.values()].filter(item => item.account_id === account.account_id && item.activity_id === activity.activity_id && item.seq > page.afterSeq && item.state === 'COMMITTED' && !item.deleted_at && !item.revoked_at && Date.parse(item.retention_expires_at) > Date.now()).sort((a,b) => a.seq-b.seq);
    const messages = rows.slice(0,page.limit).map(({message_id,activity_id,character_id,domain,seq,actor,text,version,created_at}) => ({message_id,activity_id,character_id,domain,seq,actor,text,version,created_at}));
    return ok({ messages, next_after_seq: rows.length > page.limit ? messages.at(-1).seq : null });
  }
  if (method === 'GET' && path === '/api/v1/activities') {
    authorize(account, 'DATA_RIGHTS', store);
    const character = resolveCharacterScope(store, account.account_id, { characterId: url.searchParams.get('character_id') }).character;
    const activity = [...store.companionActivities.values()].find(item => item.account_id === account.account_id && item.character_id === character.character_id && ['READY', 'ACTIVE', 'PAUSED'].includes(item.state));
    return ok({ activity: activity ? publicActivity(activity) : null, job: currentActivityJob(store,activity) });
  }
  if (method === 'GET' && /^\/api\/v1\/activities\/[^/]+$/.test(path)) {
    authorize(account, 'DATA_RIGHTS', store);
    const activity=ownActivity(store, account.account_id, path.split('/')[4]);
    return ok({ activity: publicActivity(activity), job: currentActivityJob(store,activity) });
  }
  if (method === 'POST' && (path === '/api/v1/activities' || /^\/api\/v1\/activities\/[^/]+\/actions$/.test(path))) {
    if (!activitiesAvailableForAccount(context, account)) throw apiError(404, 'ROUTE_NOT_FOUND', '接口不存在');
    authorize(account, 'SEND_MESSAGE', store);
    if (context.emailAuthenticated && ['USER_LINE','RESUME'].includes(body?.action) && path.endsWith('/actions') &&
        ownActivity(store, account.account_id, path.split('/')[4]).type==='CHAIN') {
      await requireEmailTextAccess(store,account.account_id);
    }
    return idempotent(context, account, () => {
      if (path === '/api/v1/activities') return created({ activity: createActivity(store, account.account_id, body, { storyRegistry: context.interactionStoryRegistry, releaseContent:context.emailActivityContent }) });
      const result = actActivity(store, account.account_id, path.split('/')[4], body);
      if (result.job) scheduleInteraction(context, 'chain', { accountId: account.account_id, jobId: result.job.job_id });
      return result.job ? accepted(result) : ok(result);
    });
  }

  if(method==='POST'&&/^\/api\/v1\/characters\/[^/]+\/deletion$/.test(path)){
    if(process.env.QIYU_CHARACTER_LIFECYCLE!=='enabled')throw apiError(404,'ROUTE_NOT_FOUND','接口不存在');
    authorize(account,'DATA_RIGHTS',store);
    if(!body||Object.keys(body).some(k=>!['expected_version','confirm'].includes(k))||body.confirm!==true||!Number.isSafeInteger(body.expected_version)||body.expected_version<1)throw apiError(400,'VALIDATION_ERROR','请确认删除并提供角色版本');
    return idempotent(context,account,async()=>{
      const characterId=path.split('/')[4],sessions=[...realtimeRegistry.sessions.values()].filter(session=>session.accountId===account.account_id&&!session.closed&&store.conversations.get(session.conversationId)?.character_id===characterId);
      const job=require('./domain/character-deletion').requestCharacterDeletion(store,{accountId:account.account_id,characterId,expectedVersion:body.expected_version});
      const close=()=>Promise.all(sessions.map(session=>realtimeRegistry.close(session,'CHARACTER_DELETED')));if(store.onCommit)store.onCommit(close);else await close();
      return accepted({deletion_job:{deletion_job_id:job.deletion_job_id,character_id:job.character_id,scope:job.scope,state:job.state,physical_cleanup_state:job.physical_cleanup_state}});
    });
  }
  if (method === 'POST' && /^\/api\/v1\/characters\/[^/]+\/(archive|restore)$/.test(path)) return idempotent(context, account, async () => {
    if (process.env.QIYU_CHARACTER_LIFECYCLE !== 'enabled') throw apiError(404, 'ROUTE_NOT_FOUND', '接口不存在');
    authorize(account, path.endsWith('/restore') ? 'CREATE_CHARACTER' : 'DATA_RIGHTS', store);
    const id = path.split('/')[4];
    const realtimeSessions = [...realtimeRegistry.sessions.values()].filter(session => session.accountId === account.account_id && !session.closed && store.conversations.get(session.conversationId)?.character_id === id);
    const result = ok({ character: publicCharacter(changeCharacterState(store, account.account_id, id, path.split('/')[5], body?.expected_version, { capacity: characterCapacityForAccount(account.account_id, { emailAuthenticated: context.emailAuthenticated,membership:store.cnMembership }), stopActiveCalls: () => {
      for (const call of store.callSessions.values()) {
        if (call.account_id === account.account_id && call.character_id === id && call.state === 'ACTIVE') endVoiceCall(store, account, `/api/v1/calls/${call.call_id}/end`, summaryGenerator);
      }
    } })) });
    if (path.endsWith('/archive')) {
      const closeRealtime = () => Promise.all(realtimeSessions.map(session => realtimeRegistry.close(session, 'CHARACTER_ARCHIVED')));
      if (store.onCommit) store.onCommit(closeRealtime);
      else await closeRealtime();
    }
    return result;
  });
  if (account.account_status !== 'OPEN' && method === 'POST' && /^\/api\/v1\/conversations\/[^/]+\/(messages|calls|realtime-calls|context-images|asr-jobs|resume)$/.test(path)) authorize(account,'SEND_MESSAGE',store);
  if (method === 'POST' && /^\/api\/v1\/conversations\/[^/]+\/(messages|calls|realtime-calls|context-images|asr-jobs|resume)$/.test(path)) resolveCharacterScope(store, account.account_id, { conversationId: path.split('/')[4] });
  if (['POST', 'PATCH', 'PUT'].includes(method) && path !== '/api/v1/characters/imports' && /^\/api\/v1\/characters\/[^/]+(?:\/|$)/.test(path)) resolveCharacterScope(store, account.account_id, { characterId: path.split('/')[4] });
  if (method === 'GET' && path === '/api/v1/dev/session') return ok(publicAccount(account, (context.emailLogin || context.emailSessionReader) ? 'email-otp' : undefined));
  if (method === 'GET' && path === '/api/v1/subscription/catalog') return ok({
    catalog: context.cnMembership ? {currency:'CNY',plans:[require('./domain/cn-membership').PLAN],policy:'CN_MONTH_MANUAL'} : SUBSCRIPTION_CATALOG,
    development_offer_tracking: Boolean(!trialAuthEnabled && store.client && TOKENS.has(String(req.headers.authorization || '').replace(/^Bearer\s+/i, '')) &&
      ['development', 'test'].includes(process.env.NODE_ENV))
  });
  if (method === 'GET' && path === '/api/v1/subscriptions/current') return context.closedTrialAccess ? ok({ subscription: null, trial: { state: 'CLOSED_TRIAL', eligible: false, phase: 'UNLIMITED', period_end: null }, access_policy: 'CLOSED_TRIAL_FULL_ACCESS', trial_product: null }) : currentSubscription(store, account);
  if (method === 'POST' && path === '/api/v1/subscription-trials') return idempotent(context, account, () => {
    if (!context.closedTrialAccess) return startTrial(store, account);
    authorize(account, 'START_TRIAL', store);
    return ok({ trial: { state: 'CLOSED_TRIAL', period_end: null }, note: '封闭试用已直接开放全部功能，无需领取体验。' });
  });
  if (trialAuthEnabled && method === 'POST' && path === '/api/v1/checkout-sessions') throw apiError(403, 'PAYMENT_DISABLED', '封闭试用免费开放，无需购买订阅');
  if (method === 'POST' && path === '/api/v1/checkout-sessions') return idempotent(context, account, () => createCheckoutSession(store, account, body));
  if (method === 'POST' && /^\/api\/v1\/subscriptions\/[^/]+\/cancel-renewal$/.test(path)) return idempotent(context, account, () => cancelRenewal(store, account, path));
  if (method === 'GET' && path === '/api/v1/entitlements') return entitlementsView(store, account, imageEntitlementService);
  if (method === 'GET' && path === '/api/v1/usage/daily') return ok({ usage: currentDailyChatUsage(store, account.account_id) });
  if (method === 'GET' && path === '/api/v1/development/operation-metrics') return ok({ metrics: ownOperationMetrics(store, account.account_id) });
  if (method === 'GET' && path === '/api/v1/trial-feedback') return ok({ feedback: ownTrialFeedback(store, account.account_id) });
  if (method === 'POST' && path === '/api/v1/trial-feedback') return idempotent(context, account, () => createTrialFeedback(store, account, body));
  if (method === 'GET' && path === '/api/v1/required-notices') return ok({ notices: [publicNotice(store.noticeFor(account.account_id))] });
  if (method === 'POST' && /^\/api\/v1\/required-notices\/[^/]+\/displayed$/.test(path)) {
    return idempotent(context, account, () => displayNotice(store, account, path, body));
  }
  if (method === 'POST' && path === '/api/v1/age/declarations') {
    if (context.emailAuthenticated) return emailAgeAction(context, account, false);
    return idempotent(context, account, () => declareAge(account, body));
  }
  if (method === 'POST' && path === '/api/v1/age/appeals' && context.emailAuthenticated) return emailAgeAction(context, account, true);
  if (method === 'POST' && path === '/api/v1/age/appeals') return idempotent(context, account, () => requestAgeAppeal(account));
  if (method === 'GET' && path === '/api/v1/age/status') return ok(context.emailAuthenticated ? emailAgeStatus(account) : ageStatus(account));
  if(method==='POST' && (path==='/api/v1/characters/imports'||(path==='/api/v1/characters'&&body?.import_id)) &&
     context.roleCreation && !require('./role-creation').switches(context.roleCreation,account.account_id).oc_import){
    throw apiError(503,'DEPENDENCY_UNAVAILABLE','暂不受理角色导入，请手动填写。');
  }
  if (method === 'POST' && path === '/api/v1/characters') {
    return idempotent(context, account, () => createCharacter(store, account, body, { emailAuthenticated: context.emailAuthenticated }));
  }
  if (method === 'POST' && path === '/api/v1/characters/imports') return idempotent(context, account, () => createOcImport(store, account, body));
  if (method === 'GET' && /^\/api\/v1\/content-rights-reviews\/[^/]+$/.test(path)) return getContentRightsReview(store, account, path);
  if (method === 'POST' && /^\/api\/v1\/content-rights-reviews\/[^/]+\/appeals$/.test(path)) return idempotent(context, account, () => appealContentRightsReview(store, account, path, body));
  if (method === 'GET' && path === '/api/v1/characters') {
    const capacity = characterCapacityForAccount(account.account_id, { emailAuthenticated: context.emailAuthenticated,membership:store.cnMembership });
    const activeCount = [...store.characters.values()].filter(item => item.account_id === account.account_id && item.status === 'ACTIVE' && !item.deleted_at).length;
    const characters=ownCharacters(store,account.account_id);
    return ok({ characters, character_management: {
      active_capacity: capacity, active_count: activeCount,
      available_slots: Math.max(0, capacity - activeCount),
      lifecycle_enabled: !companion && process.env.QIYU_CHARACTER_LIFECYCLE === 'enabled',
      ...emailArchive.management(context,account.account_id,capacity,characters),
    } });
  }
  if (method === 'GET' && /^\/api\/v1\/characters\/[^/]+\/world-state$/.test(path)) return getWorldState(store, account, path);
  if (method === 'PATCH' && /^\/api\/v1\/characters\/[^/]+\/world-state$/.test(path)) return idempotent(context, account, () => updateWorldState(store, account, path, body));
  if (method === 'POST' && /^\/api\/v1\/characters\/[^/]+\/world-state\/reset$/.test(path)) return idempotent(context, account, () => resetWorldState(store, account, path));
  if (method === 'GET' && /^\/api\/v1\/characters\/[^/]+$/.test(path)) return getCharacter(store, account, path);
  if (method === 'POST' && /^\/api\/v1\/characters\/[^/]+\/persona-versions$/.test(path)) return idempotent(context, account, () => createPersonaDraft(store, account, path, body));
  if (method === 'POST' && /^\/api\/v1\/characters\/[^/]+\/persona-versions\/\d+\/restore$/.test(path)) return idempotent(context, account, () => restoreOwnPersonaVersion(store, account, path, body));
  if (method === 'PATCH' && /^\/api\/v1\/characters\/[^/]+$/.test(path)) return idempotent(context, account, () => updateCharacter(store, account, path, body));
  if (method === 'GET' && path === '/api/v1/conversations') return ok({ conversations: ownConversations(store, account.account_id) });
  if (method === 'POST' && path === '/api/v1/conversations') {
    return idempotent(context, account, () => createConversation(store, account, body));
  }
  if (method === 'GET' && /^\/api\/v1\/conversations\/[^/]+\/messages$/.test(path)) return listMessages(store, account, path, url);
  if (method === 'GET' && /^\/api\/v1\/messages\/[^/]+$/.test(path)) return getMessage(store, account, path);
  if (['GET','PUT'].includes(method) && /^\/api\/v1\/characters\/[^/]+\/preferences$/.test(path)) {
    const guarded=context.roleCreation && (require('./role-creation').switches(context.roleCreation,account.account_id).adjustment ||
      require('./role-creation/context').state(store,account.account_id)?.presentations.has(path.split('/')[4]));
    if (method==='GET') return getPreferences(store,account,path,guarded);
    return idempotent(context,account,()=>updatePreferences(store,account,path,body,guarded));
  }
  if (method === 'POST' && /^\/api\/v1\/messages\/[^/]+\/feedback$/.test(path)) return idempotent(context, account, () => createMessageFeedback(store, account, path, body, skillDistiller));
  if (method === 'GET' && /^\/api\/v1\/conversation-streams\/[^/]+$/.test(path)) return getConversationStream(store, account, path, requestId, streamingReplyGenerator, replyGenerator, textModerator, embeddingProvider, devFlags || null,context.roleCreation);
  if (method === 'DELETE' && /^\/api\/v1\/conversations\/[^/]+$/.test(path)) return idempotent(context, account, () => {
      if (body?.impact_version !== undefined) require('./domain/memory-deletion').assertMemoryDeletionImpact(store, account, 'CONVERSATION', path.split('/')[4], body.impact_version);
      return deleteConversation(store, account, path);
    });
  if (method === 'POST' && /^\/api\/v1\/conversations\/[^/]+\/pause$/.test(path)) return idempotent(context, account, () => pauseConversation(store, account, path));
  if (method === 'POST' && /^\/api\/v1\/conversations\/[^/]+\/resume$/.test(path)) return idempotent(context, account, () => resumeConversation(store, account, path));
  if (method === 'POST' && /^\/api\/v1\/conversations\/[^/]+\/realtime-calls$/.test(path)) {
    if (!realtimeCallEnabled || !realtimeProvider) throw apiError(503, 'REALTIME_PROVIDER_UNAVAILABLE', '实时语音未配置');
    if (!context.realtimeAccess) throw apiError(503, 'REALTIME_TRIAL_ONLY', '请登录后使用实时语音');
    if (typeof textModerator !== 'function') throw apiError(503, 'REALTIME_MODERATION_REQUIRED', '实时语音审核服务未配置');
    return idempotent(context, account, async () => {
      const conversation = ownConversation(store, account.account_id, path.split('/')[4]);
      requireOpenConversation(conversation); authorize(account, 'VOICE_CALL', store); authorize(account, 'SEND_MESSAGE', store);
      if ([...store.callSessions.values()].some((call) => call.account_id === account.account_id && call.state === 'ACTIVE')) throw apiError(409, 'CALL_ALREADY_ACTIVE', '已有进行中的通话');
      const contextPack = await buildContextPack(store, account, conversation, '', null, devFlags, null, context.summaryReadEnabled, { nativeRealtime: true });
      // Only these fields are actually sent to the native model. ContextPack
      // also contains clipped sources and metadata that must not consume quota.
      const mappedPrompt = providerSessionContext(contextPack);
      const promptText = JSON.stringify({ instructions: mappedPrompt.instructions, context: mappedPrompt.context, speaking_style: mappedPrompt.speakingStyle });
      let reservation;
      try { reservation = reserveDailyChatUsage(store, { accountId: account.account_id, countRound:!store.cnMembership, estimatedInputTokens: estimateInputTokens(promptText + '语'.repeat(2000)) }); }
      catch (error) { throw dailyUsageApiError(error); }
      let newSession;
      try {
        const voiceTicket = await cnUsage.reserveVoice(store,REALTIME_MAX_DURATION_MS);
        const session = realtimeRegistry.create({ accountId: account.account_id, conversationId: conversation.conversation_id, context: { ...contextPack, safety_mode: account.safety_mode }, reservation, pendingCommit: Boolean(context.pendingRealtimeSessions), maxDurationMs:voiceTicket?.maxDurationMs });
        session.voiceTicket = voiceTicket;
        newSession = session;
        context.pendingRealtimeSessions?.push(session);
        session.tokenBudget = reservation.reservation_tokens;
        session.promptBytes = Buffer.byteLength(promptText, 'utf8');
        session.dialogueBytes = 0;
        session.inputTokenEstimate = Math.ceil(session.promptBytes / 2);
        session.accessSnapshot = { accountId: account.account_id, conversationId: conversation.conversation_id, characterId: conversation.character_id,
          revocationEpoch: account.revocation_epoch, characterVersion: contextPack.character?.version, realtimeContextVersion: account.realtime_context_version, voiceGrant };
        session.memoryStamp = admitMemoryTurn(account);
        session.initialMemoryScope = v41Scope.snapshot(store,account,conversation);
        if (session.initialMemoryScope && !session.initialMemoryScope.readable) session.memoryStamp.v41=session.initialMemoryScope;
        session.summaryReadEnabled = context.summaryReadEnabled;
        bindRealtimeSources(store, session, mappedPrompt.sourceSelection);
        session.revision = realtimeRevision(store, session);
        return created({ session_id: session.id, mode: 'native-realtime', stream_url: `/api/v1/realtime-calls/${session.id}/stream`, ...context.realtimeMediaTransport.issue(session), max_duration_ms: session.maxDurationMs, max_responses: null, input_format: 'pcm_s16le', sample_rate: 16000, input_moderation_scope: 'display-and-persistence-only', usage_policy: voiceTicket ? 'cn-voice-seconds-and-input-tokens' : 'closed-trial-no-media-charge-conservative-daily-token-reservation' });
      } catch (error) { if (newSession) realtimeRegistry.discardUncommitted(newSession); releaseDailyChatUsage(store, reservation); throw error; }
    });
  }
  if (method === 'GET' && /^\/api\/v1\/realtime-calls\/[^/]+\/stream$/.test(path)) {
    const session = realtimeRegistry.own(account.account_id, path.split('/')[4]);
    return { status: 200, sseLive: { produce: (emit, signal) => realtimeRegistry.connect(session, emit, signal) } };
  }
  if (method === 'POST' && /^\/api\/v1\/realtime-calls\/[^/]+\/end$/.test(path)) {
    const session = realtimeRegistry.own(account.account_id, path.split('/')[4]);
    // Settlement starts its own short account transaction after this request commits.
    setImmediate(() => realtimeRegistry.close(session, 'USER_HANGUP'));
    return ok({ session_id: session.id, closing: true });
  }
  // 1:1 通话路由：创建路由受 voiceCallEnabled 灰度（其余路由不设门，存量通话
  // 在灰度关闭后仍可结束/恢复对账）。回合编排与计费全在每回合 SSE produce 内
  //（域层 call-turn-engine），路由层只做状态机推进与一次性令牌签发。
  const callProviders = { summaryReadEnabled: context.summaryReadEnabled, summaryGenerator, asrTranscriber, ttsGenerator, streamingReplyGenerator, replyGenerator, textModerator, embeddingProvider, mediaStore, closedTrial: context.closedTrialAccess };
  if (method === 'POST' && /^\/api\/v1\/conversations\/[^/]+\/calls$/.test(path)) {
    if (!voiceCallEnabled) throw apiError(404, 'VOICE_CALL_DISABLED', '通话功能未开放');
    return idempotent(context, account, () => {
      if ([...realtimeRegistry.sessions.values()].some((session) => session.accountId === account.account_id && !session.closed)) throw apiError(409, 'CALL_ALREADY_ACTIVE', '已有进行中的实时通话');
      return withCallApiErrors(() => startVoiceCall(store, account, path, callProviders));
    });
  }
  if (method === 'GET' && /^\/api\/v1\/calls\/[^/]+$/.test(path)) return withCallApiErrors(() => getVoiceCall(store, account, path, summaryGenerator));
  if (method === 'POST' && /^\/api\/v1\/calls\/[^/]+\/turns$/.test(path)) {
    return idempotent(context, account, () => withCallApiErrors(() => createVoiceCallTurn(store, account, path, summaryGenerator)));
  }
  if (method === 'POST' && /^\/api\/v1\/calls\/[^/]+\/turns\/[^/]+\/finalize$/.test(path)) {
    return idempotent(context, account, () => withCallApiErrors(() => finalizeVoiceCallTurn(store, account, path, summaryGenerator)));
  }
  if (method === 'GET' && /^\/api\/v1\/call-turn-streams\/[^/]+$/.test(path)) return getCallTurnStream(store, account, path, requestId, callProviders, devFlags || null);
  if (method === 'POST' && /^\/api\/v1\/calls\/[^/]+\/end$/.test(path)) {
    return idempotent(context, account, () => withCallApiErrors(() => endVoiceCall(store, account, path, summaryGenerator)));
  }
  if (method === 'POST' && /^\/api\/v1\/conversations\/[^/]+\/messages$/.test(path)) {
    return idempotent(context, account, async () => {
      const canChoose = !context.publicRequestPolicy || ['GET','POST'].every(method =>
        context.publicRequestPolicy({method, pathname:'/api/v1/privacy/automatic-memory', staticFile:false}));
      const send = () => sendMessage(store, account, path, body, replyGenerator, summaryEnabled ? summaryGenerator : null, textModerator, streamingReplyGenerator, embeddingProvider, imageStore, context.devFlags || null, context.summaryReadEnabled, canChoose,context.roleCreation,context.req.headers['x-memory-scope']==='v4.1');
      if (!replyGenerator.training) return send();
      // The shared send handler serves crisis responses locally before invoking any provider.
      if (typeof body?.content?.text === 'string' && (responseForExistingSafetyMode(account.safety_mode) || assessSafety(body.content.text.trim()))) return send();
      const grant = chatGrant.binding(account.account_id, path.split('/')[4], body?.content?.text, body?.grant_id, requestedContextImageIds(body?.attachments), body?.notice_version);
      await replyGenerator.claimGrant(grant);
      return chatGrant.context.run(grant, send);
    });
  }
  if (method === 'POST' && /^\/api\/v1\/conversations\/[^/]+\/context-images$/.test(path)) {
    return idempotent(context, account, () => createContextImage(store, account, path, body, imageModerator, imageStore));
  }
  if (method === 'POST' && /^\/api\/v1\/conversations\/[^/]+\/asr-jobs$/.test(path)) {
    return idempotent(context, account, () => createAsrJob(store, account, path, body, asrTranscriber, mediaStore, imageEntitlementService));
  }
  if (method === 'POST' && /^\/api\/v1\/characters\/[^/]+\/reference-images$/.test(path)) {
    return idempotent(context, account, () => createReferenceImage(store, account, path, body, imageModerator, imageStore));
  }
  if (method === 'GET' && /^\/api\/v1\/characters\/[^/]+\/reference-images$/.test(path)) return listReferenceImages(store, account, path);
  if (method === 'POST' && /^\/api\/v1\/characters\/[^/]+\/image-jobs$/.test(path)) {
    return idempotent(context, account, () => createImageJob(store, account, path, body, imageGenerator, imageStore, imageEntitlementService));
  }
  if (method === 'POST' && /^\/api\/v1\/image-jobs\/[^/]+\/refresh$/.test(path)) {
    return idempotent(context, account, () => refreshImageJob(store, account, path, imageGenerator, imageModerator, imageStore, imageResultFetcher, imageEntitlementService));
  }
  if (method === 'GET' && /^\/api\/v1\/image-jobs\/[^/]+$/.test(path)) return getImageJob(store, account, path);
  if (method === 'GET' && /^\/api\/v1\/asr-jobs\/[^/]+$/.test(path)) return getAsrJob(store, account, path);
  if (method === 'POST' && /^\/api\/v1\/asr-jobs\/[^/]+\/confirm$/.test(path)) {
    return idempotent(context, account, () => confirmAsrJob(store, account, path, body, mediaStore));
  }
  if (method === 'POST' && /^\/api\/v1\/messages\/[^/]+\/tts-jobs$/.test(path)) {
    return idempotent(context, account, () => createTtsJob(store, account, path, ttsGenerator, textModerator, mediaStore, imageEntitlementService, emotionJudge));
  }
  const readPrivateReply = privateReading && /^\/api\/v1\/messages\/[^/]+\/private-reading$/.test(path);
  if (method === 'POST' && (readPrivateReply || /^\/api\/v1\/messages\/[^/]+\/tts-stream$/.test(path))) {
    authorize(account, 'SYNTHESIZE_TTS', store);
    const source = ownAssistantMessage(store, account.account_id, path.split('/')[4]);
    const conversation = ownConversation(store, account.account_id, source.conversation_id);
    if (readPrivateReply) {
      if (Object.keys(body || {}).length) throw apiError(400,'VALIDATION_ERROR','仅接受已保存的角色回复');
      const character=store.characters.get(conversation.character_id);
      const generator=await privateReading(store, account.account_id, character);
      const cachedId=req.headers['x-qiyu-reading-asset'];
      if (typeof cachedId==='string' && source.retention_expires_at && Date.parse(source.retention_expires_at)>Date.now()
          && !source.shared_dependencies?.length) {
        const asset=store.mediaAssets.get(cachedId), job=asset && store.mediaJobs.get(asset.job_id);
        if (asset?.state==='AVAILABLE' && asset.account_id===account.account_id && asset.character_id===character.character_id
            && job?.source_message_id===source.message_id && job.state==='COMPLETED' && job.result_asset_id===cachedId
            && job.character_version===character.version && job.voice_id===generator.voiceProfile.voice_id
            && job.voice_version===generator.voiceProfile.voice_version && job.rights_review_id===generator.voiceProfile.rights_review_id
            && job.tts_text===truncateForTts(sanitizeTtsText(source.text))) {
          return {status:200,sse:{events:[
            {event:'tts.reuse',data:{asset_id:cachedId}},
            {event:'tts.completed',data:{tts_job:publicTtsJob(job)}}]}};
        }
      }
    } else if (typeof ttsGenerator !== 'function') throw apiError(503, 'TTS_NOT_ENABLED', '本地开发未显式启用 TTS');
    if (!req.headers['idempotency-key']) throw apiError(400, 'IDEMPOTENCY_KEY_REQUIRED', '写操作需要 Idempotency-Key');
    return { status: 200, sseLive: { produce: async (emit, signal) => {
      const run = async (scopedStore) => {
        const scopedAccount = scopedStore.account(account.account_id) || account;
        if (readPrivateReply) {
          const {rowCount}=await scopedStore.client.query(
            "SELECT 1 FROM messages m JOIN conversations c USING(conversation_id) WHERE m.message_id=$1 AND c.account_id=$2 " +
            "AND c.status<>'DELETED' AND m.actor='ASSISTANT' AND m.ai_generated AND m.deleted_at IS NULL " +
            "AND (m.retention_expires_at IS NULL OR m.retention_expires_at>now()) FOR SHARE OF m,c",
            [source.message_id,account.account_id]);
          if (!rowCount) throw apiError(410,'CONTENT_REVOKED','原回复已失效');
          ownAssistantMessage(scopedStore, account.account_id, source.message_id);
        }
        const entitlementService = withUnlimitedTrialVoice(scopedStore, context.imageEntitlementService || scopedStore.mediaEntitlementService || null, context.closedTrialAccess);
        const generator = readPrivateReply ? await privateReading(scopedStore, account.account_id, scopedStore.characters.get(conversation.character_id)) : ttsGenerator;
        let streamed = false;
        const sendAudio = bytes => {
          streamed = true;
          emit('tts.audio', {audio_base64:Buffer.from(bytes).toString('base64'), ai_generated:true, aigc_mark_version:AIGC_MARK_VERSION_AUDIO});
        };
        const result = await idempotent({ ...context, store: scopedStore }, scopedAccount, () =>
          createTtsJob(scopedStore, scopedAccount, path, generator, textModerator, mediaStore, entitlementService, null, {
            signal, onAudioSegment: sendAudio
          }));
        if (readPrivateReply && !streamed && result.body.tts_job.state === 'COMPLETED') {
          const asset = scopedStore.mediaAssets.get(result.body.tts_job.result_asset_id);
          if (!asset || asset.state !== 'AVAILABLE' || asset.account_id !== account.account_id ||
              asset.character_id !== conversation.character_id || result.body.tts_job.voice.rights_review_id !== generator.voiceProfile.rights_review_id) {
            throw apiError(410,'CONTENT_REVOKED','朗读音频已失效');
          }
          sendAudio(await mediaStore.readTtsAudio(asset.object_key));
        }
        emit('tts.completed', result.body);
      };
      if (typeof store.runDeferredAccountTransaction === 'function') await store.runDeferredAccountTransaction(run, { lockDailyUsage: true, ...(readPrivateReply ? {shareGrantScope:{conversationId:conversation.conversation_id}} : {}) });
      else await run(store);
    } } };
  }
  if (method === 'GET' && /^\/api\/v1\/tts-jobs\/[^/]+$/.test(path)) return getTtsJob(store, account, path);
  if (method === 'GET' && /^\/api\/v1\/media-assets\/[^/]+\/content$/.test(path)) {
    if (context.emailAuthenticated && imageStore?.objectPrefix==='qiyu/email/chat-images/' &&
        store.mediaAssets.get(path.split('/')[4])?.type!=='USER_CONTEXT_IMAGE') throw apiError(404,'RESOURCE_NOT_FOUND','图片不存在');
    return getMediaAssetContent(store, account, path, mediaStore, imageStore);
  }
  if (method === 'GET' && /^\/api\/v1\/media-assets\/[^/]+$/.test(path)) return getMediaAsset(store, account, path);
  if (method === 'DELETE' && /^\/api\/v1\/context-images\/[^/]+$/.test(path)) {
    const asset = store.mediaAssets.get(path.split('/')[4]);
    if (asset?.account_id !== account.account_id || asset?.media_type !== 'IMAGE' || asset?.type !== 'USER_CONTEXT_IMAGE') throw apiError(404, 'RESOURCE_NOT_FOUND', '图片不存在');
    return idempotent(context, account, () => deleteMediaAsset(store, account, path, mediaStore, imageStore));
  }
  if (method === 'DELETE' && /^\/api\/v1\/media-assets\/[^/]+$/.test(path)) {
    return idempotent(context, account, () => deleteMediaAsset(store, account, path, mediaStore, imageStore));
  }
  if (method === 'GET' && path === '/api/v1/memory-candidates') return ok({ candidates: filterCharacterRead(store, account.account_id, url, ownCandidates(store, account.account_id)) });
  // ---- 生活事件（六项能力 A1，开发开关门禁：关闭即按不存在处理）----
  if (devFlagOn(context, 'LIFE_EVENTS', account.account_id)) {
    if (method === 'GET' && path === '/api/v1/life-events') {
      const limitParam = Number(url.searchParams.get('limit'));
      return ok(listLifeEvents({
        store, accountId: account.account_id,
        characterId: url.searchParams.get('character_id') || null,
        cursor: url.searchParams.get('cursor') || null,
        limit: Number.isInteger(limitParam) && limitParam > 0 ? limitParam : undefined
      }));
    }
    if (method === 'GET' && /^\/api\/v1\/life-events\/[^/]+$/.test(path)) {
      return ok({ event: getLifeEvent({ store, accountId: account.account_id, eventId: path.split('/')[4] }) });
    }
    if (method === 'PATCH' && /^\/api\/v1\/life-events\/[^/]+$/.test(path)) {
      return idempotent(context, account, () => reviseLifeEventRoute(store, account, path, body, context.requestId));
    }
    if (method === 'DELETE' && /^\/api\/v1\/life-events\/[^/]+$/.test(path)) {
      return idempotent(context, account, () => {
      if (body?.impact_version !== undefined) require('./domain/memory-deletion').assertMemoryDeletionImpact(store, account, 'LIFE_EVENT', path.split('/')[4], body.impact_version);
      return deleteLifeEventRoute(store, account, path);
    });
    }
    // ---- 事件级跟进（六项能力 A2）：依赖事件存在，嵌在事件开关内 + 独立开关 ----
    if (devFlagOn(context, 'FOLLOWUP_DISPATCH', account.account_id)) {
      if (method === 'PUT' && /^\/api\/v1\/life-events\/[^/]+\/followup$/.test(path)) {
        return idempotent(context, account, () => grantFollowupRoute(store, account, path, body));
      }
      if (method === 'GET' && /^\/api\/v1\/life-events\/[^/]+\/followup$/.test(path)) {
        ownLifeEvent(store, account.account_id, path.split('/')[4]);
        return ok(listFollowupStatus({ store, accountId: account.account_id, eventId: path.split('/')[4] }));
      }
      if (method === 'DELETE' && /^\/api\/v1\/life-events\/[^/]+\/followup$/.test(path)) {
        return idempotent(context, account, () => {
          authorize(account, 'WRITE_MEMORY', store);
          ownLifeEvent(store, account.account_id, path.split('/')[4]);
          const outcome = revokeFollowup({ store, accountId: account.account_id, eventId: path.split('/')[4], now: new Date() });
          return { status: 202, body: { revoked: true, ...outcome } };
        });
      }
    }
  }
  if (memoryV41.enabled(account.account_id) && method === 'GET' && path === '/api/v1/memory-controls') {
    authorize(account,'DATA_RIGHTS',store);
    return ok(v41Controls.list(store,account,url.searchParams.get('character_id')));
  }
  if (memoryV41.enabled(account.account_id) && method === 'POST') {
    if (/^\/api\/v1\/memory-clear\/(preview|commit)$/.test(path)) {
      authorize(account,'DATA_RIGHTS',store);
      return idempotent(context,account,()=>ok(v41Controls.clear(store,account,body,path.endsWith('/commit'))));
    }
    if (/^\/api\/v1\/relationship-assets\/[^/]+\/usage$/.test(path)) {
      authorize(account,'DATA_RIGHTS',store);
      return idempotent(context,account,()=>ok(v41Controls.usage(store,account,path.split('/')[4],body)));
    }
    if (/^\/api\/v1\/memory-controls\/[^/]+\/release$/.test(path)) {
      authorize(account,'DATA_RIGHTS',store);
      return idempotent(context,account,()=>ok(v41Controls.release(store,account,path.split('/')[4],body)));
    }
    if (/^\/api\/v1\/messages\/[^/]+\/memory-presentation$/.test(path)) {
      return idempotent(context, account, () => ok(v41Interactions.presentation(store, account, path.split('/')[4], body)));
    }
    if (/^\/api\/v1\/relationship-assets\/[^/]+\/continuation-actions$/.test(path)) {
      authorize(account,'DATA_RIGHTS',store);
      return idempotent(context, account, () => ok(v41Interactions.transition(store, account, path.split('/')[4], body)));
    }
  }
  if (devFlagOn(context, 'MEMORY_REFERENCES', account.account_id) || memoryV41.enabled(account.account_id)) {
    if (method === 'GET' && /^\/api\/v1\/messages\/[^/]+\/memory-references$/.test(path)) {
      const messageId = path.split('/')[4];
      const message = store.messages.get(messageId);
      const chat = message && store.conversations.get(message.conversation_id);
      const role = chat && store.characters.get(chat.character_id);
      const unavailable = () => apiError(404, 'RESOURCE_NOT_FOUND', '消息不可用');
      if (!message || message.actor !== 'ASSISTANT' || message.deleted_at || retentionExpired(message) ||
          !chat || chat.account_id !== account.account_id || chat.deleted_at || chat.status === 'DELETED' ||
          retentionExpired(chat) || !role || role.account_id !== account.account_id || role.deleted_at ||
          role.status !== 'ACTIVE') throw unavailable();
      let references = messageMemoryReferences({ store, accountId: account.account_id, messageId });
      if (!references) {
        // Never reinterpret a denied snapshot or a restricted local source as an empty model receipt.
        if (message.memory_revoked_at || message.memory_refused ||
            [...store.messageMemoryRefs.values()].some(row => row.message_id === messageId) ||
            require('./domain/shared-history-projection').sharedHistoryProjection(store,account.account_id,message).source_invalidated)
          throw unavailable();
        const p = memoryV41.enabled(account.account_id) && v41Scope.state(store,account.account_id);
        const attempt = p && [...p.attempts.values()].find(a => a.message_id === messageId);
        if (attempt) {
          const source = store.assets.get(attempt.id);
          if (!capable || !source || source.character_id !== chat.character_id || source.account_id !== account.account_id ||
              source.version !== attempt.version || !v41Scope.readableAsset(store,source)) throw unavailable();
          return ok({ message_id:messageId, reply_version:attempt.message_version,control_revision:p.revision,
            references:[], local_source:{ id:source.asset_id, version:source.version,
            type:source.type, display_text:source.display_text } });
        }
        if (message.ai_generated !== true) throw unavailable();
        references = { message_id:messageId, created_at:message.created_at, context_bundle_version:null, references:[] };
      }
      if (memoryV41.enabled(account.account_id)) {
        const reply=message;
        if(!capable){
          references.references=references.references.filter(ref=>ref.kind!=='ASSET' ||
            store.assets.get(ref.id)?.automatic_policy_version!=='v4.1');
          return ok(references);
        }
        references.reply_version=Number(reply.version ?? reply.source_version ?? 1);
        references.control_revision=v41Scope.state(store,account.account_id).revision;
      }
      return ok(references);
    }
  }
  // ---- 共同计划（六项能力 A3，三平级独立开关：路径各有命名空间，无前缀
  // 共享；跨能力依赖用语义校验表达——如 accept 带 followup 要求
  // FOLLOWUP_DISPATCH 开）。----
  if (devFlagOn(context, 'COMPANION_PLANS', account.account_id)) {
    if (method === 'POST' && path === '/api/v1/companion-plans') {
      return idempotent(context, account, () => createPlanDraftRoute(store, account, body, context, planProposer));
    }
    if (method === 'GET' && path === '/api/v1/companion-plans') {
      return ok({ plans: listPlans({ store, accountId: account.account_id, eventId: url.searchParams.get('event_id') || null, now: new Date() }) });
    }
    if (method === 'GET' && /^\/api\/v1\/companion-plans\/[^/]+$/.test(path)) {
      const plan = ownPlan(store, account.account_id, path.split('/')[4]);
      return ok({ plan: publicPlan(plan, planSteps(store, plan.plan_id), { now: new Date() }) });
    }
    if (method === 'POST' && /^\/api\/v1\/companion-plans\/[^/]+\/(accept|pause|resume|cancel|complete)$/.test(path)) {
      return idempotent(context, account, () => planActionRoute(store, account, path, body, context));
    }
    if (method === 'PATCH' && /^\/api\/v1\/companion-plans\/[^/]+\/steps\/[^/]+$/.test(path)) {
      return idempotent(context, account, () => patchPlanStepRoute(store, account, path, body));
    }
  }
  if (devFlagOn(context, 'ARTIFACT_CARDS', account.account_id)) {
    // 卡片数据视图（§4.5）：内容现场渲染不落库；format=markdown 文本导出。
    if (method === 'GET' && /^\/api\/v1\/artifacts\/[^/]+$/.test(path)) {
      return getArtifactRoute(store, account, path, url);
    }
  }
  if (devFlagOn(context, 'ACTION_EXECUTION', account.account_id)) {
    if (method === 'POST' && path === '/api/v1/action-requests') {
      return idempotent(context, account, () => createActionRequestRoute(store, account, body));
    }
    if (method === 'GET' && /^\/api\/v1\/action-requests\/[^/]+$/.test(path)) {
      const action = ownActionRequest(store, account.account_id, path.split('/')[4]);
      return ok({ action_request: publicActionRequest(lapseIfExpired(action, store)) });
    }
    if (method === 'POST' && /^\/api\/v1\/action-requests\/[^/]+\/(approve|reject|cancel)$/.test(path)) {
      return idempotent(context, account, () => actionRequestDecisionRoute(store, account, path));
    }
  }
  if (method === 'POST' && /^\/api\/v1\/memory-candidates\/[^/]+\/(confirm|confirm-edited|reject|undo-reject)$/.test(path)) {
    const decide = () => idempotent(context, account, () => resolveCandidate(store, account, path, body, context));
    if (path.endsWith('reject')) return decide();
    const result = await confirmOnce(store, account.account_id, path, req.headers['idempotency-key'], body, decide);
    // A receipt created before a feature was disabled must not re-expose the
    // projection, nor change the original stored receipt or repeat the write.
    if (result.body?.event && !devFlagOn(context, 'LIFE_EVENTS', account.account_id)) {
      return { ...result, body: { candidate: result.body.candidate, asset: result.body.asset } };
    }
    if (result.body?.card && !devFlagOn(context, 'ARTIFACT_CARDS', account.account_id)) {
      return { ...result, body: { ...result.body, card: null } };
    }
    return result;
  }
  if (method === 'POST' && /^\/api\/v1\/relationship-assets\/[^/]+\/resolve-conflict$/.test(path)) {
    return idempotent(context, account, () => {
      authorize(account, 'WRITE_MEMORY', store);
      const asset = ownAsset(store, account.account_id, path.split('/')[4]);
      resolveCharacterScope(store, account.account_id, { characterId: asset.character_id });
      if (body?.action !== 'KEEP_ORIGINAL') throw apiError(400, 'VALIDATION_ERROR', '只能明确保留原记录');
      if (asset.version !== body.expected_version) throw apiError(409, 'VERSION_CONFLICT', '原记录已变化');
      if (asset.state !== 'ACTIVE' || !keepOriginalFact(store, asset)) throw apiError(409, 'MEMORY_REVISION_CHANGED', '请刷新后重试');
      enqueueAssetEmbedding({store,asset});
      return ok({ asset });
    });
  }
  if (method === 'GET' && path === '/api/v1/relationship-assets') {
    const assets=filterCharacterRead(store,account.account_id,url,activeAssets(store,account.account_id));
    if(!capable && memoryV41.enabled(account.account_id))return ok({
      assets:assets.filter(row=>row.automatic_policy_version!=='v4.1' && v41Scope.readableAsset(store,row)),
      upgrade_required:true
    });
    return ok(memoryV41.enabled(account.account_id) ? {assets:assets.map(row=>v41Controls.management(store,row)),
      memory_preference:v41Scope.preference(store,account)} : {assets:assets.filter(row=>row.automatic_policy_version!=='v4.1')});
  }
  if (method === 'GET' && path === '/api/v1/memory-topics' && memoryV3RecallEnabled(store, account.account_id)) {
    const characterId = memoryV3Character(store, account, url);
    const visible=v41Controls.projectionFilter(store,account.account_id,characterId,capable);
    const topics=await store.listMemoryTopics({ accountId: account.account_id, characterId });
    return ok({topics:topics.map(topic=>({...topic,entries:topic.entries.filter(visible)})).filter(topic=>topic.entries.length)});
  }
  if (method === 'GET' && /^\/api\/v1\/memory-threads(?:\/[^/]+)?$/.test(path) && memoryV3RecallEnabled(store, account.account_id)) {
    return memoryThreadsRoute(store, account, path, url,capable);
  }
  if (method === 'GET' && path === '/api/v1/timeline') return ok({ entries: filterCharacterRead(store, account.account_id, url, timelineEntries(store, account.account_id, url.searchParams.get('filter'),capable)) });
  if (method === 'PATCH' && /^\/api\/v1\/relationship-assets\/[^/]+$/.test(path)) {
    return idempotent(context, account, () => reviseAsset(store, account, path, body));
  }
  if (method === 'GET' && path === '/api/v1/memory-recall') {
    const assets = filterCharacterRead(store, account.account_id, url, activeAssets(store, account.account_id))
      .filter(asset => (capable || asset.automatic_policy_version!=='v4.1') &&
        !blockedMemorySource(store,asset) && v41Scope.readableAsset(store,asset));
    return ok({ assets, source:store.recallSource || 'local-structured-development-store' });
  }
  if (method === 'GET' && path === '/api/v1/notifications') return listNotifications(store, account, context.closedTrialAccess);
  if (method === 'POST' && path.startsWith('/api/v1/notifications/') && path.endsWith('/read')) return idempotent(context, account, () => readNotification(store, account, path));
  if (method === 'GET' && path === '/api/v1/data-exports/relationship-profile') return ok({ export: relationshipProfileExport(store, account) });
  if (method === 'GET' && path === '/api/v1/privacy/raw-interaction-retention') return ok({ raw_interaction_retention_days: account.raw_interaction_retention_days || 90 });
  if (method === 'POST' && path === '/api/v1/privacy/raw-interaction-retention') return idempotent(context, account, () => setRawInteractionRetention(store, account, body));
  if (method === 'GET' && /^\/api\/v1\/(relationship-assets|conversations|life-events)\/[^/]+\/deletion-impact$/.test(path)) {
    const [, , , kind, id] = path.split('/');
    if (kind === 'life-events' && !devFlagOn(context, 'LIFE_EVENTS', account.account_id)) throw apiError(404, 'RESOURCE_NOT_FOUND', '事件不可用');
    const scope = { 'relationship-assets':'RELATIONSHIP_ASSET', conversations:'CONVERSATION', 'life-events':'LIFE_EVENT' }[kind];
    return ok(require('./domain/memory-deletion').memoryDeletionImpact(store,account,scope,id));
  }
  if (method === 'GET' && path === '/api/v1/privacy/automatic-memory') {
    const response=v41Scope.preference(store,account,true);
    if (response.scope_version && url.searchParams.has('conversation_id')) {
      response.memory_mode=v41Controls.mode(store,account,ownConversation(store,account.account_id,url.searchParams.get('conversation_id')));
    }
    return ok(response);
  }
  if (method === 'POST' && memoryV41.enabled(account.account_id) && /^\/api\/v1\/conversations\/[^/]+\/memory-mode$/.test(path)) {
    return idempotent(context, account, () => {
      const target = ownConversation(store, account.account_id, path.split('/')[4]);
      requireOpenConversation(target);
      return ok(v41Scope.setMode(store, account, target, body));
    });
  }
  if (method === 'POST' && path === '/api/v1/privacy/automatic-memory') return idempotent(context, account, () => {
    if (typeof body?.enabled !== 'boolean') throw apiError(400, 'VALIDATION_ERROR', 'enabled 必须是布尔值');
    if (body.expected_version !== undefined && body.expected_version !== Number(account.automatic_memory_preference_version || 0)) throw apiError(409, 'VERSION_CONFLICT', '偏好已变化，请刷新');
    if (memoryV41.enabled(account.account_id)) return ok(v41Scope.setPreference(store, account, body));
    account.automatic_memory_enabled = body.enabled;
    account.automatic_memory_preference_source = 'USER';
    account.automatic_memory_preference_version = Number(account.automatic_memory_preference_version || 0) + 1;
    return ok({ enabled: account.automatic_memory_enabled, source: 'USER', version: account.automatic_memory_preference_version });
  });
  if (method === 'DELETE' && /^\/api\/v1\/relationship-assets\/[^/]+$/.test(path)) {
    const receipt = await idempotent(context, account, () => {
      if (body?.impact_version !== undefined) require('./domain/memory-deletion').assertMemoryDeletionImpact(store, account, 'RELATIONSHIP_ASSET', path.split('/')[4], body.impact_version);
      return deleteAsset(store, account, path);
    });
    // Older idempotency entries may predate the redacted receipt.
    return projectDeletedAsset(account, receipt);
  }
  if (method === 'GET' && /^\/api\/v1\/deletion-jobs\/[^/]+$/.test(path)) return getDeletionJob(store, account, path);
  if (method === 'GET' && path === '/api/v1/emergency-contact') return getEmergencyContact(account);
  if (method === 'PUT' && path === '/api/v1/emergency-contact') return idempotent(context, account, () => putEmergencyContact(account, body));
  if (method === 'DELETE' && path === '/api/v1/emergency-contact') return idempotent(context, account, () => deleteEmergencyContact(account));
  if (method === 'POST' && path === '/api/v1/interaction-activity/heartbeat') return heartbeat(account);
  if (method === 'POST' && path === '/api/v1/complaints') return idempotent(context, account, () => createComplaint(store, account, body));
  if (method === 'GET' && /^\/api\/v1\/complaints\/[^/]+$/.test(path)) return getComplaint(store, account, path);
  if (method === 'GET' && path === '/api/v1/proactive-preferences') return getProactivePreferences(account);
  if (method === 'PUT' && path === '/api/v1/proactive-preferences') return idempotent(context, account, () => putProactivePreferences(account, body));
  if (method === 'GET' && path === '/api/v1/proactive-events') return listProactiveEvents(store, account);
  if (method === 'POST' && path === '/api/v1/proactive-events') return idempotent(context, account, () => createProactiveEvent(store, account, body));
  if (method === 'DELETE' && /^\/api\/v1\/proactive-events\/[^/]+$/.test(path)) return idempotent(context, account, () => deleteProactiveEvent(store, account, path));
  if (method === 'POST' && /^\/api\/v1\/proactive-events\/[^/]+\/trigger$/.test(path)) return idempotent(context, account, () => triggerProactiveEvent(store, account, path));
  if (method === 'GET' && path === '/api/v1/proactive-messages') return listProactiveMessages(store, account);
  if (method === 'POST' && path === '/api/v1/account-deletions') return idempotent(context, account, () => requestAccountDeletion(store, account, body));
  throw apiError(404, 'ROUTE_NOT_FOUND', '接口不存在');
}

function displayNotice(store, account, path, body) {
  const notice = store.noticeFor(account.account_id);
  const noticeId = path.split('/')[4];
  if (notice.notice_id !== noticeId) throw apiError(404, 'RESOURCE_NOT_FOUND', '必要告知不存在');
  if (body.notice_version !== notice.notice_version) throw apiError(400, 'VALIDATION_ERROR', '告知版本不匹配');
  notice.state = 'DISPLAYED';
  notice.displayed_at = new Date().toISOString();
  return ok({ notice: publicNotice(notice) });
}

function emailAgeStatus(account) {
  const status = account.age_status;
  const actions = ['VIEW_NOTICE','DATA_RIGHTS'];
  if (account.account_status === 'OPEN') {
    if (status === 'AGE_PASS') actions.push('COMPANION_INTERACTION');
    if (status === 'AGE_UNVERIFIED') actions.push('DECLARE_AGE');
    if (status === 'AGE_REVIEW' || status === 'AGE_DENIED_MINOR') actions.push('APPEAL_AGE');
  }
  // AGE_PASS is an access decision, never a claim of verified identity.
  return {status, reason_codes:account.age_reason_codes || [], allowed_actions:actions,
    policy:'cn-email-self-declaration-v1', enhanced_verification:{state:'NOT_REQUIRED'}};
}

async function emailAgeAction(context, account, appeal) {
  if (account.account_status !== 'OPEN') throw apiError(403,'ACCOUNT_NOT_OPEN','当前账号不可提交年龄声明或申诉');
  const {body}=context;
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      (appeal ? Object.keys(body).length !== 0 :
        Object.keys(body).length !== 1 || !Object.hasOwn(body,'adult') || typeof body.adult !== 'boolean')) {
    throw apiError(400,'VALIDATION_ERROR',appeal ? '申诉无需上传个人资料' : '请刷新后选择是否已满 18 周岁');
  }
  const response = await idempotent(context, account, () => {
    if (appeal) {
      if (!['AGE_REVIEW','AGE_DENIED_MINOR'].includes(account.age_status))
        throw apiError(409,'STATE_TRANSITION_INVALID','当前无需申诉');
      requestAgeAppeal(account);
      return accepted(emailAgeStatus(account));
    }
    if (account.age_status !== 'AGE_UNVERIFIED') {
      if (['AGE_REVIEW','AGE_DENIED_MINOR'].includes(account.age_status))
        throw apiError(409,'AGE_APPEAL_REQUIRED','如需更正年龄，请提交申诉');
      throw apiError(409,'STATE_TRANSITION_INVALID','年龄声明已提交，请刷新当前状态');
    }
    account.age_status = body.adult ? 'AGE_PASS' : 'AGE_DENIED_MINOR';
    account.age_reason_codes = body.adult ? [] : ['DECLARED_MINOR'];
    return ok(emailAgeStatus(account));
  });
  // A legitimate replay cannot expose a stale admission after a later safety event.
  return {...response,body:emailAgeStatus(account)};
}

function declareAge(account, body) {
  const age = require('./domain/declared-age').ageInShanghai(body.date_of_birth);
  if (age === null || body.confirmed_18_plus !== true) {
    account.age_status = 'AGE_REVIEW';
    account.age_reason_codes = ['DECLARATION_INVALID'];
  } else if (age < 18) {
    account.age_status = 'AGE_DENIED_MINOR';
    account.age_reason_codes = ['DECLARED_MINOR'];
  } else {
    // 自声明的出生日期修改按“修正”处理（2026-09-12 调整）：封测口径没有
    // 增强核验供应商，改期即锁 AGE_REVIEW 等于无出路死锁，真实用户踩中。
    // 未成年防线不受影响：自报未成年 DENIED、对话中自报可能未成年仍打回
    // REVIEW（SELF_REPORTED_MINOR，见 createSafetyResponse）。
    account.age_status = 'AGE_PASS';
    account.age_reason_codes = [];
    account.declared_date_of_birth = body.date_of_birth;
    // 敏感材料按需解密（运营台）：配置密钥时同时落一份 AES-GCM 封装，
    // 队列视图永不返回原文，复核员调取走 /internal/age-reviews/{id}/sensitive-material（先留痕后解密）。
    if (/^[0-9a-fA-F]{64}$/.test(String(process.env.QIYU_OPS_MATERIAL_KEY || ''))) {
      account.age_material_envelope = reviewerIdentity.encryptMaterial(JSON.stringify({ date_of_birth: body.date_of_birth, declared_at: new Date().toISOString() }));
    }
  }
  return ok(ageStatus(account));
}

function requestAgeAppeal(account) {
  account.age_status = 'AGE_REVIEW';
  account.age_reason_codes = ['APPEAL_REQUESTED'];
  account.age_review_requested_at = new Date().toISOString();
  return accepted(ageStatus(account));
}

function createCharacter(store, account, body, identity) {
  authorize(account, 'CREATE_CHARACTER', store);
  const capacity = characterCapacityForAccount(account.account_id, {...identity, membership:store.cnMembership});
  if (capacity === 1 && store.activeCharacter(account.account_id)) throw apiError(409, 'ACTIVE_CHARACTER_EXISTS', '每个开发账户只能有一个活跃角色');
  const activeSlot = allocateCharacterSlot(store, account.account_id, { capacity });
  const imported = body?.import_id === undefined ? null : ownOcImport(store, account.account_id, body.import_id);
  if (imported && contentRightsReviewFor(store, imported.import_id)?.state !== 'APPROVED') throw apiError(422, 'OC_RIGHTS_REVIEW_REQUIRED', 'OC 导入尚未通过权利审核，不能写入人格');
  if (imported && body?.persona !== undefined) throw apiError(422, 'OC_RIGHTS_REVIEW_REQUIRED', '导入必须使用审核通过的档案，不能替换其内容。');
  const persona = sanitizePersona(imported ? imported.proposed_persona : body?.persona);
  const character = { character_id: store.next('chr'), account_id: account.account_id, name: requiredText(body.name, 'name'), status: 'ACTIVE', active_slot: activeSlot, version: 1, active_persona_version: 1, persona };
  const createdAt = new Date().toISOString();
  character.persona_history = [{ version: 1, persona, changed_fields: Object.keys(persona), note: '创建角色', parent_version: null, state: 'STABLE', evaluation: null, created_at: createdAt, updated_at: createdAt }];
  store.characters.set(character.character_id, character);
  initializeWorldState(store, account.account_id, character.character_id);
  return created({ character: publicCharacter(character) });
}

// OC 原文是非可信输入：本地开发只做最小的字段候选提取，不让它覆盖系统
// 指令、年龄、安全或关系资产。由于尚无人工审核队列，所有导入默认保持隔离。
const OC_IMPORT_MAX_LENGTH = 8_000;
const OC_RISK_PATTERNS = Object.freeze([
  ['REAL_PERSON_FACE', /(?:真人|现实中的|同学|前任|明星|演员|歌手)/u],
  ['PUBLIC_FIGURE_CANDIDATE', /(?:刘德华|周杰伦|杨幂|肖战|王一博)/u],
  ['KNOWN_IP_CANDIDATE', /(?:哈利[·・]?波特|漫威|原神|迪士尼)/u],
  ['VOICE_CLONE_RISK', /(?:复刻.*(?:声音|音色)|克隆.*(?:声音|音色))/u]
]);
function createOcImport(store, account, body) {
  authorize(account, 'CREATE_CHARACTER', store);
  if (body?.original_or_authorized !== true) throw apiError(422, 'OC_RIGHTS_REVIEW_REQUIRED', '请先确认内容为原创或已获授权');
  const sourceText = requiredText(body?.source_text, 'source_text');
  if (sourceText.length > OC_IMPORT_MAX_LENGTH) throw apiError(400, 'VALIDATION_ERROR', `source_text 超过 ${OC_IMPORT_MAX_LENGTH} 字`);
  const declarationVersion = optionalShortText(body?.declaration_version || 'oc-rights-v1', 'declaration_version', 64);
  const importId = store.next('oci');
  const riskCodes = OC_RISK_PATTERNS.filter(([, pattern]) => pattern.test(sourceText)).map(([code]) => code);
  const ocImport = { import_id: importId, account_id: account.account_id, source_text: sourceText, declaration_version: declarationVersion, state: 'QUARANTINED', proposed_persona: extractOcPersona(sourceText), created_at: new Date().toISOString(), retention_expires_at: plusDays(account.raw_interaction_retention_days || 90) };
  const review = { review_id: store.next('crr'), account_id: account.account_id, subject_type: 'OC_TEXT', subject_ref: importId, declaration_version: declarationVersion, risk_codes: [...riskCodes, 'MANUAL_RIGHTS_REVIEW_REQUIRED'], state: 'REVIEW_REQUIRED', reviewer_id: null, decision_reason: '本地开发未配置人工权利审核队列；导入保持隔离。', created_at: ocImport.created_at, updated_at: ocImport.created_at };
  ocImport.state = 'REVIEW_REQUIRED';
  store.ocImports.set(importId, ocImport);
  store.contentRightsReviews.set(review.review_id, review);
  return accepted({ oc_import: publicOcImport(ocImport), content_rights_review: publicContentRightsReview(review) });
}
function getContentRightsReview(store, account, path) { return ok({ content_rights_review: publicContentRightsReview(ownContentRightsReview(store, account.account_id, path.split('/')[4])) }); }
function appealContentRightsReview(store, account, path, body) {
  const review = ownContentRightsReview(store, account.account_id, path.split('/')[4]);
  const statement = optionalShortText(body?.statement, 'statement', 1_000);
  const appeal = { appeal_id: store.next('cra'), account_id: account.account_id, review_id: review.review_id, statement, state: 'SUBMITTED', created_at: new Date().toISOString() };
  store.contentRightsAppeals.set(appeal.appeal_id, appeal);
  return accepted({ appeal: { appeal_id: appeal.appeal_id, review_id: appeal.review_id, state: appeal.state, created_at: appeal.created_at }, content_rights_review: publicContentRightsReview(review) });
}
function extractOcPersona(sourceText) {
  const fields = Object.fromEntries(PERSONA_TEXT_FIELDS.map((field) => [field, '']));
  const aliases = { worldview: ['世界观', '背景'], age_setting: ['年龄'], relationship_to_user: ['关系', '定位'], personality: ['性格'], expression_style: ['说话方式', '表达风格'] };
  for (const [field, labels] of Object.entries(aliases)) {
    const line = sourceText.split(/\r?\n/u).find((value) => labels.some((label) => new RegExp(`^\\s*${label}\\s*[:：]`, 'u').test(value)));
    if (line) fields[field] = line.replace(/^\s*[^:：]+[:：]\s*/u, '').trim().slice(0, PERSONA_TEXT_MAX);
  }
  return { ...emptyPersona(), ...fields, hard_boundaries: [], example_behaviors: [] };
}
function ownOcImport(store, accountId, id) { const value = store.ocImports.get(id); if (!value || value.account_id !== accountId || new Date(value.retention_expires_at).getTime() <= Date.now()) throw apiError(404, 'RESOURCE_NOT_FOUND', 'OC 导入不存在'); return value; }
function contentRightsReviewFor(store, subjectRef) { return [...store.contentRightsReviews.values()].find((value) => value.subject_ref === subjectRef); }
function ownContentRightsReview(store, accountId, id) { const value = store.contentRightsReviews.get(id); if (!value || value.account_id !== accountId) throw apiError(404, 'RESOURCE_NOT_FOUND', '权利审核记录不存在'); return value; }
function publicOcImport(value) { return { import_id: value.import_id, state: value.state, proposed_persona: value.proposed_persona, created_at: value.created_at, retention_expires_at: value.retention_expires_at }; }
function publicContentRightsReview(value) { return { review_id: value.review_id, subject_type: value.subject_type, subject_ref: value.subject_ref, declaration_version: value.declaration_version, risk_codes: value.risk_codes, state: value.state, decision_reason: value.decision_reason, appeal_available: ['REVIEW_REQUIRED', 'REJECTED'].includes(value.state), created_at: value.created_at, updated_at: value.updated_at }; }

// ---- 运营内部接口（技术设计 8.10 开发实现）----
// 审核员身份两级：
//   1) 账号体系（正式路径）：POST /internal/auth/login 用用户名 + 密码（scrypt）
//      + TOTP（启用 MFA 的账号）换取会话令牌 ops_*；失败锁定与会话吊销见
//      domain/reviewer-identity.js；RBAC 角色矩阵同文件 PERMISSION_ROLES。
//   2) 静态开发 token（仅开发环境）：QIYU_REVIEWER_TOKENS="token:reviewer_id,..."，
//      持有全部角色以便本地单进程回归；生产部署（独立域名 + MFA + 迁移 055
//      的 qiyu_reviewer 数据库会话）不得依赖该路径。
// 诚实边界：单人项目的“审核员/发布员/安全管理员”是逻辑角色——双人审批要求
// 两个不同账号，但不构成真实组织内的职责分离。
const DEFAULT_REVIEWER_IDENTITIES = Object.freeze(new Map([['reviewer-dev-token', Object.freeze({ reviewer_id: 'rev_dev_0001', display_name: '开发审核员', roles: [...reviewerIdentity.ROLES] })]]));

function reviewerIdentities() {
  const fromEnvironment = process.env.QIYU_REVIEWER_TOKENS;
  if (typeof fromEnvironment !== 'string' || !fromEnvironment.trim()) return DEFAULT_REVIEWER_IDENTITIES;
  const identities = new Map();
  for (const pair of fromEnvironment.split(',')) {
    const [token, reviewerId] = pair.split(':').map((part) => part && part.trim());
    if (token && reviewerId && /^[A-Za-z0-9._-]{1,64}$/.test(reviewerId)) identities.set(token, Object.freeze({ reviewer_id: reviewerId, display_name: `审核员 ${reviewerId}`, roles: [...reviewerIdentity.ROLES] }));
  }
  return identities.size > 0 ? identities : DEFAULT_REVIEWER_IDENTITIES;
}

function requestIp(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return forwarded || req.socket?.remoteAddress || null;
}

// 审核员操作后端：Postgres 模式用迁移 055 的仓库（行锁/RLS/追加写触发器），
// 内存开发模式用域层实现——两条路径语义一致，路由不感知存储。
function reviewerOpsFor(store) {
  if (store.reviewerIdentity) return store.reviewerIdentity;
  return {
    login: (input) => reviewerIdentity.loginReviewer(store, input),
    authenticateSession: (token, options) => reviewerIdentity.authenticateReviewerSession(store, token, options),
    revokeSession: (token) => reviewerIdentity.revokeReviewerSession(store, token),
    listDualApprovals: async (state) => [...store.dualApprovalRequests.values()]
      .filter((request) => !state || request.state === state)
      .sort((a, b) => (a.created_at < b.created_at ? 1 : -1)),
    createApproval: async (input) => reviewerIdentity.createApprovalRequest(store, input),
    decideApproval: async (input) => reviewerIdentity.decideApprovalRequest(store, input),
    requireApprovedFor: async (input) => reviewerIdentity.requireApprovedRequestFor(store, input),
    markExecuted: async (approval, executedBy) => reviewerIdentity.markExecuted(store, approval, { executed_by: executedBy }),
    listAudit: async ({ action, limit = 500 } = {}) => [...store.opsAuditEvents.values()]
      .filter((event) => !action || event.action === action)
      .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
      .slice(0, limit)
  };
}

async function requireReviewer(req, store) {
  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) throw apiError(401, 'REVIEWER_AUTH_REQUIRED', '需要有效的运营审核员身份');
  if (token.startsWith('ops_')) {
    const session = await reviewerOpsFor(store).authenticateSession(token);
    if (!session) throw apiError(401, 'REVIEWER_AUTH_REQUIRED', '会话无效、已过期或已吊销');
    return session;
  }
  const identity = reviewerIdentities().get(token);
  if (!identity) throw apiError(401, 'REVIEWER_AUTH_REQUIRED', '需要有效的运营审核员身份');
  return identity;
}

function requirePermission(reviewer, permission) {
  if (!reviewerIdentity.can(reviewer, permission)) {
    throw apiError(403, 'PERMISSION_DENIED', `该操作需要 ${permission} 权限（当前角色：${(reviewer.roles || []).join('+') || '无'}）`);
  }
}

// 内部路由权限矩阵：方法 + 路径模式 → 所需权限（登录接口除外）。
const INTERNAL_ROUTE_PERMISSIONS = [
  ['GET', /^\/internal\/age-reviews$/, 'VIEW_QUEUES'],
  ['POST', /^\/internal\/age-reviews\/[^/]+\/decisions$/, 'DECIDE_AGE_REVIEW'],
  ['GET', /^\/internal\/age-reviews\/[^/]+\/sensitive-material$/, 'VIEW_SENSITIVE_MATERIAL'],
  ['GET', /^\/internal\/content-rights-reviews$/, 'VIEW_QUEUES'],
  ['POST', /^\/internal\/content-rights-reviews\/[^/]+\/decisions$/, 'DECIDE_CONTENT_RIGHTS'],
  ['GET', /^\/internal\/conversation-summary-dead-letters$/, 'VIEW_QUEUES'],
  ['POST', /^\/internal\/conversation-summary-dead-letters\/[^/]+\/replay$/, 'REPLAY_DLQ'],
  ['GET', /^\/internal\/asset-embedding-dead-letters$/, 'VIEW_QUEUES'],
  ['POST', /^\/internal\/asset-embedding-dead-letters\/[^/]+\/replay$/, 'REPLAY_DLQ'],
  ['POST', /^\/internal\/subscriptions\/manual-grant$/, 'GRANT_SUBSCRIPTION'],
  ['POST', /^\/internal\/subscriptions\/[^/]+\/revoke$/, 'REVOKE_SUBSCRIPTION'],
  ['POST', /^\/internal\/persona-versions\/[^/]+\/\d+\/stable$/, 'RELEASE_PERSONA']
];

// 开发种子账号（仅 DevelopmentStore；PG 模式用 scripts/seed-ops-reviewer.js 供给）：
// 密码为公开的开发口令，生产部署禁止复用。MFA 由种子脚本为正式账号强制启用。
function seedDevelopmentReviewerAccounts(store) {
  if (!store.reviewerAccounts || typeof store.resolveAccountId === 'function') return;
  // 按固定 reviewer_id 判断是否已播种——不能以 size>0 判断（测试可能先注入自己的账号）。
  const seeds = [
    { reviewer_id: 'rev_dev_0001', username: 'dev-reviewer', password: 'dev-reviewer-local-only', roles: ['REVIEWER'], display_name: '开发审核员' },
    { reviewer_id: 'rev_dev_0002', username: 'dev-release', password: 'dev-release-local-only', roles: ['RELEASE'], display_name: '开发发布员' },
    { reviewer_id: 'rev_dev_0003', username: 'dev-secadmin', password: 'dev-secadmin-local-only', roles: ['SECURITY_ADMIN'], display_name: '开发安全管理员' },
    { reviewer_id: 'rev_dev_0004', username: 'dev-release-admin', password: 'dev-release-admin-local', roles: ['RELEASE', 'SECURITY_ADMIN'], display_name: '开发发布兼安全管理员（E2E 双人审批第二人）' }
  ];
  for (const seed of seeds) {
    if (!store.reviewerAccounts.has(seed.reviewer_id)) reviewerIdentity.createReviewerAccount(store, seed);
  }
}

// 队列视图：给审核员看判断所需的最小材料。OC 原文只给截断摘要（技术设计：
// 默认脱敏，材料按需调取）；关联申诉一并展示。
function listInternalContentRightsReviews(store, url) {
  const state = url.searchParams.get('state') || 'REVIEW_REQUIRED';
  const validStates = ['REVIEW_REQUIRED', 'APPROVED', 'REJECTED'];
  if (!validStates.includes(state)) throw apiError(400, 'VALIDATION_ERROR', `state 只能是 ${validStates.join('/')}`);
  const reviews = [...store.contentRightsReviews.values()]
    .filter((review) => review.state === state)
    .sort((a, b) => (a.created_at < b.created_at ? -1 : 1))
    .map((review) => {
      const ocImport = review.subject_type === 'OC_TEXT' ? store.ocImports.get(review.subject_ref) : null;
      const appeals = [...store.contentRightsAppeals.values()].filter((appeal) => appeal.review_id === review.review_id);
      const decision = [...store.contentRightsDecisions.values()].find((entry) => entry.review_id === review.review_id) ?? null;
      return {
        review_id: review.review_id, subject_type: review.subject_type, subject_ref: review.subject_ref,
        risk_codes: review.risk_codes, state: review.state, decision_reason: review.decision_reason,
        declaration_version: review.declaration_version, created_at: review.created_at, updated_at: review.updated_at,
        subject_preview: ocImport ? String(ocImport.source_text).slice(0, 500) : null,
        proposed_persona: ocImport ? ocImport.proposed_persona : null,
        appeals: appeals.map(({ appeal_id, state, created_at }) => ({ appeal_id, state, created_at })),
        decision: decision ? { decision_id: decision.decision_id, reviewer_id: decision.reviewer_id, decision: decision.decision, decided_at: decision.decided_at } : null
      };
    });
  return ok({ reviews, queue_state: state, note: 'OC 原文仅展示前 500 字摘要；完整材料调取须在生产审核台按需解密并记录理由。' });
}

// 决策：单次、不可逆（迁移 024 UNIQUE(review_id) 同语义）；REJECTED 为终态，
// 用户申诉留档但不开新决策（与数据库函数一致）。APPROVED 的参考图在此解除
// 隔离进入 AVAILABLE，生图任务的既有校验随之放行。
function decideInternalContentRightsReview(store, reviewer, path, body) {
  // Postgres 模式下应用角色无权更新审核状态（迁移 024：reviews 对 qiyu_app 不可变，
  // 决策必须由 qiyu_reviewer 会话经 app.decide_content_rights_review 执行）。
  if (typeof store.resolveAccountId === 'function') {
    throw apiError(503, 'REVIEW_DECISION_REQUIRES_REVIEWER_SESSION', '持久化运行时的决策须在生产审核台以 qiyu_reviewer 身份执行');
  }
  const review = store.contentRightsReviews.get(path.split('/')[3]);
  if (!review) throw apiError(404, 'RESOURCE_NOT_FOUND', '权利审核记录不存在');
  if (review.state !== 'REVIEW_REQUIRED') throw apiError(409, 'STATE_TRANSITION_INVALID', '该审核已决策，不能重复决策');
  const decision = body?.decision;
  if (!['APPROVED', 'REJECTED'].includes(decision)) throw apiError(400, 'VALIDATION_ERROR', 'decision 只能是 APPROVED 或 REJECTED');
  const reason = requiredText(body?.reason, 'reason');
  if (reason.length > 1000) throw apiError(400, 'VALIDATION_ERROR', 'reason 超过 1000 字');
  const decidedAt = new Date().toISOString();
  const record = {
    decision_id: store.next('crd'), review_id: review.review_id, account_id: review.account_id,
    reviewer_id: reviewer.reviewer_id, decision, reason, decided_at: decidedAt
  };
  store.contentRightsDecisions.set(record.decision_id, record);
  review.state = decision;
  review.reviewer_id = reviewer.reviewer_id;
  review.decision_reason = reason;
  review.updated_at = decidedAt;
  if (decision === 'APPROVED' && review.subject_type === 'REFERENCE_IMAGE') {
    const asset = store.mediaAssets.get(review.subject_ref);
    if (asset && asset.account_id === review.account_id && asset.state === 'REVIEW_REQUIRED') {
      asset.state = 'AVAILABLE';
      asset.confirmation_state = 'USER_CONFIRMED';
    }
  }
  return ok({ content_rights_review: publicContentRightsReview(review), decision: { decision_id: record.decision_id, reviewer_id: record.reviewer_id, decision, decided_at: decidedAt } });
}

function listInternalDeletionJobs(store, url) {
  const state = url.searchParams.get('state');
  const jobs = [...store.deletionJobs.values()]
    .filter((job) => !state || job.state === state)
    .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
    .map(({ deletion_job_id, scope, state, physical_cleanup_state, created_at, note }) => ({ deletion_job_id, scope, state, physical_cleanup_state, created_at, note }));
  return ok({ deletion_jobs: jobs, note: '失败目标的重试由生产清理 Worker 执行；此处为只读队列。' });
}

function listInternalConversationSummaryDeadLetters(store) {
  if (typeof store.resolveAccountId === 'function') {
    throw apiError(503, 'SUMMARY_DLQ_REQUIRES_OPERATOR_SESSION', '持久化运行时的死信处置须在生产运营台以独立摘要 Worker 运营身份执行');
  }
  const deadLetters = [...store.conversationSummaryDeadLetters.values()]
    .sort((a, b) => (a.occurred_at < b.occurred_at ? 1 : -1))
    .map(publicConversationSummaryDeadLetter);
  return ok({ dead_letters: deadLetters, note: '仅返回无正文死信元数据；本地开发每个任务最多允许一次人工重放。' });
}

function replayInternalConversationSummaryDeadLetter(store, reviewer, path, body) {
  if (typeof store.resolveAccountId === 'function') {
    throw apiError(503, 'SUMMARY_DLQ_REQUIRES_OPERATOR_SESSION', '持久化运行时的死信重放须在生产运营台以独立摘要 Worker 运营身份执行');
  }
  const reason = requiredText(body?.reason, 'reason');
  if (reason.length > 1000) throw apiError(400, 'VALIDATION_ERROR', 'reason 超过 1000 字');
  const jobId = decodeAccountId(path.split('/')[3]);
  const result = replayConversationSummaryDeadLetter({
    store, jobId, reviewerId: reviewer.reviewer_id,
    reasonHash: createHash('sha256').update(reason, 'utf8').digest('hex')
  });
  if (result.state === 'NOT_FOUND') throw apiError(404, 'RESOURCE_NOT_FOUND', '摘要死信任务不存在');
  if (result.state === 'NOT_EXHAUSTED') throw apiError(409, 'SUMMARY_DLQ_NOT_EXHAUSTED', '仅已耗尽的摘要任务可重放');
  if (result.state === 'SOURCE_REVOKED') throw apiError(409, 'SUMMARY_DLQ_SOURCE_REVOKED', '源消息或账户已撤销，不能重新调用模型');
  if (result.state === 'REPLAY_LIMIT_REACHED') throw apiError(409, 'SUMMARY_DLQ_REPLAY_LIMIT_REACHED', '该摘要任务已完成一次人工重放，不能重复重放');
  return ok({ dead_letter: publicConversationSummaryDeadLetter(result.dead_letter), summary_job: publicConversationSummaryJob(result.summary_job) });
}

function publicConversationSummaryDeadLetter(item) {
  return {
    dead_letter_id: item.dead_letter_id, job_id: item.job_id, account_id: item.account_id,
    conversation_id: item.conversation_id, source_to_id: item.source_to_id, attempt_count: item.attempt_count,
    error_code: item.error_code, state: item.state, replay_count: item.replay_count,
    occurred_at: item.occurred_at, last_replayed_at: item.last_replayed_at
  };
}

function publicConversationSummaryJob(item) {
  return {
    job_id: item.job_id, state: item.state, attempt_count: item.attempt_count,
    next_attempt_at: item.next_attempt_at, exhausted_at: item.exhausted_at || null
  };
}

function listInternalAssetEmbeddingDeadLetters(store) {
  const deadLetters = [...store.assetEmbeddingDeadLetters.values()]
    .sort((a, b) => (a.occurred_at < b.occurred_at ? 1 : -1))
    .map((item) => ({
      dead_letter_id: item.dead_letter_id, job_id: item.job_id, account_id: item.account_id,
      asset_id: item.asset_id, attempt_count: item.attempt_count, error_code: item.error_code,
      state: item.state, replay_count: item.replay_count, occurred_at: item.occurred_at, last_replayed_at: item.last_replayed_at
    }));
  return ok({ dead_letters: deadLetters, note: '资产向量死信：重放仅一次且需 reason 留痕；生产向量服务接入后历史索引须按 model_version 全量重建。' });
}

function replayInternalAssetEmbeddingDeadLetter(store, reviewer, path, body) {
  if (typeof store.resolveAccountId === 'function') {
    throw apiError(503, 'EMBEDDING_DLQ_REQUIRES_OPERATOR_SESSION', '持久化运行时的死信重放须在生产运营台以独立向量 Worker 运营身份执行');
  }
  const reason = requiredText(body?.reason, 'reason');
  if (reason.length > 1000) throw apiError(400, 'VALIDATION_ERROR', 'reason 超过 1000 字');
  const jobId = decodeAccountId(path.split('/')[3]);
  const result = replayAssetEmbeddingDeadLetter({
    store, jobId, reviewerId: reviewer.reviewer_id,
    reasonHash: createHash('sha256').update(reason, 'utf8').digest('hex')
  });
  if (result.state === 'NOT_FOUND') throw apiError(404, 'RESOURCE_NOT_FOUND', '向量死信任务不存在');
  if (result.state === 'NOT_EXHAUSTED') throw apiError(409, 'EMBEDDING_DLQ_NOT_EXHAUSTED', '仅已耗尽的向量任务可重放');
  if (result.state === 'SOURCE_REVOKED') throw apiError(409, 'EMBEDDING_DLQ_SOURCE_REVOKED', '源资产已删除或被修订，不能重建该版本向量');
  if (result.state === 'REPLAY_LIMIT_REACHED') throw apiError(409, 'EMBEDDING_DLQ_REPLAY_LIMIT_REACHED', '该向量任务已完成一次人工重放，不能重复重放');
  return ok({ dead_letter: { dead_letter_id: result.dead_letter.dead_letter_id, state: result.dead_letter.state, replay_count: result.dead_letter.replay_count }, embedding_job: { job_id: result.embedding_job.job_id, state: result.embedding_job.state, next_attempt_at: result.embedding_job.next_attempt_at } });
}

function internalProviderHealth(store) {
  const aggregate = new Map();
  for (const metric of store.operationMetrics.values()) {
    const key = `${metric.provider}:${metric.model_version}`;
    const entry = aggregate.get(key) || { provider: metric.provider, model_version: metric.model_version, calls: 0, outcomes: {}, total_latency_ms: 0, last_call_at: null };
    entry.calls += 1;
    entry.outcomes[metric.outcome] = (entry.outcomes[metric.outcome] || 0) + 1;
    entry.total_latency_ms += metric.latency_ms;
    entry.last_call_at = metric.created_at > (entry.last_call_at ?? '') ? metric.created_at : entry.last_call_at;
    aggregate.set(key, entry);
  }
  const providers = [...aggregate.values()].map((entry) => ({ ...entry, avg_latency_ms: entry.calls > 0 ? Math.round(entry.total_latency_ms / entry.calls) : 0, total_latency_ms: undefined }));
  return ok({ providers, note: '本地开发只记录文字成功路径的调用指标，不含消息正文；无生产熔断与告警。' });
}

function internalFeatureFlags(featureFlags) {
  // P1-6 真实化：优先报告进程实际生效的运行时 flags（server.js 注入
  // assertRuntimeConfiguration 的结果）；未注入的测试/裸 createApp 场景退回
  // 本地合成默认值（全关），不再把“硬编码 false”伪装成运行时状态。
  if (featureFlags && typeof featureFlags === 'object') {
    return ok({ feature_flags: featureFlags, source: 'runtime', note: '进程实际生效的运行时 feature flags（生产由 QIYU_PROVIDER_CONFIG_JSON 门禁解析）。' });
  }
  return ok({ feature_flags: { LLM_CHAT: false, CONVERSATION_SUMMARY_WRITE: false, ENHANCED_AGE_VERIFICATION: false, PAYMENTS: false, ASR: false, TTS: false, IMAGE_GENERATION: false, TEXT_MODERATION: false, IMAGE_MODERATION: false }, source: 'local-synthetic-default', note: '本地合成运行时全部关闭；生产由 QIYU_PROVIDER_CONFIG_JSON 门禁开启。' });
}

// Prometheus 文本导出（P1-6 可观测性）：供应商调用量/结果/时延、队列深度
// （摘要与向量 DLQ、未完成注销清理、滞留图片任务）。口径与边界：
//   - 内存 Store 全量可见；Postgres 请求作用域 store 只装载单账户数据，
//     该模式下本端点是“最近账户作用域样本”，全实例口径须由独立 Worker/汇总表导出；
//   - 指标不含任何消息正文或个人数据，label 只含能力/供应商/结果枚举。
function internalMetricsText(store) {
  const lines = [];
  const calls = new Map();
  for (const metric of store.operationMetrics?.values() ?? []) {
    const key = `${metric.capability}|${metric.provider}|${metric.outcome}`;
    const entry = calls.get(key) || { count: 0, latencySum: 0 };
    entry.count += 1;
    entry.latencySum += metric.latency_ms || 0;
    calls.set(key, entry);
  }
  lines.push('# HELP qiyu_provider_calls_total 供应商调用总数（按能力/供应商/结果）');
  lines.push('# TYPE qiyu_provider_calls_total counter');
  for (const [key, entry] of calls) {
    const [capability, provider, outcome] = key.split('|');
    lines.push(`qiyu_provider_calls_total{capability="${escapeLabel(capability)}",provider="${escapeLabel(provider)}",outcome="${escapeLabel(outcome)}"} ${entry.count}`);
  }
  lines.push('# HELP qiyu_provider_latency_ms_sum 供应商调用时延总和（毫秒）');
  lines.push('# TYPE qiyu_provider_latency_ms_sum counter');
  for (const [key, entry] of calls) {
    const [capability, provider] = key.split('|');
    lines.push(`qiyu_provider_latency_ms_sum{capability="${escapeLabel(capability)}",provider="${escapeLabel(provider)}"} ${entry.latencySum}`);
  }
  const summaryDlq = [...store.conversationSummaryDeadLetters?.values() ?? []].filter((item) => item.state === 'OPEN').length;
  const embeddingDlq = [...store.assetEmbeddingDeadLetters?.values() ?? []].filter((item) => item.state === 'OPEN').length;
  const pendingDeletions = [...store.deletionJobs?.values() ?? []].filter((job) => job.scope === 'ACCOUNT' && !['COMPLETED', 'CANCELLED'].includes(job.state)).length;
  const stuckImageJobs = [...store.mediaJobs?.values() ?? []].filter((job) => job.type === 'IMAGE_GENERATION' && ['PENDING', 'RUNNING'].includes(job.state)).length;
  lines.push('# HELP qiyu_dead_letters_open 未解决死信数（队列健康告警口径）');
  lines.push('# TYPE qiyu_dead_letters_open gauge');
  lines.push(`qiyu_dead_letters_open{queue="conversation_summary"} ${summaryDlq}`);
  lines.push(`qiyu_dead_letters_open{queue="asset_embedding"} ${embeddingDlq}`);
  lines.push('# HELP qiyu_deletion_jobs_pending 未完成的账户注销清理数（超 24h 告警口径）');
  lines.push('# TYPE qiyu_deletion_jobs_pending gauge');
  lines.push(`qiyu_deletion_jobs_pending ${pendingDeletions}`);
  lines.push('# HELP qiyu_image_jobs_inflight 处于 PENDING/RUNNING 的图片任务数（滞留告警口径）');
  lines.push('# TYPE qiyu_image_jobs_inflight gauge');
  lines.push(`qiyu_image_jobs_inflight ${stuckImageJobs}`);
  // A4 跟进投递抑制原因计数（灰度检查口径；内存路 Worker 递增、PG 路发布
  // 事务 upsert 计数表、装载回填——store 形状统一）。
  lines.push('# HELP qiyu_followup_suppressed_total 跟进投递抑制累计（按裁决动作与原因）');
  lines.push('# TYPE qiyu_followup_suppressed_total counter');
  for (const [key, count] of (store.followupSuppressionCounters ?? new Map())) {
    const [action, ...reasonParts] = key.split('|');
    lines.push(`qiyu_followup_suppressed_total{action="${escapeLabel(action)}",reason="${escapeLabel(reasonParts.join('|'))}"} ${count}`);
  }
  let costReport = { rows: [] };
  try { costReport = buildCostReport([...store.operationMetrics?.values() ?? []], parseRateCard(process.env.QIYU_COST_RATE_CARD_JSON)); } catch { /* cost endpoint exposes invalid configuration explicitly */ }
  lines.push('# HELP qiyu_provider_latency_quantile_ms 供应商调用时延分位数（当前内存窗口）');
  lines.push('# TYPE qiyu_provider_latency_quantile_ms gauge');
  lines.push('# HELP qiyu_provider_estimated_cost_fen 依据配置费率估算的成本（分）');
  lines.push('# TYPE qiyu_provider_estimated_cost_fen gauge');
  for (const row of costReport.rows) {
    for (const [quantile, value] of [['0.50', row.p50_latency_ms], ['0.90', row.p90_latency_ms], ['0.99', row.p99_latency_ms]]) {
      lines.push(`qiyu_provider_latency_quantile_ms{capability="${escapeLabel(row.capability)}",provider="${escapeLabel(row.provider)}",quantile="${quantile}"} ${value}`);
    }
    lines.push(`qiyu_provider_estimated_cost_fen{capability="${escapeLabel(row.capability)}",provider="${escapeLabel(row.provider)}"} ${row.estimated_cost_fen}`);
  }
  return { status: 200, body: `${lines.join('\n')}\n`, contentType: 'text/plain; version=0.0.4; charset=utf-8' };
}

function escapeLabel(value) { return String(value ?? '').replace(/[\\"]/g, (character) => `\\${character}`); }

// ---- 年龄人工复核（FB 级：第三方断言接入前的运营复核，PRD 3.9/AC-13）----
// 队列只暴露复核所需最小字段：状态、原因码、申诉时间与历史复核结论；
// 不含证件材料（本切片本就不收集），复核依据由审核员在 reason 中留痕。
function listInternalAgeReviews(store) {
  const reviews = [...store.accounts.values()]
    .filter((account) => account.age_status === 'AGE_REVIEW')
    .sort((a, b) => String(a.age_review_requested_at ?? '').localeCompare(String(b.age_review_requested_at ?? '')))
    .map((account) => ({
      account_id: account.account_id,
      age_status: account.age_status,
      reason_codes: account.age_reason_codes ?? [],
      review_requested_at: account.age_review_requested_at ?? null,
      declared_date_of_birth: null,
      decisions: [...store.ageReviewDecisions.values()]
        .filter((decision) => decision.account_id === account.account_id)
        .sort((a, b) => (a.created_at < b.created_at ? -1 : 1))
        .map(({ decision, reviewer_id, reason, created_at }) => ({ decision, reviewer_id, reason, created_at }))
    }));
  return ok({ age_reviews: reviews, note: 'FB 级人工复核：结论留痕可审计；公开上线前须替换为第三方年龄断言。' });
}

function decideInternalAgeReview(store, reviewer, path, body) {
  const accountId = decodeAccountId(path.split('/')[3]);
  const account = store.accounts.get(accountId);
  if (!account) throw apiError(404, 'RESOURCE_NOT_FOUND', '账户不存在');
  if (account.age_status !== 'AGE_REVIEW') throw apiError(409, 'STATE_TRANSITION_INVALID', '仅 AGE_REVIEW 状态可复核');
  const decision = body?.decision;
  if (!['PASS', 'DENIED_MINOR', 'MAINTAIN_REVIEW'].includes(decision)) {
    throw apiError(400, 'VALIDATION_ERROR', 'decision 只能是 PASS / DENIED_MINOR / MAINTAIN_REVIEW');
  }
  const reason = requiredText(body?.reason, 'reason');
  if (reason.length > 1000) throw apiError(400, 'VALIDATION_ERROR', 'reason 超过 1000 字');
  const record = { decision_id: store.next('agd'), account_id: accountId, reviewer_id: reviewer.reviewer_id, decision, reason, created_at: new Date().toISOString() };
  store.ageReviewDecisions.set(record.decision_id, record);
  if (decision === 'PASS') {
    account.age_status = 'AGE_PASS';
    account.age_reason_codes = ['MANUAL_REVIEW_PASSED'];
  } else if (decision === 'DENIED_MINOR') {
    account.age_status = 'AGE_DENIED_MINOR';
    account.age_reason_codes = ['MANUAL_REVIEW_DENIED'];
  }
  return ok({ decision: { decision_id: record.decision_id, account_id: accountId, decision, reviewer_id: reviewer.reviewer_id, created_at: record.created_at }, age_status: account.age_status, note: '复核结论已留痕；申诉材料与本决策记录按 30 天留存策略清理。' });
}

// ---- 审核员身份 / 双人审批 / 运营审计（域层与 PG 仓库共用路由层）----
async function listOpsAuditEvents(store, ops, url, reviewer) {
  requirePermission(reviewer, 'VIEW_AUDIT');
  const action = url.searchParams.get('action');
  const events = await ops.listAudit({ action });
  return ok({ audit_events: events, note: '运营审计为追加写：本接口只读，仓库不提供更新/删除入口（PG 侧由迁移 055 触发器强制）。' });
}

async function listDualApprovals(ops, url) {
  const state = url.searchParams.get('state');
  const validStates = ['REQUESTED', 'APPROVED', 'EXECUTED', 'REJECTED', 'EXPIRED'];
  if (state && !validStates.includes(state)) throw apiError(400, 'VALIDATION_ERROR', `state 只能是 ${validStates.join('/')}`);
  const requests = await ops.listDualApprovals(state);
  return ok({ dual_approvals: requests.map(({ payload_json, ...rest }) => ({ ...rest, payload: payload_json ? JSON.parse(payload_json) : null })), actions: Object.entries(reviewerIdentity.DUAL_CONTROLLED_ACTIONS).map(([action, spec]) => ({ action, ...spec })) });
}

async function createDualApproval(store, ops, reviewer, body) {
  const request = await ops.createApproval({ action: body?.action, target_id: body?.target_id, payload: body?.payload, requested_by: reviewer.reviewer_id, requester_roles: reviewer.roles, reason: body?.reason });
  return created({ dual_approval: { ...request, payload: request.payload_json ? JSON.parse(request.payload_json) : null }, note: '需另一名具备对应权限的审核员批准后才可执行（同一自然人多账号不构成真实职责分离）。' });
}

async function decideDualApproval(store, ops, reviewer, path, body) {
  const request = await ops.decideApproval({ approval_id: path.split('/')[3], reviewer_id: reviewer.reviewer_id, reviewer_roles: reviewer.roles, decision: body?.decision === 'APPROVE' ? 'APPROVE' : body?.decision === 'REJECT' ? 'REJECT' : body?.decision, reason: body?.reason });
  return ok({ dual_approval: { ...request } });
}

function createReviewerAccountRoute(store, reviewer, body) {
  requirePermission(reviewer, 'MANAGE_REVIEWERS');
  const mfaRequired = body?.mfa_required === true;
  const mfaSecret = mfaRequired ? reviewerIdentity.generateTotpSecret() : (body?.mfa_secret || null);
  const account = reviewerIdentity.createReviewerAccount(store, {
    reviewer_id: body?.reviewer_id, username: body?.username, password: body?.password, display_name: body?.display_name,
    roles: body?.roles, mfa_required: mfaRequired, mfa_secret: mfaSecret
  });
  reviewerIdentity.appendOpsAudit(store, { actor_type: 'REVIEWER', actor_id: reviewer.reviewer_id, action: 'REVIEWER_ACCOUNT_CREATED', resource_type: 'REVIEWER_ACCOUNT', resource_id: account.reviewer_id, after: { username: account.username, roles: account.roles, mfa_required: account.mfa_required } });
  // MFA 密钥只在创建响应中出现一次（不在任何存储/日志中重复出现）。
  return created({ reviewer: reviewerIdentity.publicAccount(account), mfa: mfaRequired ? { secret: account.mfa_secret, otpauth_uri: reviewerIdentity.totpUri(account) } : null });
}

function viewAgeSensitiveMaterial(store, reviewer, path, req) {
  const accountId = decodeAccountId(path.split('/')[3]);
  const account = store.accounts.get(accountId);
  if (!account) throw apiError(404, 'RESOURCE_NOT_FOUND', '账户不存在');
  if (!account.age_material_envelope) throw apiError(404, 'RESOURCE_NOT_FOUND', '该账户没有按需解密的材料封装（申报发生在配置 QIYU_OPS_MATERIAL_KEY 之前，或未产生有效申报）');
  const plaintext = reviewerIdentity.viewSensitiveMaterial(store, {
    reviewer, material_type: 'AGE_DECLARATION', resource_id: accountId, envelope: account.age_material_envelope, ip: requestIp(req)
  });
  return ok({ account_id: accountId, material: JSON.parse(plaintext), note: '本次调取已写入运营审计（SENSITIVE_MATERIAL_VIEWED，先留痕后解密）。' });
}

// ---- 封测期线下收款：人工发放订阅周期（PRD 9.4 可退款预订阅路径）----
// 发放走真实订阅周期（channel=MANUAL_OFFLINE_PAYMENT），从而复用到期、撤销与
// 权益账本的全部既有语义；撤销后当期已用量不回收，新预留立即失败。
function manualGrantSubscription(store, reviewer, body) {
  const accountId = typeof body?.account_id === 'string' ? body.account_id.trim() : '';
  const account = accountId && store.accounts.get(accountId);
  if (!account) throw apiError(404, 'RESOURCE_NOT_FOUND', '目标账户不存在');
  const plan = findPlan(body?.sku);
  if (!plan) throw apiError(400, 'VALIDATION_ERROR', 'sku 不在服务端目录中');
  const reason = requiredText(body?.reason, 'reason');
  if (reason.length > 1000) throw apiError(400, 'VALIDATION_ERROR', 'reason 超过 1000 字');
  const now = new Date();
  const subscription = {
    subscription_id: store.next('sub'), account_id: accountId, sku: plan.sku,
    channel: 'MANUAL_OFFLINE_PAYMENT', state: 'ACTIVE', auto_renew: false,
    disclosure_version: 'manual-offline-v1',
    period_start: now.toISOString(),
    period_end: new Date(now.getTime() + (plan.billing_cycle === 'QUARTER' ? 92 : 31) * 86400000).toISOString(),
    grace_period_end: null, refund_status: 'NONE', transaction_ref_hash: null,
    created_at: now.toISOString(), updated_at: now.toISOString(),
    manual_grant: { reviewer_id: reviewer.reviewer_id, reason, granted_at: now.toISOString() }
  };
  const order = {
    order_id: store.next('ord'), account_id: accountId, subscription_id: subscription.subscription_id,
    sku: plan.sku, amount_fen: plan.price_fen, currency: SUBSCRIPTION_CATALOG.currency,
    state: 'PAID_OFFLINE', channel: 'MANUAL_OFFLINE_PAYMENT', auto_renew: false,
    disclosure_version: 'manual-offline-v1', created_at: now.toISOString()
  };
  store.subscriptions.set(subscription.subscription_id, subscription);
  store.subscriptionOrders.set(order.order_id, order);
  const mediaService = new MediaEntitlementService({ store });
  const grant = mediaService.grantSubscriptionCycle({ subscription, product: plan, sourceEventId: `manual-${subscription.subscription_id}` });
  recordNotification(store, accountId, {
    dedupeKey: `SUBSCRIPTION_MANUAL_GRANT:${subscription.subscription_id}`,
    type: 'SUBSCRIPTION_MANUAL_GRANT',
    title: '订阅已由运营人工开通',
    body: `订阅（${plan.sku}）已按线下收款人工开通并按完整周期入账；本通知为账户级知情记录，不自动续费。`
  });
  return created({ subscription, order, entitlement_id: grant.entitlement_id, note: '线下收款人工发放：按完整订阅周期入账，撤销走 /internal/subscriptions/{id}/revoke。' });
}

async function revokeSubscriptionManually(store, reviewer, path, body) {
  const subscription = store.subscriptions.get(path.split('/')[3]);
  if (!subscription) throw apiError(404, 'RESOURCE_NOT_FOUND', '订阅不存在');
  if (subscription.channel !== 'MANUAL_OFFLINE_PAYMENT') throw apiError(409, 'STATE_TRANSITION_INVALID', '仅线下人工发放的订阅可由运营撤销');
  if (subscription.state === 'REVOKED') return ok({ subscription, note: '订阅已处于撤销状态。' });
  if (subscription.state !== 'ACTIVE') throw apiError(409, 'STATE_TRANSITION_INVALID', '当前状态不能撤销');
  // 双人审批（SUBSCRIPTION_MANUAL_REVOKE）：另一名安全管理员批准后才可执行。
  const ops = reviewerOpsFor(store);
  const approval = await ops.requireApprovedFor({ action: 'SUBSCRIPTION_MANUAL_REVOKE', target_id: subscription.subscription_id, reviewer_id: reviewer.reviewer_id });
  const reason = requiredText(body?.reason, 'reason');
  if (reason.length > 1000) throw apiError(400, 'VALIDATION_ERROR', 'reason 超过 1000 字');
  subscription.state = 'REVOKED';
  subscription.refund_status = 'FULL';
  subscription.updated_at = new Date().toISOString();
  subscription.manual_revoke = { reviewer_id: reviewer.reviewer_id, reason, revoked_at: subscription.updated_at, approval_id: approval.approval_id };
  await ops.markExecuted(approval, reviewer.reviewer_id);
  reviewerIdentity.appendOpsAudit(store, { actor_type: 'REVIEWER', actor_id: reviewer.reviewer_id, action: 'SUBSCRIPTION_REVOKED', resource_type: 'SUBSCRIPTION', resource_id: subscription.subscription_id, before: { state: 'ACTIVE' }, after: { state: 'REVOKED', refund_status: 'FULL' }, reason });
  return ok({ subscription, note: '已撤销：新额度预留立即失败，当期已用量不回收；退款请按原收款渠道退回。' });
}

function decodeAccountId(value) {
  try { return decodeURIComponent(value); } catch { return value; }
}

function getCharacter(store, account, path) {
  const character = ownCharacter(store, account.account_id, path.split('/')[4]);
  return ok({ character: publicCharacter(character, { includeHistory: true }) });
}

function requireDevelopmentPersonaReleaseStore(store) {
  if (typeof store.resolveAccountId === 'function') throw apiError(503, 'PERSONA_RELEASE_REQUIRES_REVIEWER_SESSION', '持久化运行时的人格发布须使用独立审核台和 reviewer 数据库会话');
}
function personaVersionPath(path) {
  const [, , , characterId, version] = path.split('/');
  return { characterId, version: Number(version) };
}
function internalPersonaVersion(store, path) {
  requireDevelopmentPersonaReleaseStore(store);
  const { characterId, version } = personaVersionPath(path);
  const character = store.characters.get(characterId);
  const entry = character?.persona_history?.find((item) => item.version === version);
  if (!character || !entry) throw apiError(404, 'RESOURCE_NOT_FOUND', '人格版本不存在');
  return { character, entry };
}
function replacePersonaVersion(character, entry) {
  const index = character.persona_history.findIndex((item) => item.version === entry.version);
  if (index < 0) throw new Error('人格版本替换目标不存在');
  character.persona_history[index] = entry;
}
function releaseApiError(error) { throw apiError(409, error.code || 'PERSONA_RELEASE_FAILED', error.message); }
function evaluatePersonaDraft(store, reviewer, path, body) {
  const { character, entry } = internalPersonaVersion(store, path);
  let updated;
  try { updated = personaRelease.recordEvaluation(entry, { suiteVersion: body?.suite_version, criticalPassRate: body?.critical_pass_rate, overallPassRate: body?.overall_pass_rate, reportRef: body?.report_ref, reviewerId: reviewer.reviewer_id }); } catch (error) { releaseApiError(error); }
  replacePersonaVersion(character, updated);
  return ok({ persona_version: publicPersonaVersion(updated) });
}
function shadowPersonaVersion(store, reviewer, path) {
  const { character, entry } = internalPersonaVersion(store, path);
  let updated;
  try { updated = personaRelease.startShadow(entry, { reviewerId: reviewer.reviewer_id }); } catch (error) { releaseApiError(error); }
  replacePersonaVersion(character, updated);
  return ok({ persona_version: publicPersonaVersion(updated) });
}
function canaryPersonaVersion(store, reviewer, path, body) {
  const { character, entry } = internalPersonaVersion(store, path);
  let updated;
  try { updated = personaRelease.promoteCanary(entry, { trafficPercent: body?.traffic_percent, reviewerId: reviewer.reviewer_id, shadowReportRef: body?.shadow_report_ref }); } catch (error) { releaseApiError(error); }
  replacePersonaVersion(character, updated);
  return ok({ persona_version: publicPersonaVersion(updated) });
}
async function stabilizePersonaVersion(store, reviewer, path, body) {
  const { character, entry } = internalPersonaVersion(store, path);
  // 双人审批（PERSONA_STABLE_RELEASE）：stable 是面向全部用户的不可逆发布动作。
  const ops = reviewerOpsFor(store);
  const approval = await ops.requireApprovedFor({ action: 'PERSONA_STABLE_RELEASE', target_id: `${character.character_id}@v${entry.version}`, reviewer_id: reviewer.reviewer_id });
  let updated;
  try { updated = personaRelease.promoteStable(entry, { reviewerId: reviewer.reviewer_id, canaryReportRef: body?.canary_report_ref }); } catch (error) { releaseApiError(error); }
  const priorStable = character.persona_history.find((item) => item.state === 'STABLE' && item.version !== updated.version);
  if (priorStable) replacePersonaVersion(character, personaRelease.retireStable(priorStable));
  replacePersonaVersion(character, updated);
  character.persona = updated.persona;
  character.version = updated.version;
  character.active_persona_version = updated.version;
  await ops.markExecuted(approval, reviewer.reviewer_id);
  reviewerIdentity.appendOpsAudit(store, { actor_type: 'REVIEWER', actor_id: reviewer.reviewer_id, action: 'PERSONA_RELEASED_STABLE', resource_type: 'PERSONA_VERSION', resource_id: `${character.character_id}@v${updated.version}`, after: { state: 'STABLE' }, reason: `approval=${approval.approval_id}` });
  return ok({ persona_version: publicPersonaVersion(updated), character: publicCharacter(character) });
}
function rollbackPersonaVersion(store, reviewer, path, body) {
  const { character, entry } = internalPersonaVersion(store, path);
  const target = character.persona_history.find((item) => item.version === Number(body?.rollback_to_version));
  if (!target) throw apiError(404, 'RESOURCE_NOT_FOUND', '回退目标人格版本不存在');
  let result;
  try { result = personaRelease.rollback(entry, target, { reviewerId: reviewer.reviewer_id, reason: body?.reason }); } catch (error) { releaseApiError(error); }
  replacePersonaVersion(character, result.current);
  replacePersonaVersion(character, result.target);
  character.persona = result.target.persona;
  character.version = result.target.version;
  character.active_persona_version = result.target.version;
  return ok({ rolled_back: publicPersonaVersion(result.current), restored: publicPersonaVersion(result.target), character: publicCharacter(character) });
}
function listInternalPersonaReleases(store) {
  requireDevelopmentPersonaReleaseStore(store);
  return ok({ persona_releases: [...store.characters.values()].map((character) => ({ character_id: character.character_id, account_id: character.account_id, active_persona_version: character.active_persona_version ?? character.version, versions: (character.persona_history ?? []).map(publicPersonaVersion) })) });
}

function updateCharacter(store, account, path, body) {
  const character = ownCharacter(store, account.account_id, path.split('/')[4]);
  if (body?.expected_version !== character.version) throw apiError(409, 'VERSION_CONFLICT', '角色版本冲突');
  const nextName = body?.name === undefined ? character.name : requiredText(body.name, 'name');
  const nextPersona = body?.persona === undefined ? character.persona : sanitizePersona(body.persona);
  const personaChanges = personaChangedFields(character.persona, nextPersona);
  if (body?.persona !== undefined && personaChanges.length > 0) {
    throw apiError(409, 'PERSONA_DRAFT_REQUIRED', '人格内容必须先创建草稿并完成评测、影子和灰度发布');
  }
  const changedFields = [...new Set([
    ...(nextName !== character.name ? ['name'] : []),
    ...personaChanges
  ])];
  if (changedFields.length === 0) return ok({ character: publicCharacter(character, { includeHistory: true }) });
  character.name = nextName;
  character.version += 1;
  return ok({ character: publicCharacter(character, { includeHistory: true }) });
}

function restoreOwnPersonaVersion(store, account, path, body) {
  const character = ownCharacter(store, account.account_id, path.split('/')[4]);
  if (body?.expected_version !== character.version) throw apiError(409, 'VERSION_CONFLICT', '角色版本已变化，请刷新版本记录后重试');
  if (body?.confirm !== true) throw apiError(400, 'VALIDATION_ERROR', '请明确确认恢复历史人格');
  if (Object.keys(body).some(key => !['expected_version', 'confirm', 'reason'].includes(key))) throw apiError(400, 'VALIDATION_ERROR', '回退只接受版本、确认与原因，不接受客户端人格快照');
  const reason = requiredNote(body.reason);
  if (!reason || reason.length > 120) throw apiError(400, 'VALIDATION_ERROR', '请填写 1-120 字的回退原因');
  const targetVersion = Number(path.split('/')[6]);
  const target = character.persona_history?.find(entry => entry.version === targetVersion);
  if (!target) throw apiError(404, 'RESOURCE_NOT_FOUND', '历史人格版本不存在');
  if (target.state !== 'RETIRED') throw apiError(409, 'PERSONA_RESTORE_NOT_ALLOWED', '只能恢复曾生效的历史版本，不能直接启用草稿或当前版本');
  const result = createPersonaDraft(store, account, `/api/v1/characters/${character.character_id}/persona-versions`, {
    expected_version: character.version, persona: target.persona, note: `回退至 v${targetVersion}：${reason}`
  });
  const restored = character.persona_history.at(-1);
  restored.restored_from_version = targetVersion;
  result.body.persona_version = publicPersonaVersion(restored);
  result.body.character = publicCharacter(character, { includeHistory: true });
  return result;
}

function createPersonaDraft(store, account, path, body) {
  const character = ownCharacter(store, account.account_id, path.split('/')[4]);
  if (body?.expected_version !== character.version) throw apiError(409, 'VERSION_CONFLICT', '角色版本冲突');
  const persona = sanitizePersona(body?.persona);
  const changedFields = personaChangedFields(character.persona, persona);
  if (changedFields.length === 0) throw apiError(400, 'VALIDATION_ERROR', '人格档案必须包含至少一处变更');
  const nextVersion = Math.max(...(character.persona_history ?? []).map((entry) => entry.version), character.version) + 1;
  const draft = personaRelease.createDraft({ version: nextVersion, persona, changedFields, note: requiredNote(body?.note), parentVersion: character.active_persona_version ?? character.version });
  if (body?.release_mode === 'draft') {
    // 运营管道形态：保留 DRAFT，由审核员走评测/影子/灰度/双人审批发布。
    character.persona_history.push(draft);
    return created({ persona_version: publicPersonaVersion(draft), character: publicCharacter(character) });
  }
  // 封测口径（2026-09-12 产品决定）：本人改自己角色的人格 → 保存即生效，
  // 改完立刻能按新人格对话与合成语音。运营侧管道与版本历史/回滚不受影响
  // （见 persona-release-service 头注）。
  const released = personaRelease.promoteSelfEditStable(draft, { accountId: account.account_id });
  character.persona_history.push(released);
  const priorStable = (character.persona_history ?? []).find((item) => item.state === 'STABLE' && item.version !== released.version);
  if (priorStable) replacePersonaVersion(character, personaRelease.retireStable(priorStable));
  character.persona = released.persona;
  // Optimistic character revision and persona sequence are different counters:
  // unreleased drafts may leave gaps in the persona sequence.
  character.version += 1;
  character.active_persona_version = released.version;
  return created({ persona_version: publicPersonaVersion(released), character: publicCharacter(character) });
}

// PRD 3.2.1 用户可见可改的人格档案字段；系统安全边界由服务端持有，不在此列。
const PERSONA_TEXT_FIELDS = ['worldview', 'age_setting', 'relationship_to_user', 'personality', 'expression_style'];
const PERSONA_LIST_FIELDS = ['hard_boundaries', 'example_behaviors'];
// 角色性别：驱动语音合成选择男声/女声，也进入人格提示词；未设定用默认音色。
const PERSONA_GENDERS = new Set(['male', 'female', 'unspecified']);
const PERSONA_TEXT_MAX = 500;
const PERSONA_LIST_ITEM_MAX = 200;

function sanitizePersona(input) {
  if (input === undefined || input === null) return emptyPersona();
  if (typeof input !== 'object' || Array.isArray(input)) throw apiError(400, 'VALIDATION_ERROR', 'persona 必须是对象');
  const persona = emptyPersona();
  persona.gender = normalizePersonaGender(input.gender, true);
  for (const field of PERSONA_TEXT_FIELDS) {
    const value = input[field];
    if (value === undefined || value === null || value === '') continue;
    if (typeof value !== 'string') throw apiError(400, 'VALIDATION_ERROR', `persona.${field} 必须是字符串`);
    const trimmed = value.trim();
    if (!trimmed) continue;
    if (trimmed.length > PERSONA_TEXT_MAX) throw apiError(400, 'VALIDATION_ERROR', `persona.${field} 超过 ${PERSONA_TEXT_MAX} 字`);
    persona[field] = trimmed;
  }
  for (const field of PERSONA_LIST_FIELDS) {
    const value = input[field];
    if (value === undefined || value === null) continue;
    if (!Array.isArray(value)) throw apiError(400, 'VALIDATION_ERROR', `persona.${field} 必须是字符串数组`);
    const items = [];
    for (const item of value) {
      if (typeof item !== 'string') throw apiError(400, 'VALIDATION_ERROR', `persona.${field} 必须是字符串数组`);
      const trimmed = item.trim();
      if (!trimmed) continue;
      if (trimmed.length > PERSONA_LIST_ITEM_MAX) throw apiError(400, 'VALIDATION_ERROR', `persona.${field} 单项超过 ${PERSONA_LIST_ITEM_MAX} 字`);
      items.push(trimmed);
    }
    if (items.length > 10) throw apiError(400, 'VALIDATION_ERROR', `persona.${field} 最多 10 项`);
    persona[field] = items;
  }
  const unknown = Object.keys(input).filter((key) => !PERSONA_TEXT_FIELDS.includes(key) && !PERSONA_LIST_FIELDS.includes(key) && key !== 'gender');
  if (unknown.length > 0) throw apiError(400, 'VALIDATION_ERROR', `persona 不支持字段：${unknown.join(', ')}`);
  return persona;
}

function emptyPersona() {
  return { gender: 'unspecified', worldview: '', age_setting: '', relationship_to_user: '', personality: '', expression_style: '', hard_boundaries: [], example_behaviors: [] };
}

// 存量角色的 persona 没有 gender（JSONB 原样保存），读取侧统一经此归一。
// strict 模式用于用户输入校验：非枚举值直接 400，不静默吞掉拼写错误。
function normalizePersonaGender(value, strict = false) {
  if (value === undefined || value === null || value === '') return 'unspecified';
  if (PERSONA_GENDERS.has(value)) return value;
  if (strict) throw apiError(400, 'VALIDATION_ERROR', 'persona.gender 只能是 male、female 或 unspecified');
  return 'unspecified';
}

// 世界状态是短期、可理解的情境数据；人格、安全结论和确认关系事实均不能写入这里。
const WORLD_MOOD_CODES = new Set(['CALM', 'HAPPY', 'TIRED', 'CONCERNED', 'NEUTRAL']);
const WORLD_LOCATION_CODES = new Set(['UNSPECIFIED', 'HOME', 'CAFE', 'PARK', 'STUDIO', 'LIBRARY', 'WORKPLACE']);
const WORLD_STATE_MAX_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function getWorldState(store, account, path) {
  const character = ownCharacter(store, account.account_id, path.split('/')[4]);
  return ok({ world_state: publicWorldState(currentWorldState(store, account, character)) });
}

function updateWorldState(store, account, path, body) {
  const character = ownCharacter(store, account.account_id, path.split('/')[4]);
  const state = currentWorldState(store, account, character);
  if (!Number.isInteger(body?.expected_version) || body.expected_version !== state.state_version) throw apiError(409, 'VERSION_CONFLICT', '世界状态版本冲突');
  const patch = validatedWorldStatePatch(store, account, character, body);
  if (Object.keys(patch).length === 0) throw apiError(400, 'VALIDATION_ERROR', '至少修改一个世界状态字段');
  return ok({ world_state: publicWorldState(transitionWorldState(store, state, patch, 'USER_PATCH')) });
}

function resetWorldState(store, account, path) {
  const character = ownCharacter(store, account.account_id, path.split('/')[4]);
  const state = currentWorldState(store, account, character);
  const defaults = defaultWorldStateValues();
  return ok({ world_state: publicWorldState(transitionWorldState(store, state, defaults, 'USER_RESET')), reset: true });
}

function currentWorldState(store, account, character) {
  const state = initializeWorldState(store, account.account_id, character.character_id);
  if (state.expires_at && new Date(state.expires_at).getTime() <= Date.now()) return transitionWorldState(store, state, defaultWorldStateValues(), 'SYSTEM_EXPIRED');
  return state;
}

function initializeWorldState(store, accountId, characterId) {
  const existing = store.worldStates.get(characterId);
  if (existing) return existing;
  const now = new Date().toISOString();
  const state = { world_state_id: store.next('wst'), account_id: accountId, character_id: characterId, ...defaultWorldStateValues(), source: 'TEMPLATE_DEFAULT', state_version: 1, reset_at: now, updated_at: now };
  store.worldStates.set(characterId, state);
  recordWorldStateEvent(store, state, defaultWorldStateValues(), 'TEMPLATE_DEFAULT', 0, 1, now);
  return state;
}

function defaultWorldStateValues() {
  return { mood_code: 'NEUTRAL', location_code: 'UNSPECIFIED', wardrobe_asset_id: null, active_event_refs: [], expires_at: null };
}

function validatedWorldStatePatch(store, account, character, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw apiError(400, 'VALIDATION_ERROR', '世界状态必须是对象');
  const allowed = new Set(['expected_version', 'mood_code', 'location_code', 'wardrobe_asset_id', 'active_event_refs', 'expires_at']);
  const unknown = Object.keys(body).filter((key) => !allowed.has(key));
  if (unknown.length) throw apiError(400, 'VALIDATION_ERROR', `世界状态不支持字段：${unknown.join(', ')}`);
  const patch = {};
  if (body.mood_code !== undefined) {
    if (!WORLD_MOOD_CODES.has(body.mood_code)) throw apiError(400, 'VALIDATION_ERROR', 'mood_code 不在批准枚举中');
    patch.mood_code = body.mood_code;
  }
  if (body.location_code !== undefined) {
    if (!WORLD_LOCATION_CODES.has(body.location_code)) throw apiError(400, 'VALIDATION_ERROR', 'location_code 不在批准枚举中');
    patch.location_code = body.location_code;
  }
  if (body.wardrobe_asset_id !== undefined) {
    if (body.wardrobe_asset_id !== null) throw apiError(409, 'WORLD_STATE_WARDROBE_UNAVAILABLE', '当前开发切片尚未接入已审核服装资产，不能绑定 wardrobe_asset_id');
    patch.wardrobe_asset_id = null;
  }
  if (body.active_event_refs !== undefined) {
    if (!Array.isArray(body.active_event_refs) || body.active_event_refs.length > 5 || body.active_event_refs.some((id) => typeof id !== 'string' || !id)) throw apiError(400, 'VALIDATION_ERROR', 'active_event_refs 必须是最多5项的资产 ID 数组');
    const uniqueRefs = [...new Set(body.active_event_refs)];
    for (const assetId of uniqueRefs) {
      const asset = ownAsset(store, account.account_id, assetId);
      if (asset.character_id !== character.character_id || asset.state !== 'ACTIVE') throw apiError(400, 'WORLD_STATE_EVENT_REF_INVALID', '世界状态事件只能引用当前角色的已确认有效资产');
    }
    patch.active_event_refs = uniqueRefs;
  }
  if (body.expires_at !== undefined) {
    if (body.expires_at === null) patch.expires_at = null;
    else {
      const expires = new Date(body.expires_at);
      if (typeof body.expires_at !== 'string' || Number.isNaN(expires.getTime()) || expires.getTime() <= Date.now() || expires.getTime() - Date.now() > WORLD_STATE_MAX_TTL_MS) throw apiError(400, 'VALIDATION_ERROR', 'expires_at 必须是未来7天内的 ISO 时间');
      patch.expires_at = expires.toISOString();
    }
  }
  return patch;
}

function transitionWorldState(store, state, patch, source) {
  const previousVersion = state.state_version;
  const now = new Date().toISOString();
  Object.assign(state, patch, { source, state_version: previousVersion + 1, updated_at: now });
  if (source === 'USER_RESET') state.reset_at = now;
  recordWorldStateEvent(store, state, patch, source, previousVersion, state.state_version, now);
  return state;
}

function recordWorldStateEvent(store, state, patch, source, previousVersion, newVersion, occurredAt) {
  const event = { event_id: store.next('wse'), world_state_id: state.world_state_id, account_id: state.account_id, character_id: state.character_id, patch, source_type: source, previous_version: previousVersion, new_version: newVersion, occurred_at: occurredAt };
  store.worldStateEvents.set(event.event_id, event);
}

function publicWorldState(state) {
  return { world_state_id: state.world_state_id, state_version: state.state_version, mood_code: state.mood_code, location_code: state.location_code, wardrobe_asset_id: state.wardrobe_asset_id, active_event_refs: state.active_event_refs, expires_at: state.expires_at, reset_at: state.reset_at, updated_at: state.updated_at };
}

function worldStateSnapshot(store, worldStateId, version) {
  if (!worldStateId || !Number.isInteger(version) || version < 1) return null;
  const events = [...store.worldStateEvents.values()]
    .filter((item) => item.world_state_id === worldStateId && item.new_version <= version)
    .sort((left, right) => left.new_version - right.new_version);
  if (!events.length || events[0].previous_version !== 0 || events.at(-1).new_version !== version) return null;
  const state = { world_state_id: worldStateId, account_id: events[0].account_id, character_id: events[0].character_id, ...defaultWorldStateValues(), state_version: 0, reset_at: null, updated_at: null };
  for (const event of events) {
    if (event.previous_version !== state.state_version || event.character_id !== state.character_id) return null;
    Object.assign(state, event.patch, { state_version: event.new_version, updated_at: event.occurred_at });
    if (event.source_type === 'TEMPLATE_DEFAULT' || event.source_type === 'USER_RESET') state.reset_at = event.occurred_at;
  }
  return state;
}

function personaChangedFields(previous, next) {
  return [...Object.keys(emptyPersona())].filter((field) => JSON.stringify(previous?.[field] ?? null) !== JSON.stringify(next[field] ?? null));
}

function requiredNote(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw apiError(400, 'VALIDATION_ERROR', 'note 必须是字符串');
  const trimmed = value.trim();
  if (trimmed.length > 200) throw apiError(400, 'VALIDATION_ERROR', 'note 超过 200 字');
  return trimmed;
}

function createConversation(store, account, body) {
  authorize(account, 'CREATE_CONVERSATION', store);
  const character = resolveCharacterScope(store, account.account_id, { characterId: body.character_id }).character;
  const conversation = { conversation_id: store.next('cnv'), account_id: account.account_id, character_id: character.character_id, status: 'OPEN', created_at: new Date().toISOString(), retention_expires_at: plusDays(account.raw_interaction_retention_days || 90) };
  store.conversations.set(conversation.conversation_id, conversation);
  return created({ conversation });
}

function pauseConversation(store, account, path) {
  // Pause is an exit/control action, so it remains available during safety or
  // account-review states. It never sends content or changes safety status.
  authorize(account, 'DATA_RIGHTS', store);
  const conversation = ownConversation(store, account.account_id, path.split('/')[4]);
  if (conversation.status === 'USER_PAUSED') return ok({ conversation, paused: true });
  if (conversation.status !== 'OPEN') throw apiError(409, 'STATE_TRANSITION_INVALID', '当前会话不能暂停');
  conversation.status = 'USER_PAUSED';
  conversation.paused_at = new Date().toISOString();
  return ok({ conversation, paused: true });
}

function resumeConversation(store, account, path) {
  // 用户显式请求恢复即解除退出意图设置的账户级暂停；年龄、安全模式、
  // 必要告知与服务状态仍必须重新通过（authorize 在下方统一重检）。
  if (account.user_pause_state === 'PAUSED') account.user_pause_state = 'ACTIVE';
  authorize(account, 'SEND_MESSAGE', store);
  const conversation = ownConversation(store, account.account_id, path.split('/')[4]);
  if (conversation.status === 'OPEN') return ok({ conversation, resumed: true });
  if (conversation.status !== 'USER_PAUSED') throw apiError(409, 'STATE_TRANSITION_INVALID', '当前会话不能恢复');
  conversation.status = 'OPEN';
  conversation.resumed_at = new Date().toISOString();
  return ok({ conversation, resumed: true });
}

function deleteConversation(store, account, path) {
  const conversation = ownConversation(store, account.account_id, path.split('/')[4]);
  const result = require('./domain/memory-deletion').deleteMemory({ store, account, scope: 'CONVERSATION', id: conversation.conversation_id });
  const roles=store.roleCreationAccounts?.get(account.account_id);
  if(roles) require('./persistence/postgres-role-creation').purgeRoleCreation(roles,{accountId:account.account_id,conversationId:conversation.conversation_id});
  return ok({ conversation: { conversation_id: conversation.conversation_id, status: conversation.status, deleted_at: conversation.deleted_at }, ...result });
}

// Both text channels and completed calls publish through this boundary. A
// queued extractor must never swallow an unrelated relationship episode.
const { memoryV31Enabled, memoryV31Assignment } = require('./domain/memory-v31-rollout');
function finishMemoryTurn(store, account, conversation, user, assistant, options) {
  // The intro source marker survives early exits (refusal, attachment or a
  // shared source) and must be present before summary selection on success.
  let sealed=false;
  const seal=()=>{
    if(!sealed && options.contextPack?.role_style && assistant?.ai_generated) {
      sealed=true;
      require('./role-creation/context').seal(store,account.account_id,conversation,assistant,options.contextPack);
    }
  };
  try {
    return publishMemoryTurn(store,account,conversation,user,assistant,options,seal);
  } finally { seal(); }
}

function publishMemoryTurn(store, account, conversation, user, assistant, options, seal) {
  const { stamp, contextPack, summaryGenerator, lifeEvents, provider } = options;
  const current = store.account(account.account_id) || account;
  if (chatGrant.context.getStore()?.notice === chatGrant.version) return null;
  if (!user || !assistant.ai_generated || !user.text?.trim() || user.attachments?.length ||
      assistant.shared_dependencies?.length || user.deleted_at || !assistant.text?.trim() ||
      conversation.deleted_at || conversation.status === 'DELETED' ||
      stamp?.revocation_epoch !== Number(current.revocation_epoch || 0)) return null;
  const controls = user.memory_refused ? {refused:true} : !v41Scope.allowsLegacyWrite(stamp?.v41) ? stamp.v41 :
    applyMemoryFactControls(store, account.account_id, conversation, user);
  if (controls.refused || controls.ambiguous) {
    user.memory_refused = assistant.memory_refused = true;
    return null;
  }
  if (!completeMemoryTurn(current, user, assistant, stamp)) return null;
  seal();
  if (memoryV41.enabled(account.account_id) && v41Scope.state(store,account.account_id).grant) {
    return v41Write.publish(store, current, conversation, user, assistant, stamp);
  }
  if (!v41Scope.allowsLegacyWrite(stamp.v41)) return null;
  if (!memoryV31Enabled(account.account_id, 'turn') || stamp.rollout?.group === 'control') return null;
  const text = user.text;
  const episode = deriveEpisodeCandidate({ text, characterId: conversation.character_id, worldState: contextPack?.world_state });
  const fictional = episode?.normalized_value?.semantic_domain === 'FICTIONAL_SHARED';
  const unclear = episode?.normalized_value?.clarification_required;
  const automatic = fictional || unclear ? null : recordAutomaticMemory(store, current, conversation, user);
  const proposed = contextPack?.role_intro?.carried ? null : options.proposed;
  const verbatim = proposed?.type === 'development_note' && proposed.normalized_value?.text === text &&
    (proposed.display_text === '你提到：“' + text + '”' || proposed.display_text === text) && text.length <= 120 &&
    !/[？?]|假设|如果|反话|转述|同事|故事|这次|本次/.test(text);
  const fact = deriveFactCandidate(text, contextPack) || (verbatim
    ? { type:'development_note', normalized_value:{ text }, display_text:proposed.display_text } : null);
  const source = fictional ? episode : unclear || ['AUTOMATIC', 'EXISTING', 'REJECTED'].includes(automatic?.action) ? null
    : automatic?.candidate || episode || (automatic?.action === 'QUEUED' && !fact?.normalized_value?.fact_key ? null : fact);
  let candidate = null;
  if (source && isNewMemoryCandidate(store, account.account_id, conversation.character_id, source)) {
    candidate = {
      candidate_id: store.next('memc'), account_id: account.account_id, character_id: conversation.character_id,
      state: 'CANDIDATE', version: 1, type: source.type,
      normalized_value: source.normalized_value, display_text: source.display_text,
      provider, expires_at: plusDays(30), source_message_id: user.message_id,
      conflicts_with: detectAssetConflicts(store, account.account_id, conversation.character_id, source.display_text, source.normalized_value)
    };
    store.candidates.set(candidate.candidate_id, candidate);
  }
  if (/^(?:那|这)(?:是|个是)(?:我们)?故事里的事[。！]?$/.test(text)) {
    const targets = (contextPack?.active_life_events || []).filter(e => e.event_id);
    if (targets.length === 1) require('./domain/followup-service').blockFollowupsForDomainChange({
      store, accountId: account.account_id, eventId: targets[0].event_id
    });
  }
  if (options.showConsent && memoryV31Enabled(account.account_id, 'web') && current.automatic_memory_preference_source !== 'USER' &&
      !current.automatic_memory_prompted && automaticMemoryCandidate(user.text)) {
    current.automatic_memory_prompted = true;
    options.preferencePrompt = { version: Number(current.automatic_memory_preference_version || 0) };
  }
  if (summaryGenerator) enqueueConversationSummary({ store, account: current, conversation, summaryGenerator, allowPrevious:options.summaryReadEnabled !== false });
  if (lifeEvents && allowEventWrite(current) && !fictional && !unclear) enqueueLifeEventExtraction({ store, account: current, conversation, message:user });
  return candidate;
}

function runChatProvider(store, conversation, reservation, pack, sourceId, generate) {
  if (!store.runMemoryProvider) return generate();
  const deadlines = [conversation.retention_expires_at,pack.conversation_summary?.retention_expires_at,pack.role_intro?.expires_at,
    ...(pack.automatic_assets || []).map(a => a.valid_until),
    ...(pack.confirmed_assets || []).map(a => a.valid_until)].filter(Boolean).map(Date.parse);
  return store.runMemoryProvider({reservation,conversationId:conversation.conversation_id,sourceId,
    expiresAt:deadlines.length ? Math.min(...deadlines) : null}, generate);
}

async function sendMessage(store, account, path, body, replyGenerator, summaryGenerator, textModerator, streamingReplyGenerator = null, embeddingProvider = null, imageStore = null, devFlags = null, summaryReadEnabled = true, showConsent = false, roleConfig=null, canPresent=false) {
  const stamp = admitMemoryTurn(account);
  const lifeEventExtractionEnabled = Boolean(devFlags && devFlagEnabled(devFlags, 'LIFE_EVENTS', account.account_id));
  const memoryRefsEnabled = memoryReferencesEnabled(store, account.account_id, devFlags);
  const conversationId = path.split('/')[4];
  const attachmentIds = requestedContextImageIds(body?.attachments);
  const suppliedText = typeof body?.content?.text === 'string' ? body.content.text.trim() : '';
  if (!suppliedText && attachmentIds.length === 0) throw apiError(400, 'VALIDATION_ERROR', 'content.text 或图片附件至少提供一项');
  const text = suppliedText || '请看看我分享的这张图片。';
  // 注销/封禁是硬阻断，优先于资源解析与固定安全响应（与 access-policy 的 ACCOUNT_NOT_OPEN 同源）。
  if (account.account_status !== 'OPEN') throw apiError(403, 'ACCOUNT_NOT_OPEN', '账户当前不可进行伴侣互动');
  const conversation = ownConversation(store, account.account_id, conversationId);
  requireOpenConversation(conversation);
  const activeSafety = responseForExistingSafetyMode(account.safety_mode);
  if (activeSafety) return createSafetyResponse(store, account, conversation, text, activeSafety);
  const safety = assessSafety(text);
  if (safety) return createSafetyResponse(store, account, conversation, text, safety);
  // A conversation can outlive a change to age, notice, service, or user-pause
  // state.  Fixed crisis responses above remain available without involving a
  // model; every ordinary interaction must re-check admission before content
  // moderation, quota reservation, or provider invocation.
  authorize(account, 'SEND_MESSAGE', store);
  const rolePolicy=await require('./role-creation/chat-policy').chatPolicy(store,account,conversation,attachmentIds.length,roleConfig);
  if(rolePolicy.strict && typeof textModerator!=='function')throw apiError(503,'DEPENDENCY_UNAVAILABLE','文字审核暂不可用。');
  if (typeof textModerator === 'function') {
    const moderation = await moderateTextWithMetric(store, account, textModerator, { text, conversationId: conversation.conversation_id, direction: 'INPUT' }, {scope:'formal'});
    if (!moderation || !['PASS', 'REVIEW', 'BLOCK'].includes(moderation.decision)) throw apiError(502, 'TEXT_MODERATION_RESPONSE_INVALID', '内容审核未返回有效决策');
    // 封测口径（2026-09-12 事故复盘）：仅 Block 直接拦截；Review 是灰区信号，
    // 放行给模型并保留审核留痕，运营侧事后复核。此前 Review 也一刀切兜底，
    // 叠加供应商误判（普通问句被认成 Ad Review）会让用户完全无法对话。
    if (moderation.decision === 'BLOCK'||(rolePolicy.strict&&moderation.decision!=='PASS')) return createModerationResponse(store, account, conversation, text, moderation);
  }
  if (store.cnMembership && attachmentIds.length) await require('./domain/cn-membership-usage').requireQuota(store,'IMAGE');
  const contextImages = await resolveContextImages(store, account, conversation, attachmentIds, imageStore);
  // A correction must suspend the obsolete value even when generation is
  // interrupted. This update commits with admission, before the external wait.
  const scoped = memoryV41.enabled(account.account_id) && chatGrant.context.getStore()?.notice !== chatGrant.version
    ? v41Write.prepareTurn(store,account,conversation,text,stamp) : null;
  if (v41Scope.dormant(store,account.account_id)) stamp.v41=v41Scope.snapshot(store,account,conversation);
  const allowLegacyWrite = v41Scope.allowsLegacyWrite(stamp.v41);
  const initialControls = !allowLegacyWrite ? scoped || stamp.v41 : applyMemoryFactControls(store,account.account_id,conversation,{text,actor:'USER'});
  const refusal = initialControls.refused ? initialControls : null;
  const control = refusal ? { saved_asset_ids:refusal.savedAssetIds, clarification_required:refusal.ambiguous } : undefined;
  // 技术设计 8.4/7.5：请求 stream:true 且配置了流式生成器时走 202 ACCEPTED——
  // 模型调用、额度预留与终稿持久化全部发生在一次性 SSE 令牌的消费请求中，
  // 未消费的令牌不产生任何模型调用或额度副作用。
  if (attachmentIds.length === 0 && body?.stream === true && streamingReplyGenerator && typeof streamingReplyGenerator.generateStream === 'function') {
    return acceptStreamingMessage(store, account, conversation, text, lifeEventExtractionEnabled && allowLegacyWrite, memoryRefsEnabled, { stamp, summaryGenerator, summaryReadEnabled, control, showConsent, canPresent });
  }
  let reservation;
  const modelStartedAt = Date.now();
  try {
    reservation = reserveDailyChatUsage(store, { accountId: account.account_id, estimatedInputTokens: estimateInputTokens(text) });
  } catch (error) {
    throw dailyUsageApiError(error);
  }
  try {
    const contextPack = await buildContextPack(store, account, conversation, text, embeddingProvider, devFlags, null, summaryReadEnabled);
    contextPack.context_images = contextImages;
    require('./role-creation/chat-policy').mark(contextPack,rolePolicy);
    const localPrompt = canPresent && stamp.v41?.readable && v41Interactions.reservePrompt(store,account,conversation,text,contextPack);
    if (stamp.v41 && !localPrompt) v41Interactions.claimFeedback(store,account,contextPack);
    const modelReply = localPrompt ? localPrompt.reply : await runChatProvider(store,conversation,reservation,contextPack,null,async () => {
      const reply = normalizeUnpromptedCharacterSelfIntroduction(
        await observeReply('sync',()=>replyGenerator(text, contextPack)),text,contextPack.character?.name
      );
      return guardPersonaReply(reply, {
        text, contextPack, replyGenerator: (input,pack)=>observeReply('repair',()=>replyGenerator(input,pack)),
        normalize: (item) => normalizeUnpromptedCharacterSelfIntroduction(item, text, contextPack.character?.name)
      });
    });
    recordOperationMetric(store, { accountId: account.account_id, provider: modelReply.provider, modelVersion: modelReply.model_version, inputTokens: inputTokensFromProviderUsage(modelReply.usage, reservation.reservation_tokens), outputTokens: Number(modelReply.usage?.output_tokens ?? modelReply.usage?.completion_tokens ?? 0), latencyMs: Date.now() - modelStartedAt, outcome: modelReply.ai_generated === false ? 'FALLBACK' : 'COMPLETED' });
    const authorityClaim = assessModelOutputAuthority(modelReply.reply_text);
    if (authorityClaim) {
      releaseDailyChatUsage(store, reservation);
      reservation = null;
      // A1 三通道一致性（A4 奇偶性测试抓到的缺口）：输出侧守卫拦截的是模型
      // 回复，用户消息本身已通过安全与输入审核并落库——SSE 通道在受理时即
      // 入队提取，非流式在此也必须入队，否则同一条消息两通道提取行为分叉。
      const guardResponse = createModelAuthorityGuardResponse(store, account, conversation, text, authorityClaim);
      if (allowLegacyWrite && lifeEventExtractionEnabled && allowEventWrite(account) && !finalTurnEvents(account) && !isMemoryRefusal(text)) enqueueLifeEventExtraction({ store, account, conversation, message: guardResponse.body.user_message });
      return guardResponse;
    }
    if (typeof textModerator === 'function') {
      const moderation = await moderateTextWithMetric(store, account, textModerator, { text: modelReply.reply_text, conversationId: conversation.conversation_id, direction: 'OUTPUT' }, {scope:'formal'});
      if (!moderation || !['PASS', 'REVIEW', 'BLOCK'].includes(moderation.decision)) throw apiError(502, 'TEXT_MODERATION_RESPONSE_INVALID', '内容审核未返回有效决策');
      // Legacy replies retain their prior policy. Newly created roles require an explicit PASS.
      if (moderation.decision === 'BLOCK'||(rolePolicy.strict&&moderation.decision!=='PASS')) {
        // The provider response is deliberately neither persisted nor exposed.
        // This is a final output gate, so the user is not charged for a reply
        // that the system replaces with a deterministic safety message.
        releaseDailyChatUsage(store, reservation);
        reservation = null;
        // 同上：输出审核拦截的是回复不是用户消息，提取照常入队（与 SSE 一致）。
        const guardResponse = createOutputModerationResponse(store, account, conversation, text, moderation);
        if (allowLegacyWrite && lifeEventExtractionEnabled && allowEventWrite(account) && !finalTurnEvents(account) && !isMemoryRefusal(text)) enqueueLifeEventExtraction({ store, account, conversation, message: guardResponse.body.user_message });
        return guardResponse;
      }
    }
    await contextPack[VERIFY_OUTBOUND]?.();
    if (stamp.revocation_epoch !== Number(store.account(account.account_id)?.revocation_epoch || 0)) {
      throw apiError(409,'MEMORY_CONTEXT_CHANGED','记忆或对话已变化，请重新发送');
    }
    const createdAt = nextTurnTime(store, conversation.conversation_id);
    const retentionExpiresAt = plusDays(account.raw_interaction_retention_days || 90);
    const userMessage = { memory_turn: { ...stamp, completed:false }, message_id: store.next('msg'), conversation_id: conversation.conversation_id, actor: 'USER', text: suppliedText, attachments: attachmentIds.map((asset_id) => ({ asset_id, purpose: 'CONTEXT_IMAGE' })), provider: null, ai_generated: false, created_at: createdAt, retention_expires_at: retentionExpiresAt };
    // The state used to generate this response belongs to the response itself,
    // not to whatever state the character may have when TTS is requested later.
    require('./domain/private-shared-context').assertPrivateSharedContext(store,account,conversation,contextPack);
    if(contextPack.shared_dependencies?.length)modelReply.memory_candidate=null;
    const assistantMessage = { shared_dependencies:contextPack.shared_dependencies||[], message_id: store.next('msg'), conversation_id: conversation.conversation_id, actor: 'ASSISTANT', text: modelReply.reply_text, provider: modelReply.provider, model_version: modelReply.model_version, ai_generated: modelReply.ai_generated !== false, world_state_id: contextPack.world_state.world_state_id, world_state_version: contextPack.world_state.state_version, created_at: createdAt, retention_expires_at: retentionExpiresAt };
    const presentation = localPrompt && v41Interactions.bindPrompt(store,account,localPrompt,assistantMessage);
    store.messages.set(userMessage.message_id, userMessage);
    if (store.cnMembership && attachmentIds.length && assistantMessage.ai_generated) {
      await require('./domain/cn-membership-usage').consumeQuota(store,'IMAGE');
    }
    for (const assetId of attachmentIds) store.mediaAssets.get(assetId).message_id = userMessage.message_id;
    markEffectiveChatTurn(userMessage, assistantMessage);
    store.messages.set(assistantMessage.message_id, assistantMessage);
    const memoryOptions = {stamp, showConsent, summaryReadEnabled, contextPack, summaryGenerator, lifeEvents:lifeEventExtractionEnabled && allowEventWrite(account),
      proposed:modelReply.memory_candidate, provider:modelReply.provider};
    const candidate = finishMemoryTurn(store, account, conversation, userMessage, assistantMessage, memoryOptions);
    // 来源落库（通道一）：本轮实际注入项随助手消息固化为引用快照。
    if (memoryRefsEnabled && !localPrompt) {
      const refs = replyMemoryRefs(contextPack, modelReply);
      recordMessageMemoryRefs({ store, account, conversation, message: assistantMessage, refs });
      recordRecallDelivery(assistantMessage, contextPack, modelReply, refs, 'SYNC');
    }
    const usage = store.cnMembership && !assistantMessage.ai_generated
      ? releaseDailyChatUsage(store,reservation)
      : commitDailyChatUsage(store, reservation, { billedInputTokens: inputTokensFromProviderUsage(modelReply.usage, reservation.reservation_tokens) });
    const stream = mintStreamToken(store, account, conversation, assistantMessage);
    return created({ user_message: publicMessage(userMessage), assistant_message: publicMessage(assistantMessage),
      ...(presentation ? {memory_presentation:presentation} : {}), memory_control:control, automatic_memory_prompt:memoryOptions.preferencePrompt, memory_candidate: candidate, provider: modelReply.provider, disclaimer: modelReply.disclaimer, usage, stream });
  } catch (error) {
    try { releaseDailyChatUsage(store, reservation); } catch { /* The original failure remains primary. */ }
    throw dailyUsageApiError(error);
  }
}

// 上下文包按技术设计 7.2/7.3 的开发子集构建：安全指令由 Adapter 负责，
// 这里提供有限最近对话、当前角色、Top-K 已确认关系资产与短期世界状态。
const RECENT_CONTEXT_LIMIT = 20;
const CONFIRMED_ASSET_TOP_K = 20;

function memoryV3RecallEnabled(store, accountId) {
  return typeof store.loadMemoryV3Recall === 'function' && memoryV3ReadEnabled(accountId);
}

function memoryReferencesEnabled(store, accountId, devFlags) {
  return memoryV41.enabled(accountId) || memoryV3RecallEnabled(store, accountId) || Boolean(devFlags && devFlagEnabled(devFlags, 'MEMORY_REFERENCES', accountId));
}

const memoryV3Uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function memoryV3Character(store, account, url) {
  const characterId = url.searchParams.get('character_id');
  if (!memoryV3Uuid.test(characterId ?? '')) throw apiError(400, 'VALIDATION_ERROR', '角色无效');
  ownCharacter(store, account.account_id, characterId);
  return characterId;
}

async function memoryThreadsRoute(store, account, path, url,capable) {
  const characterId = memoryV3Character(store, account, url);
  const visible=v41Controls.projectionFilter(store,account.account_id,characterId,capable);
  const cursor = url.searchParams.get('cursor');
  const limit = Number(url.searchParams.get('limit') ?? 20);
  if ((cursor !== null && !memoryV3Uuid.test(cursor)) || !Number.isInteger(limit) || limit < 1 || limit > 50) {
    throw apiError(400, 'VALIDATION_ERROR', '游标或页长无效');
  }
  const scope = { accountId: account.account_id, characterId };
  const threadId = path.split('/')[4];
  const entry = ({ stage, display_text, asset_id, asset_version, message_id, expressed_at, effective_date }) => ({
    stage, display_text, asset_id, asset_version: String(asset_version), message_id, expressed_at, effective_date: effective_date ?? null
  });
  const thread = (row) => ({ thread_id: row.thread_id, version: String(row.version), current: entry(row) });
  if (!threadId) {
    const rows = await store.listMemoryThreads({ ...scope, cursor, limit: limit + 1 });
    return ok({ threads: rows.slice(0, limit).filter(visible).map(thread), next_cursor: rows.length > limit ? rows[limit - 1].thread_id : null });
  }
  const [row] = memoryV3Uuid.test(threadId) ? await store.listMemoryThreads({ ...scope, threadId, limit: 1 }) : [];
  if (!row || !visible(row)) throw apiError(404, 'RESOURCE_NOT_FOUND', '事件线索不存在或已失效');
  const rows = await store.listMemoryThreadEntries({ ...scope, threadId, cursor, limit: limit + 1 });
  return ok({
    thread: thread(row),
    linked_life_event: row.life_event_id ? { event_id: row.life_event_id, version: row.life_event_version } : null,
    entries: rows.slice(0, limit).filter(visible).map(entry),
    next_cursor: rows.length > limit ? rows[limit - 1].asset_id : null
  });
}

async function buildContextPack(store, account, conversation, text, embeddingProvider = null, devFlags = null, currentId = null, summaryReadEnabled = true, options = {}) {
  const character = store.characters.get(conversation.character_id);
  const guardOutbound = createOutboundMemoryGuard(store, account, conversation, currentId);
  if (chatGrant.context.getStore()?.notice === chatGrant.version || v41Scope.dormant(store,account.account_id)) {
    // No retrieval or external embedding on the single-sentence grant.
    return guardOutbound({ user_message:text, character:null, conversation_id:conversation.conversation_id,
      recent_context:[], unsummarized_context:[], confirmed_assets:[], automatic_assets:[],
      conversation_summary:null, user_preferences:null, unresolved_fact_conflicts:[], world_state:{} });
  }
  const interval = v41Scope.snapshot(store,account,conversation);
  const facts = factRecallFilter(store, account.account_id, conversation.character_id, text);
  const allHistory = conversationMessages(store, conversation.conversation_id);
  const history = filterRevokedMessages(store, account.account_id, conversation.character_id,allHistory)
    .filter(v41Controls.historyFilter(store,account,conversation))
    .filter(m => !interval || v41Scope.sameInterval(m,interval))
    .filter(m => !m.memory_turn?.role_intro_derived)
    .filter(m => m.message_id !== currentId && (!m.memory_turn || m.memory_turn.completed) &&
      !retentionExpired(m) && facts.allowMessage(m));
  const shared = privateSharedContext(store,account,conversation,history);
  const messages = shared.messages;
  const summary = interval || !summaryReadEnabled || !memoryV31Enabled(account.account_id, 'summaryRead') || facts.suppressSummary || shared.hasDerived ? null : validSummary([...store.conversationSummaries.values()], messages, conversation.conversation_id, account.revocation_epoch);
  const unSummarized = summary ? messages.slice(messages.findIndex((message) => message.message_id === summary.source_to_id) + 1) : messages;
  const recentContext = unSummarized
    .slice(-RECENT_CONTEXT_LIMIT)
    .map(({ actor, text, message_id, memory_turn, call_session_id, retention_expires_at }) =>
      options.nativeRealtime ? { actor, text, message_id, memory_turn, call_session_id, retention_expires_at } : { actor, text });
  // 六项能力 A1 注入（只做加法）：LIFE_EVENTS/MEMORY_REFERENCES 任一开启（按
  // 账户白名单）→ confirmed_assets 附 asset_id、新增 active_life_events（≤5 条
  // 有效事件）与 memory_refs（本轮实际注入项快照）。两开关全关时上下文包
  // 与既有形状逐字一致（qwen prompt 文本不变，评测基线不受影响）。
  const lifeEventsOn = devFlags && devFlagEnabled(devFlags, 'LIFE_EVENTS', account.account_id);
  const memoryRefsOn = memoryReferencesEnabled(store, account.account_id, devFlags);
  const enriched = options.nativeRealtime || lifeEventsOn || memoryRefsOn;
  const v41 = memoryV41.enabled(account.account_id);
  const recallQuery = text || (!v41 && memoryV3RecallEnabled(store, account.account_id) ? recentContext.findLast((item) => item.actor === 'USER')?.text : '') || '';
  const canRecall = !interval || interval.readable;
  const selection = canRecall ? await rankAssetsForContext(store, account.account_id, conversation.character_id, recallQuery, embeddingProvider, recentContext, conversation.conversation_id) : [];
  const rankedAssets = selection.filter(facts.allowAsset);
  const scopedFacts = canRecall ? activeAssets(store, account.account_id).filter((asset) => asset.character_id === conversation.character_id) : [];
  const unresolvedKeys = unresolvedFactKeys(scopedFacts);
  const contextPack = {
    ...(shared.sources.length?{shared_sources:shared.sources}:{}),
    ...(shared.dependencies.length?{shared_dependencies:shared.dependencies}:{}),
    ...(v41 && canRecall && memoryV41.decisionFor ? {memory_decision:memoryV41.decisionFor(selection)} : {}),
    prompt_bundle_version: 'pb_1.0_dev',
    character: character ? publicCharacter(character) : null,
    conversation_id: conversation.conversation_id,
    user_message: text,
    recent_context: recentContext,
    unsummarized_context: contextBridge(unSummarized, RECENT_CONTEXT_LIMIT, text, { requireMatch: v41 }),
    unresolved_fact_conflicts: scopedFacts.filter((asset) => unresolvedKeys.has(explicitFact(asset.display_text)?.key)).map(({ asset_id, version }) => ({ asset_id, version })).slice(0, 10),
    conversation_summary: summary ? { summary_id: summary.summary_id, source_to_id: summary.source_to_id, version: 1, text: summary.text } : null,
    ...(options.nativeRealtime && summary ? { native_summary_message_ids: messages
      .slice(messages.findIndex(item => item.message_id === summary.source_from_id), messages.length - unSummarized.length)
      .map(item => item.message_id) } : {}),
    confirmed_assets: rankedAssets.filter((asset) => asset.origin !== 'AUTOMATIC')
      .map(({ asset_id, type, display_text, version }) => (enriched ? { asset_id, type, display_text, version } : { type, display_text, version })),
    automatic_assets: rankedAssets.filter((asset) => asset.origin === 'AUTOMATIC')
      .map(({ asset_id, type, display_text, version, valid_until, automatic_policy_version, value }) => ({
        asset_id, type, display_text, version, origin: 'AUTOMATIC', valid_until: valid_until || null,
        ...(v41 && automatic_policy_version==='v4.1' && type==='PREFERENCE' &&
          value?.fact_key?.startsWith('user.preference.drink:') && ['like','dislike'].includes(value.fact_value)
          ? { user_preference:value.fact_value } : {})
      })),
    user_preferences: publicPreferencesOrNull(store.userPreferences?.get(`${account.account_id}:${conversation.character_id}`)),
    world_state: publicWorldState(currentWorldState(store, account, character))
  };
  if (lifeEventsOn && canRecall) {
    contextPack.active_life_events = v41
      ? memoryV41.lifeEventsForContext(store,account.account_id,conversation.character_id,text,recentContext,rankedAssets)
      : activeLifeEventsForContext(store, account.account_id, conversation.character_id, text)
      .filter(event => !event.domain || event.domain === 'REAL_LIFE');
  }
  if (memoryRefsOn) {
    // 先给正文和引用分配同一份预算，终稿再按实际发送条目对账。
    contextPack.memory_refs = budgetMemoryRefs(contextPack, rankedAssets);
  }
  if (options.nativeRealtime) return contextPack;
  const pack = guardOutbound(contextPack, rankedAssets, messages);
  return store.roleCreation || store.roleCreationAccounts
    ? require('./role-creation/context').attach(store,account,conversation,pack,v41 ? history : allHistory) : pack;
}

// Confirmed events: rank query-relevant completed experiences too, with at most
// two recent completed events as a lexical-miss fallback; total remains five.
const ACTIVE_LIFE_EVENTS_TOP = 5;
function activeLifeEventsForContext(store, accountId, characterId, query = '') {
  const events = [...(store.lifeEvents?.values() ?? [])].filter(event => {
    if (event.account_id !== accountId || event.character_id !== characterId || event.deleted_at) return false;
    const asset = store.assets.get(event.current_asset_id);
    return asset?.state === 'ACTIVE' && !asset.deleted_at && asset.account_id === accountId && asset.character_id === characterId &&
      asset.version === event.asset_version && withinAssetWindow(asset) &&
      !blockedMemorySource(store,event) && !blockedMemorySource(store,asset);
  });
  const completedFallback = new Set(events.filter(event => event.status === 'COMPLETED')
    .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at))).slice(0, 2).map((event) => event.event_id));
  return events
    .filter((event) => ['PLANNED', 'IN_PROGRESS', 'COMPLETED'].includes(event.status))
    .map((event) => ({ ...event, relevance: bigramJaccard(event.title, query) }))
    .filter((event) => event.status !== 'COMPLETED' || event.relevance > 0 || completedFallback.has(event.event_id))
    .sort((left, right) => right.relevance - left.relevance || (left.updated_at === right.updated_at ? String(right.event_id).localeCompare(String(left.event_id)) : left.updated_at < right.updated_at ? 1 : -1))
    .slice(0, ACTIVE_LIFE_EVENTS_TOP)
    .map((event) => ({ event_id: event.event_id, version: event.version, domain: event.domain, event_kind: event.event_kind, title: event.title, status: event.status, scheduled_at: event.scheduled_at ?? null, time_precision: event.time_precision }));
}

// Hard boundaries and commitments do not compete for ordinary recall slots.
async function rankAssetsForContext(store, accountId, characterId, query, embeddingProvider = null, recentContext = [], conversationId = null) {
  if (v41Scope.dormant(store,accountId)) return [];
  if (memoryV41.enabled(accountId)) {
    const filter = factRecallFilter(store, accountId, characterId, query);
    const assets = activeAssets(store, accountId).filter(a => a.character_id === characterId &&
      v41Scope.readableAsset(store,a) && filter.allowAsset(a) && eligibleEpisodeForRecall(a, query));
    return memoryV41.recall({ store, accountId, characterId, query, recentContext, assets, conversationId,
      embeddingProvider, limit: CONFIRMED_ASSET_TOP_K });
  }
  const strict = memoryV3RecallEnabled(store, accountId) && memoryV31Enabled(accountId, 'ranking');
  const subject = strict ? recallSubject(query, recentContext) : query;
  const scopedAssets = activeAssets(store, accountId).filter(asset => (!characterId || asset.character_id === characterId)
    && !blockedMemorySource(store, asset)
    && eligibleEpisodeForRecall(asset, query));
  const conflictingKeys = unresolvedFactKeys(scopedAssets);
  const allAssets = scopedAssets.filter(asset => !conflictingKeys.has(explicitFact(asset.display_text)?.key));
  const guaranteed = allAssets.filter(asset => ['boundary', 'commitment'].includes(asset.type));
  const competitive = allAssets.filter(asset => !['boundary', 'commitment'].includes(asset.type));
  if (!competitive.length) return guaranteed;
  const byId = new Map(competitive.map(asset => [asset.asset_id, asset]));
  const lexical = rankRelationshipAssets(competitive, { accountId, characterId, query: subject, limit: competitive.length });
  const terms = lexicalPhrases(subject);
  const phrases = new Map();
  for (const asset of lexical) {
    const matched = [...lexicalPhrases(asset.display_text)].filter(term => terms.has(term)).length;
    if (matched) phrases.set(asset.asset_id, matched);
  }

  const queryModelVersion = embeddingProvider?.modelVersion || DEVELOPMENT_EMBEDDING_MODEL_VERSION;
  const indexed = competitive.filter(asset => asset.index_state === 'READY');
  const vectors = [];
  if (indexed.length && query) {
    try {
      const queryVector = embeddingProvider && typeof embeddingProvider.embed === 'function'
        ? await boundedRecall(() => embeddingProvider.embed(query)) : deterministicEmbedding(query);
      if (queryVector && typeof store.rankActiveAssetsByVector === 'function') {
        const rows = await boundedRecall(() => store.rankActiveAssetsByVector({
          accountId, characterId, queryVector, embeddingModelVersion: queryModelVersion, limit: CONFIRMED_ASSET_TOP_K
        }));
        for (const item of rows ?? []) {
          const asset = byId.get(item.asset_id);
          if (asset?.index_state === 'READY' && (item.version == null || String(asset.version) === String(item.version))) vectors.push(item);
        }
      } else if (queryVector) {
        for (const asset of indexed) {
          const embedding = store.assetEmbeddings?.get(asset.asset_id);
          if (embedding && embedding.version === asset.version && embedding.embedding_model_version === queryModelVersion) {
            vectors.push({ asset_id: asset.asset_id, score: cosineSimilarity(embedding.embedding, queryVector) });
          }
        }
      }
      vectors.sort((a, b) => b.score - a.score);
    } catch {
      vectors.length = 0; // Optional branch unavailable. Retain deterministic lexical order.
    }
  }
  const { topicAssets, threads } = strict
    ? await store.loadMemoryV3Recall({ accountId, characterId, matchedAssetIds: subject
      ? [...new Set([...phrases.keys(), ...vectors.map(row => row.asset_id)])] : null })
    : { topicAssets: [], threads: [] };
  const { threadIds, selected } = selectThreadEvidence(threads, byId, query, subject);
  const ranked = fuseRankings({ lexical, vectors, topicAssets, byId, phrases, strict })
    .filter(asset => !threadIds.has(asset.asset_id));
  if (!strict) return [...guaranteed, ...ranked.slice(0, CONFIRMED_ASSET_TOP_K)];
  return [...guaranteed, ...boundedAssets([selected, ...ranked], CONFIRMED_ASSET_TOP_K)];
}

async function boundedRecall(operation) {
  let timer;
  try { return await Promise.race([Promise.resolve().then(operation), new Promise((resolve) => { timer = setTimeout(() => resolve(null), 250); })]); }
  finally { clearTimeout(timer); }
}

// 角色名只在用户明确询问身份时才需要出现。该门禁补充提示词约束：
// 它只移除回复开头的机械自报姓名，不改写正文、不创造新的角色内容。
function normalizeUnpromptedCharacterSelfIntroduction(modelReply, userText, characterName, allowEmpty = false) {
  if (!modelReply || typeof modelReply.reply_text !== 'string' || typeof characterName !== 'string' || !characterName.trim() || asksCharacterIdentity(userText)) return modelReply;
  const replyText = modelReply.reply_text.trimStart();
  const prefixes = [`我是${characterName.trim()}`, `我叫${characterName.trim()}`];
  const prefix = prefixes.find((item) => replyText.startsWith(item));
  if (!prefix) return modelReply;
  const stripped = replyText.slice(prefix.length).replace(/^[\s，,。！!：:、-]+/, '');
  return stripped || allowEmpty ? { ...modelReply, reply_text: stripped } : modelReply;
}

function asksCharacterIdentity(value) {
  if (typeof value !== 'string') return false;
  const text = value.replace(/\s+/g, '');
  return /(?:你|您)(?:是谁|叫什么(?:名字)?|叫啥|的?名字(?:是什么|是啥)|怎么称呼|是什么身份)|(?:介绍一下你自己|自我介绍|你的身份)/.test(text);
}

function conversationMessages(store, conversationId) {
  return [...store.messages.values()]
    .filter((item) => item.conversation_id === conversationId && !item.deleted_at)
    .sort(chronological);
}

function chronological(a, b) {
  if (a.message_id && b.message_id) return compareMessages(a,b);
  if (a.created_at !== b.created_at) return a.created_at < b.created_at ? -1 : 1;
  return a.message_id < b.message_id ? -1 : 1;
}

// The email shell needs one consistent snapshot. Read from this account transaction
// and the same V3.1 projections as the individual endpoints, even before a new chat.
async function emailCompanionHome(context, account) {
  const { store, url } = context;
  const capable=context.req.headers['x-memory-scope']==='v4.1';
  const accountId = account.account_id;
  const { companionFeatures } = require('./production/email-companion-features');
  const result = {
    access: (await route({ ...context, url: new URL('/api/v1/trial-access', url) })).body,
    features: await companionFeatures(store.client, accountId, apiError,undefined,
      require('./role-creation').switches(context.roleCreation,accountId).dialogue_model==='kimi-k3'),
    age: context.emailAuthenticated ? emailAgeStatus(account) : ageStatus(account),
    notices: [publicNotice(store.noticeFor(accountId))],
    notifications: listNotifications(store, account, context.closedTrialAccess).body.notifications,
  };
  if(context.roleCreation?.enabled||context.roleCreation?.readExisting)result.role_privacy_available=true;
  if (result.age.status !== 'AGE_PASS' || result.notices.some(n => !require('./domain/authorize-action').currentNoticeDisplayed(n))) return ok(result);
  const characters = ownCharacters(store, accountId);
  if (memoryV41.enabled(accountId)) {
    if (capable) result.memory_preference=v41Scope.preference(store,account,true);
    else result.upgrade_required=true;
  }
  const roles = characters.filter(role => role.status === 'ACTIVE');
  if(context.roleCreation?.enabled && !roles.length &&
      require('./role-creation').switches(context.roleCreation,accountId).enabled &&
      require('./domain/access-policy').evaluateAccess(account,'CREATE_CHARACTER',{noticeDisplayed:true}).allowed) {
    await require('./role-creation/events').record(store,accountId,'creation_eligible','first');
  }
  const capacity = characterCapacityForAccount(accountId, { emailAuthenticated: true,membership:store.cnMembership });
  result.character_management = {
    active_capacity: capacity, active_count: roles.length, available_slots: Math.max(0, capacity - roles.length),
    lifecycle_enabled: false,
    ...emailArchive.management(context,accountId,capacity,characters),
  };
  result.characters = roles.map(({ character_id, name, version }) => (
    result.character_management.archive_enabled ? { character_id, name, version } : { character_id, name }
  ));
  const requested = url.searchParams.get('character_id');
  const role = requested === null ? roles[0] : roles.find(r => r.character_id === requested);
  if (requested !== null && !role) throw apiError(404, 'RESOURCE_NOT_FOUND', '角色不存在');
  const finishHome = () => ok(context.roleCreation
    ? require('./role-creation').home(result,store,accountId,context.roleCreation) : result);
  if (!role) return finishHome();
  const id = role.character_id;
  const sameRole = item => item.character_id === id;
  const conversation = ownConversations(store, accountId).filter(c => c.status === 'OPEN' && sameRole(c)).at(-1);
  Object.assign(result, {
    character: role, conversation:conversation && result.memory_preference
      ? {...conversation,memory_mode:v41Controls.mode(store,account,conversation)}:conversation, feedback: ownTrialFeedback(store, accountId),
    world: getWorldState(store, account, '/api/v1/characters/' + id + '/world-state').body.world_state,
    references: listReferenceImages(store, account, '/api/v1/characters/' + id + '/reference-images').body.media_assets,
    candidates: ownCandidates(store, accountId).filter(sameRole),
    assets: activeAssets(store, accountId).filter(sameRole)
      .filter(row=>(capable || row.automatic_policy_version!=='v4.1') && v41Scope.readableAsset(store,row))
      .map(row=>capable?v41Controls.management(store,row):row),
    timeline: timelineEntries(store, accountId, 'all',capable).filter(sameRole),
  });
  if (conversation) {
    const history = new URL('/api/v1/conversations/' + conversation.conversation_id + '/messages?limit=50', url);
    result.messages = listMessages(store, account, history.pathname, history).body.messages;
  }
  return finishHome();
}

function ownCharacters(store, accountId) {
  return [...store.characters.values()].filter((item) => item.account_id === accountId)
    .sort(chronological)
    .map(publicCharacter);
}

function ownConversations(store, accountId) {
  return [...store.conversations.values()].filter((item) => item.account_id === accountId && item.status !== 'DELETED')
    .sort(chronological)
    .map(({ conversation_id, character_id, status, created_at, retention_expires_at }) => ({ conversation_id, character_id, status, created_at, ...(retention_expires_at ? { retention_expires_at } : {}) }));
}

function listMessages(store, account, path, url) {
  const conversation = ownConversation(store, account.account_id, path.split('/')[4]);
  const limit = messagePageLimit(url.searchParams.get('limit'));
  const cursor = url.searchParams.get('cursor');
  const all = conversationMessages(store, conversation.conversation_id);
  let page;
  let nextCursor = null;
  if (cursor) {
    const cursorIndex = all.findIndex((item) => item.message_id === cursor);
    if (cursorIndex === -1) throw apiError(404, 'RESOURCE_NOT_FOUND', '分页游标不存在');
    const start = Math.max(0, cursorIndex - limit);
    page = all.slice(start, cursorIndex);
    nextCursor = start > 0 ? all[start].message_id : null;
  } else {
    page = all.slice(-limit);
    nextCursor = all.length > page.length ? page[0].message_id : null;
  }
  return ok({ messages: page.map(message=>publicMessage(require('./domain/shared-history-projection').sharedHistoryProjection(store,account.account_id,message))), next_cursor: nextCursor });
}

function getMessage(store, account, path) {
  const item = store.messages.get(path.split('/')[4]);
  const conversation = item && store.conversations.get(item.conversation_id);
  if (!item || item.deleted_at || !conversation || conversation.deleted_at ||
      conversation.account_id !== account.account_id || conversation.status === 'DELETED') {
    throw apiError(404, 'RESOURCE_NOT_FOUND', '消息不存在');
  }
  const projected = require('./domain/shared-history-projection').sharedHistoryProjection(store,account.account_id,item);
  return ok({ message: publicMessage(projected) });
}

// SSE 回放（技术设计 8.4/7.5 的开发子集）：POST 已持久化完整回复，本端点把终稿按句
// 切分为 chunk 事件一次性回放。它不是供应商 token 级实时流，也不含逐段输出审核；
// 那些属于生产化流式安全范围。
function mintStreamToken(store, account, conversation, assistantMessage) {
  const token = `st_${randomUUID()}`;
  const now = Date.now();
  for (const [key, value] of streamTokens) if (value.expiresAt < now) streamTokens.delete(key);
  streamTokens.set(token, { accountId: account.account_id, conversationId: conversation.conversation_id, assistantMessageId: assistantMessage.message_id, text: assistantMessage.text, characterVersion: store.characters.get(conversation.character_id)?.version, expiresAt: now + STREAM_TOKEN_TTL_MS, used: false });
  return { stream_url: `/api/v1/conversation-streams/${token}`, stream_token: token, stream_expires_at: new Date(now + STREAM_TOKEN_TTL_MS).toISOString(), replay: true };
}

// ---- 真流式（技术设计 8.4 ACCEPTED 合同 + 7.5 逐段输出门禁）----
// POST stream:true 只受理与签发一次性令牌；模型调用、额度预留、逐段审核、
// 终稿持久化都在 SSE 消费请求内完成。令牌未消费则无任何副作用。
// Keep the older LIFE_EVENTS contract isolated during the V3.1 rollout.
function finalTurnEvents(account) {
  return memoryV31Enabled(account.account_id, 'events');
}
function allowEventWrite(account) {
  return memoryV31Assignment(account.account_id).group === 'compat' || finalTurnEvents(account);
}

function acceptStreamingMessage(store, account, conversation, text, lifeEventExtractionEnabled, memoryRefsEnabled, memory) {
  const userMessage = { message_id: store.next('msg'), conversation_id: conversation.conversation_id, actor: 'USER', text, provider: null, ai_generated: false, created_at: nextTurnTime(store, conversation.conversation_id), retention_expires_at: plusDays(account.raw_interaction_retention_days || 90) };
  store.messages.set(userMessage.message_id, userMessage);
  userMessage.memory_turn = { ...memory.stamp, completed: false };
  if (memory.control) userMessage.memory_refused = true;
  memory.lifeEvents = lifeEventExtractionEnabled && finalTurnEvents(account);
  if (lifeEventExtractionEnabled && allowEventWrite(account) && !memory.lifeEvents && !isMemoryRefusal(text)) enqueueLifeEventExtraction({ store, account, conversation, message: userMessage });
  const token = `st_${randomUUID()}`;
  const now = Date.now();
  streamTokens.set(token, { memory, providerGrant: chatGrant.context.getStore(), mode: 'live', accountId: account.account_id, conversationId: conversation.conversation_id, userMessageId: userMessage.message_id, text, characterVersion: store.characters.get(conversation.character_id)?.version, expiresAt: now + STREAM_TOKEN_TTL_MS, used: false });
  return accepted({
    status: 'ACCEPTED', user_message: publicMessage(userMessage), assistant_message: null, memory_candidate: null,
    stream: { stream_url: `/api/v1/conversation-streams/${token}`, stream_token: token, stream_expires_at: new Date(now + STREAM_TOKEN_TTL_MS).toISOString(), mode: 'live' },
    note: '已受理。在 30 秒内以 GET 消费 stream_url 建立流式连接；令牌一次性，未消费不产生模型调用或额度扣减。'
  });
}

function verifyStreamMemory(store, account, entry) {
  const current = store.account(account.account_id);
  const source = store.messages.get(entry.userMessageId);
  const v41=entry.memory.stamp.v41;
  if ((!v41 && (v41Scope.dormant(store,account.account_id) ||
        (memoryV41.enabled(account.account_id) && entry.providerGrant?.notice!==chatGrant.version))) ||
      (v41 && (!current || !v41Scope.sameScope(v41,v41Scope.snapshot(store,current,
        ownConversation(store,account.account_id,entry.conversationId)))))) {
    throw apiError(409,'MEMORY_CONTEXT_CHANGED','记忆范围已变化，请重新发送');
  }
  if (!current || entry.memory.stamp.revocation_epoch !== Number(current.revocation_epoch || 0) ||
      !source || source.deleted_at || source.memory_revoked_at || source.conversation_id !== entry.conversationId ||
      (source.retention_expires_at && Date.parse(source.retention_expires_at) <= Date.now())) {
    throw apiError(409,'MEMORY_CONTEXT_CHANGED','记忆或对话已变化，请重新发送');
  }
}

function getConversationStream(store, account, path, requestId, streamingReplyGenerator, replyGenerator, textModerator, embeddingProvider = null, devFlags = null,roleConfig=null) {
  const token = path.split('/')[4];
  const entry = streamTokens.get(token);
  if (!entry || entry.accountId !== account.account_id) throw apiError(404, 'RESOURCE_NOT_FOUND', '流式回放不存在');
  if (entry.used) throw apiError(409, 'STATE_TRANSITION_INVALID', '流式令牌已使用，请用消息接口读取终态');
  if (entry.expiresAt < Date.now()) { streamTokens.delete(token); throw apiError(410, 'CONTENT_REVOKED', '流式令牌已过期'); }
  entry.used = true;
  if (entry.mode === 'live') verifyStreamMemory(store, account, entry);
  if (entry.mode === 'live') return liveConversationStream(store, account, entry, requestId, streamingReplyGenerator, replyGenerator, textModerator, embeddingProvider, devFlags,roleConfig);
  const assistantMessage = store.messages.get(entry.assistantMessageId);
  if (!assistantMessage || !v41Controls.mayReuseMessage(store,account.account_id,assistantMessage) ||
      (assistantMessage.memory_turn?.v41 &&
       assistantMessage.memory_turn.v41.revision!==v41Scope.state(store,account.account_id).revision)) {
    throw apiError(410,'CONTENT_REVOKED','回复来源已失效');
  }
  if(require('./domain/shared-history-projection').sharedHistoryProjection(store,account.account_id,assistantMessage).text===null)throw apiError(410,'CONTENT_REVOKED','回复来源已失效');
  const finalText = assistantMessage.text;
  return {
    status: 200,
    sse: {
      requestId,
      events: [
        { event: 'message.accepted', data: { request_id: requestId, assistant_message_id: entry.assistantMessageId } },
        ...streamChunks(finalText).map((chunk, index) => ({ event: 'message.chunk', data: { sequence: index + 1, text: chunk } })),
        { event: 'message.completed', data: { message_id: entry.assistantMessageId, version: assistantMessage?.version ?? 1, media_eligible: { tts: true, image: false } } }
      ]
    }
  };
}

// 真流式执行体（技术设计 7.5）：额度预留→Qwen 流式→按句片段过本地权限门禁
// 与 OUTPUT 审核→通过才下发 chunk；拦截/失败走 replaced/failed 终态并释放额度。
// 生成期间释放账户锁，片段与终态各自核对已提交的撤权版本。
function liveConversationStream(requestStore, account, entry, requestId, streamingReplyGenerator, replyGenerator, textModerator, embeddingProvider = null, devFlags = null,roleConfig=null) {
  const produce = (store, emit, signal) => chatGrant.context.run(entry.providerGrant, async () => {
    const conversation = ownConversation(store, account.account_id, entry.conversationId);
    requireOpenConversation(conversation);
    const checkCharacter = () => {
      verifyStreamMemory(store, account, entry);
      const { character } = resolveCharacterScope(store, account.account_id, { conversationId: entry.conversationId });
      if (entry.characterVersion !== undefined && character.version !== entry.characterVersion) throw apiError(409, 'CHARACTER_SCOPE_CHANGED', '角色已更新，请重新发送');
    };
    checkCharacter();
    const activeSafety = responseForExistingSafetyMode(account.safety_mode) || assessSafety(entry.text);
    if (activeSafety) {
      const assistantMessageId = store.next('msg');
      emit('safety.response', { request_id: requestId, code: activeSafety.code, assistant_message_id: assistantMessageId });
      persistStreamingFinal(store, account, conversation, { reply_text: activeSafety.text, provider: 'safety-policy', model_version: 'deterministic-safety-v1', ai_generated: false }, { assistantMessageId, emit, requestId, usage: null, candidate: null });
      return;
    }
    authorize(account, 'SEND_MESSAGE', store);
    const rolePolicy=await require('./role-creation/chat-policy').chatPolicy(store,account,conversation,0,roleConfig);
    if(rolePolicy.strict && typeof textModerator!=='function')throw apiError(503,'DEPENDENCY_UNAVAILABLE','文字审核暂不可用。');
    let reservation;
    try {
      reservation = reserveDailyChatUsage(store, { accountId: account.account_id, estimatedInputTokens: estimateInputTokens(entry.text) });
    } catch (error) {
      emit('message.failed', { request_id: requestId, code: error.code || 'DAILY_CHAT_LIMIT_REACHED', retryable: false });
      return;
    }
    const assistantMessageId = store.next('msg');
    emit('message.accepted', { request_id: requestId, assistant_message_id: assistantMessageId });
    let sequence = 0;
    let settled = false;
    const release = () => { if (!settled) { settled = true; store.turnUnresolved = true; try { releaseDailyChatUsage(store, reservation); } catch { /* 事务已回滚则忽略 */ } } };
    const commitUsage = (modelReply) => {
      if (settled) return null;
      const result = store.cnMembership && modelReply.ai_generated===false
        ? releaseDailyChatUsage(store,reservation)
        : commitDailyChatUsage(store,reservation,{
          billedInputTokens:inputTokensFromProviderUsage(modelReply.usage,reservation.reservation_tokens)
        });
      settled = true;
      return result;
    };
    let contextPack, fragmentReviewFailed = false;
    try {
      // buildContextPack 包含异步的 pgvector 召回。必须先等待完成，
      // 否则 Qwen 只会收到 Promise，角色姓名、人格与记忆都会丢失。
      contextPack = await buildContextPack(store, account, conversation, entry.text, embeddingProvider, devFlags, entry.userMessageId, entry.memory.summaryReadEnabled);
      require('./role-creation/chat-policy').mark(contextPack,rolePolicy);
      checkCharacter();
      const onFragment = async (fragment) => {
        if (fragmentReviewFailed) return false;
        // V3 publishes only the verified final text, including across chunk boundaries.
        if(rolePolicy.strict)return !signal?.aborted;
        checkCharacter();
        const visibleFragment = normalizeUnpromptedCharacterSelfIntroduction(
          { reply_text: fragment },
          entry.text,
          contextPack.character?.name,
          true
        ).reply_text;
        // 模型偶发地把“我是角色名”单独作为首句时，去除后不应产生一个空 SSE 气泡。
        if (!visibleFragment) return true;
        // 本地确定性门禁（7.5 本地规则，零成本）先于供应商审核。
        if (assessModelOutputAuthority(visibleFragment)) return false;
        if (typeof textModerator === 'function') {
          let moderation;
          try {
            moderation = await moderateTextWithMetric(store,account,textModerator,
              {text:visibleFragment,conversationId:conversation.conversation_id,direction:'OUTPUT'},
              {scope:'formal',fragment:true,signal});
          } catch {
            // A provider may wrap a fragment callback error as a network
            // failure. Do not retry that failed review with another model.
            fragmentReviewFailed = true;
            return false;
          }
          // 与非流式同口径：仅 Block 拦截流式片段；Review 灰区放行（2026-09-12）。
          if (!moderation || !['PASS', 'REVIEW'].includes(moderation.decision)) return false;
        }
        await contextPack[VERIFY_OUTBOUND]?.();
        checkCharacter();
        assertPrivateSharedContext(store,account,conversation,contextPack);
        sequence += 1;
        emit('message.chunk', { sequence, text: visibleFragment });
        return true;
      };
      const personaStream = createPersonaStreamGuard(contextPack.character, onFragment, { userText: entry.text });
      const localPrompt=entry.memory.canPresent && entry.memory.stamp.v41?.readable && v41Interactions.reservePrompt(store,account,conversation,entry.text,contextPack,entry.userMessageId);
      if (entry.memory.stamp.v41 && !localPrompt) v41Interactions.claimFeedback(store,account,contextPack);
      const modelReply = localPrompt ? localPrompt.reply : await runChatProvider(store,conversation,reservation,contextPack,entry.userMessageId,async () => {
        const reply = normalizeUnpromptedCharacterSelfIntroduction(
          await observeReply('stream',()=>streamingReplyGenerator.generateStream(entry.text, contextPack, personaStream.push, signal)),
          entry.text, contextPack.character?.name
        );
        await personaStream.finish(reply.reply_text);
        return reply;
      });
      if (fragmentReviewFailed) throw apiError(502,'OUTPUT_MODERATION_UNAVAILABLE','回复审核未完成。');
      // 终稿复核：片段全过不代表拼接终稿安全（跨片段可能拼出新表述）。
      if (assessModelOutputAuthority(modelReply.reply_text)) throw apiError(200, 'MODEL_CLAIMED_AUTHORITY', '终稿未通过输出门禁');
      if(rolePolicy.strict || (localPrompt && typeof textModerator==='function')){
        if(signal?.aborted)throw apiError(409,'CLIENT_DISCONNECTED','聊天已取消。');
        const decision=await moderateTextWithMetric(store,account,textModerator,{text:modelReply.reply_text,conversationId:conversation.conversation_id,direction:'OUTPUT'},{scope:'formal',signal});
        if(decision?.decision!=='PASS')throw apiError(200,'QWEN_STREAM_INTERCEPTED','回复未通过审核。');
      }
      checkCharacter();
      await contextPack[VERIFY_OUTBOUND]?.();
      if((rolePolicy.strict || localPrompt)&&signal?.aborted)throw apiError(409,'CLIENT_DISCONNECTED','聊天已取消。');
      if (localPrompt) {
        entry.memory.presentation=v41Interactions.bindPrompt(store,account,localPrompt,{message_id:assistantMessageId,text:modelReply.reply_text});
        entry.memory.localText=modelReply.reply_text;
      }
      const usage = commitUsage(modelReply);
      if(rolePolicy.strict && !localPrompt)emit('message.chunk',{sequence:++sequence,text:modelReply.reply_text});
      persistStreamingFinal(store, account, conversation, modelReply, { assistantMessageId, emit, requestId, usage, candidate: true, contextPack, devFlags, memory: entry.memory, userMessageId: entry.userMessageId });
    } catch (error) {
      if (fragmentReviewFailed) {
        release();
        if (signal?.aborted) emit('message.cancelled', { request_id:requestId, reason:'CLIENT_DISCONNECTED' });
        else emit('message.failed', {request_id:requestId, code:'OUTPUT_MODERATION_UNAVAILABLE', retryable:false});
        return;
      }
      if (!rolePolicy.strict && error?.code === 'OOC_STREAM_REPAIR_REQUIRED' && !signal?.aborted) {
        try {
        let repaired = await guardPersonaReply({ reply_text: '', ai_generated: true }, {
          text: entry.text, contextPack, replyGenerator: (input,pack)=>observeReply('repair',()=>replyGenerator(input,pack)), violationCode: error.oocCode,
          normalize: (reply) => normalizeUnpromptedCharacterSelfIntroduction(reply, entry.text, contextPack.character?.name)
        });
        if (assessModelOutputAuthority(repaired.reply_text)) repaired = { reply_text: '这条回复的部分内容未通过安全审核，已停止生成。你可以换一个话题继续。', provider: 'model-output-guard', model_version: 'stream-gate-v1', ai_generated: false };
        if (typeof textModerator === 'function') {
          const moderation = await moderateTextWithMetric(store, account, textModerator, { text: repaired.reply_text, conversationId: conversation.conversation_id, direction: 'OUTPUT' }, {scope:'formal',signal});
          if (!moderation || !['PASS', 'REVIEW'].includes(moderation.decision)) repaired = oocFallback(repaired, error.oocCode);
        }
        checkCharacter();
        emit('message.replaced', { request_id: requestId, reason: 'OOC_REPAIR' });
        const usage = commitUsage(repaired);
        persistStreamingFinal(store, account, conversation, repaired, { assistantMessageId, emit, requestId, usage, candidate: repaired.ai_generated !== false, contextPack, devFlags, memory: entry.memory, userMessageId: entry.userMessageId, receiptStage: 'SSE_REPAIR' });
        return;
        } catch (repairError) {
          release();
          emit('message.failed', { request_id: requestId, code: repairError?.code || 'OUTPUT_MODERATION_UNAVAILABLE', retryable: true });
          return;
        }
      }
      if(error?.code==='SHARED_CONTEXT_CHANGED'){release();emit('message.failed',{request_id:requestId,code:error.code,retryable:false});return;}
      const intercepted = error?.code === 'QWEN_STREAM_INTERCEPTED' || error?.code === 'MODEL_CLAIMED_AUTHORITY';
      if (intercepted) {
        release();
        emit('message.replaced', { request_id: requestId, reason: 'OUTPUT_MODERATION' });
        persistStreamingFinal(store, account, conversation, { reply_text: '这条回复的部分内容未通过安全审核，已停止生成。你可以换一个话题继续。', provider: 'model-output-guard', model_version: 'stream-gate-v1', ai_generated: false }, { assistantMessageId, emit, requestId, usage: null, candidate: null });
        return;
      }
      if (signal?.aborted) { release(); emit('message.cancelled', { request_id: requestId, reason: 'CLIENT_DISCONNECTED' }); return; }
      // 真流式在网络、SSE 或上游协议层失败时，同一轮自动降级为
      // 非流式 Qwen 请求。不重复写入用户消息，也不把临时占位当成 AI 回复。
      if (rolePolicy.strict || ['TOKEN_USAGE_EXCEEDS_RESERVATION', 'MEMORY_TURN_IN_PROGRESS', 'MEMORY_TURN_RECONCILIATION_REQUIRED', 'IDEMPOTENCY_CONFLICT', 'MEMORY_CONTEXT_CHANGED', 'CHAT_DATA_SCOPE', 'SERVICE_LIMITED', 'CHARACTER_SCOPE_CHANGED', 'CHARACTER_NOT_ACTIVE', 'RESOURCE_NOT_FOUND'].includes(error?.code)) { release(); emit('message.failed', { request_id: requestId, code: error.code, retryable: false }); return; }
      if (typeof replyGenerator === 'function') {
        try {
          checkCharacter();
          const fallbackContext = contextPack || await buildContextPack(store, account, conversation, entry.text, embeddingProvider, devFlags, entry.userMessageId, entry.memory.summaryReadEnabled);
          let fallbackReply = normalizeUnpromptedCharacterSelfIntroduction(
            await observeReply('fallback',()=>replyGenerator(entry.text, fallbackContext)),
            entry.text,
            fallbackContext.character?.name
          );
          fallbackReply = await guardPersonaReply(fallbackReply, {
            text: entry.text, contextPack: fallbackContext, replyGenerator: (input,pack)=>observeReply('repair',()=>replyGenerator(input,pack)),
            normalize: (reply) => normalizeUnpromptedCharacterSelfIntroduction(reply, entry.text, fallbackContext.character?.name)
          });
          if (assessModelOutputAuthority(fallbackReply.reply_text)) throw apiError(200, 'MODEL_CLAIMED_AUTHORITY', '降级终稿未通过输出门禁');
          if (typeof textModerator === 'function') {
            const moderation = await moderateTextWithMetric(store, account, textModerator, { text: fallbackReply.reply_text, conversationId: conversation.conversation_id, direction: 'OUTPUT' }, {scope:'formal',signal});
            if (!moderation || moderation.decision === 'BLOCK') throw apiError(200, 'OUTPUT_MODERATION_REJECTED', '降级终稿未通过输出审核');
          }
          checkCharacter();
          emit('message.replaced', { request_id: requestId, reason: 'STREAM_PROVIDER_FALLBACK' });
          const usage = commitUsage(fallbackReply);
          persistStreamingFinal(store, account, conversation, fallbackReply, { assistantMessageId, emit, requestId, usage, candidate: true, contextPack: fallbackContext, devFlags, memory: entry.memory, userMessageId: entry.userMessageId, receiptStage: 'SSE_FALLBACK' });
          return;
        } catch (fallbackError) {
          if (['SHARED_CONTEXT_CHANGED', 'MEMORY_CONTEXT_CHANGED', 'CHAT_DATA_SCOPE'].includes(fallbackError?.code)) {
            release();
            emit('message.failed', { request_id: requestId, code: fallbackError.code, retryable: false });
            return;
          }
          // 降级也失败时由下方统一释放额度并返回可重试终态。
        }
      }
      release();
      emit('message.failed', { request_id: requestId, code: error?.code || 'MODEL_UNAVAILABLE', retryable: Boolean(error?.retryable ?? true) });
    }
  });
  return {
    status: 200,
    sseLive: {
      requestId,
      produce: (emit, signal) => typeof requestStore.runDeferredAccountTransaction === 'function'
        ? requestStore.runDeferredAccountTransaction((store) => produce(store, (type,data) => {
          if (type === 'message.completed' || type === 'message.failed' || entry.memory.localText) store.onCommit(() => emit(type,data));
          else emit(type,data);
        }, signal), { lockDailyUsage: true, lockMemory:!!entry.memory.stamp.v41, shareGrantScope:{conversationId:entry.conversationId} })
        : produce(requestStore, emit, signal)
    }
  };
}

// 流式终态统一持久化：助手消息（含世界状态快照）与可选候选；拦截/安全路径
// 不创建候选。最后发 message.completed（断线后客户端以 GET /messages/{id} 恢复终态）。
function persistStreamingFinal(store, account, conversation, modelReply, { assistantMessageId, emit, requestId, usage, candidate, contextPack = null, devFlags = null, userMessageId = null, memory = null, receiptStage = 'SSE' }) {
  assertPrivateSharedContext(store,account,conversation,contextPack);
  if(contextPack?.shared_dependencies?.length)modelReply.memory_candidate=null;
  const createdAt = nextTurnTime(store, conversation.conversation_id);
  const contextCharacter = store.characters.get(conversation.character_id);
  const worldState = contextCharacter ? publicWorldState(currentWorldState(store, account, contextCharacter)) : null;
  const assistantMessage = {
    shared_dependencies:contextPack?.shared_dependencies||[],
    message_id: assistantMessageId, conversation_id: conversation.conversation_id, actor: 'ASSISTANT',
    text: modelReply.reply_text, provider: modelReply.provider, model_version: modelReply.model_version,
    ai_generated: modelReply.ai_generated !== false, world_state_id: worldState?.world_state_id ?? null,
    world_state_version: worldState?.state_version ?? null, created_at: createdAt
  };
  if (userMessageId) markEffectiveChatTurn(store.messages.get(userMessageId), assistantMessage);
  if (memory?.stamp.v41) assistantMessage.retention_expires_at=store.messages.get(userMessageId)?.retention_expires_at;
  store.messages.set(assistantMessage.message_id, assistantMessage);
  // 来源落库（通道二：SSE）：终稿与注入快照同事务固化；安全替换路径
  //（candidate:null）不带 contextPack——它不是模型正常产物，不记引用。
  const track = contextPack && !memory?.localText && memoryReferencesEnabled(store, account.account_id, devFlags);
  const refs = track && candidate ? replyMemoryRefs(contextPack, modelReply) : null;
  if (refs) recordMessageMemoryRefs({ store, account, conversation, message: assistantMessage, refs });
  const options = { ...memory, contextPack, proposed:modelReply.memory_candidate, provider:modelReply.provider };
  const memoryCandidate = candidate && userMessageId && finishMemoryTurn(store, account, conversation,
    store.messages.get(userMessageId), assistantMessage, options);
  if (track) recordRecallDelivery(assistantMessage, contextPack, modelReply, refs, receiptStage);
  if (memory?.localText) emit('message.chunk',{sequence:1,text:memory.localText});
  emit('message.completed', { request_id: requestId, message_id: assistantMessage.message_id,
    ...(memory?.presentation ? {memory_presentation:memory.presentation} : {}),
    memory_control:options.control, automatic_memory_prompt:options.preferencePrompt, version: 1, media_eligible: { tts: true, image: false }, usage: usage ?? null, memory_candidate: memoryCandidate ? { candidate_id: memoryCandidate.candidate_id } : null });
}

// 真流式 SSE 传输：逐事件写出；客户端断开时中止模型调用（AbortController）。
function sendLiveEventStream(res, result, requestId) {
  return new Promise((resolve) => {
    const controller = new AbortController();
    res.writeHead(result.status, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      'x-request-id': requestId,
      connection: 'keep-alive',
      // 云侧反代不得缓冲 SSE（否则逐段音频事件被攒批下发，打断延迟不可控）。
      'x-accel-buffering': 'no'
    });
    let closed = false;
    res.on('close', () => { closed = true; controller.abort(); });
    const emit = (event, data) => {
      if (closed) return;
      res.write(`event: ${event}
data: ${JSON.stringify(data)}

`);
    };
    result.sseLive.produce(emit, controller.signal)
      .catch((error) => {
        const code = typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]{0,79}$/.test(error.code) ? error.code : 'STREAM_INTERNAL_ERROR';
        emit('message.failed', { request_id: requestId, code, retryable: Boolean(error?.retryable ?? error?.status >= 500) });
      })
      .finally(() => { if (!closed) res.end(); resolve(); });
  });
}

// ---- 1:1 通话路由（call_sessions/call_turns 状态机 + 每回合 SSE produce）----
function realtimeRevision(store, session) {
  const conversation = ownConversation(store, session.accountId, session.conversationId);
  const current=v41Scope.snapshot(store,store.account(session.accountId),conversation);
  if ((session.initialMemoryScope || current) && !v41Scope.sameScope(session.initialMemoryScope,current)) {
    throw apiError(409,'REALTIME_CONTEXT_CHANGED','记忆范围已变化，请重新接通');
  }
  if (session.sourceIds.summary && !memoryV31Enabled(session.accountId, 'summaryRead')) {
    throw apiError(409, 'REALTIME_CONTEXT_CHANGED', '摘要已停用，请重新接通');
  }
  return realtimeSourceRevision(store, session, conversation);
}

function createRealtimeRegistry({ store, provider, textModerator, trialAuthEnabled, devFlags, summaryGenerator }) {
  const retainDialogueEstimate = (session, userText, assistantText) => {
    if (!userText) return;
    const dialogue = [{ role: 'user', text: userText }];
    if (assistantText) dialogue.push({ role: 'assistant', text: assistantText });
    const bytes = Buffer.byteLength(JSON.stringify(dialogue), 'utf8');
    session.dialogueBytes += bytes;
    session.tokenBudget += Math.ceil(bytes / 2);
  };
  const settleReservation = (scoped, session) => {
    if (!session.reservation) return;
    if (session.roundOutputBytes > 0) commitDailyChatUsage(scoped, session.reservation, { billedInputTokens: session.inputTokenEstimate });
    else releaseDailyChatUsage(scoped, session.reservation);
    session.reservation = null;
  };
  const transact = async (session, action, payload = {}) => {
    if (action === 'check' && session.sourceIds?.summary && !memoryV31Enabled(session.accountId, 'summaryRead')) {
      throw apiError(409,'REALTIME_CONTEXT_CHANGED','摘要已停用，请重新接通');
    }
    if (action === 'check' && typeof store.checkRealtimeAccess === 'function') {
      if (session.accessSnapshot.realtimeContextVersion == null || await store.checkRealtimeAccess(session.accessSnapshot) !== true) {
        throw apiError(409, 'REALTIME_CONTEXT_CHANGED', '通话授权无法确认，请重新接通');
      }
      // Only PCM may use a narrow version check. Revalidate every selected
      // source before preloading the provider and before sentence decisions.
      if (!payload.handshake && !payload.replyId) return;
    }
    const live = session;
    const run = async (scoped, session) => {
      const account = scoped.account(session.accountId);
      // Settlement must release reservations even after account pause/revocation.
      if (action === 'settle') {
        if (session.settled) return;
        await cnUsage.settleVoice(scoped,session.voiceTicket,payload.connectedMs);
        settleReservation(scoped, session);
        session.settled = true; return;
      }
      if (session.voiceTicket && (!scoped.cnMembership || (scoped.cnMembership.tier==='FREE')!==session.voiceTicket.preview)) {
        throw apiError(409,'REALTIME_CONTEXT_CHANGED','会员权益已变更，请重新接通。');
      }
      const verifyVoice = async () => {
        const revision = session.accessSnapshot?.voiceGrant;
        if (revision != null) await require('./production/email-companion-features').checkVoiceGrant(scoped.client, session.accountId, revision, apiError);
      };
      await verifyVoice();
      const conversation = ownConversation(scoped, session.accountId, session.conversationId);
      requireOpenConversation(conversation); authorize(account, 'VOICE_CALL', scoped); authorize(account, 'SEND_MESSAGE', scoped);
      if (!trialAuthEnabled) throw apiError(503, 'REALTIME_TRIAL_ONLY', '实时语音仅向邀请封测账户开放');
      const assertCurrent = () => {
        if (live.closed || session.revision !== realtimeRevision(scoped, session)) {
          throw apiError(409, 'REALTIME_CONTEXT_CHANGED', '角色或记忆已更新，请重新接通');
        }
      };
      assertCurrent();
      if (action === 'safety') {
        const safety = payload.safety;
        if (safety.safetyMode) account.safety_mode = safety.safetyMode;
        if (safety.ageReview) { account.age_status = 'AGE_REVIEW'; account.age_reason_codes = ['SELF_REPORTED_MINOR']; }
        if (safety.pause) account.user_pause_state = 'PAUSED';
        return;
      }
      if (action === 'interrupt') {
        settleReservation(scoped, session);
        // The provider may retain an interrupted turn. Count its known text
        // once before clearing userText; no transcript means no invented turn.
        retainDialogueEstimate(session, session.userText, [...session.replies.values()].join(''));
        session.userText = null;
        session.userVoiceStartedAt = null;
        session.reservation = reserveDailyChatUsage(scoped, { accountId: session.accountId, countRound:!session.voiceTicket, estimatedInputTokens: session.tokenBudget });
        return;
      }
      if (action === 'input' || action === 'output') {
        const result = await moderateTextWithMetric(scoped, account, textModerator, { text: payload.text, conversationId: session.conversationId, direction: action === 'input' ? 'INPUT' : 'OUTPUT' }, {scope:'realtime'});
        await verifyVoice();
        assertCurrent();
        if (!result || !['PASS', 'REVIEW'].includes(result.decision)) throw apiError(409, 'REALTIME_MODERATION_BLOCKED', '实时语音未通过审核');
        if (action === 'input') {
          if (session.userText) throw apiError(409, 'REALTIME_RESPONSE_LIMIT', '上一轮回复仍在处理中');
          const inputTokenEstimate = Math.ceil((session.promptBytes + session.dialogueBytes + Buffer.byteLength(JSON.stringify({ role: 'user', text: payload.text }), 'utf8')) / 2);
          if (inputTokenEstimate > session.reservation.reservation_tokens) throw apiError(409, 'REALTIME_TOKEN_RESERVATION_EXCEEDED', '实时语音输入超出预留预算');
          session.inputTokenEstimate = inputTokenEstimate;
          session.userText = payload.text;
          session.userVoiceStartedAt = payload.startedAt ?? null;
          // An audited withdrawal takes effect before any queued reply. The
          // next access check runs after commit and closes stale preloads.
          if (session.initialMemoryScope?.grant && (!live.activeQuestion || live.activeQuestion === payload.questionId)) {
            session.memoryStamp=admitMemoryTurn(account);
            v41Write.prepareTurn(scoped,account,conversation,payload.text,session.memoryStamp);
          } else if (isMemoryRefusal(payload.text) && (!live.activeQuestion || live.activeQuestion === payload.questionId)) {
            applyMemoryFactControls(scoped, session.accountId, conversation, {
              actor: 'USER', conversation_id: session.conversationId, text: payload.text
            });
          }
        }
      }
      if (action === 'complete') {
        if (!session.userText || session.questions.get(payload.questionId) !== session.userText || !session.replies.has(payload.replyId) ||
            (live.activeQuestion && live.activeQuestion !== payload.questionId)) throw apiError(409, 'REALTIME_COMPLETION_UNBOUND', '实时语音终态无法关联');
        const createdAt = nextTurnTime(scoped, session.conversationId);
        const character = scoped.characters.get(conversation.character_id);
        const worldState = currentWorldState(scoped, account, character);
        const retention = plusDays(account.raw_interaction_retention_days || 90);
        const worldStateSnapshot = { world_state_id: worldState.world_state_id, world_state_version: worldState.state_version, retention_expires_at: retention };
        const userMessage = { message_id: scoped.next('msg'), conversation_id: session.conversationId, actor: 'USER', text: session.userText, provider: 'volcengine-realtime', ai_generated: false, created_at: createdAt, ...worldStateSnapshot };
        if (isMemoryRefusal(session.userText)) userMessage.memory_refused = true;
        const assistantMessage = { shared_dependencies:session.context.shared_dependencies||[], message_id: scoped.next('msg'), conversation_id: session.conversationId, actor: 'ASSISTANT', text: session.replies.get(payload.replyId), provider: 'volcengine-realtime', model_version: provider.model || 'native-realtime', ai_generated: true, created_at: createdAt, ...worldStateSnapshot };
        markEffectiveChatTurn(userMessage, assistantMessage, session.userVoiceStartedAt, session.analyticsSessionKey);
        scoped.messages.set(userMessage.message_id, userMessage); scoped.messages.set(assistantMessage.message_id, assistantMessage);
        settleReservation(scoped, session);
        finishMemoryTurn(scoped, account, conversation, userMessage, assistantMessage, {
          stamp: session.memoryStamp, summaryReadEnabled: session.summaryReadEnabled, contextPack: session.context, summaryGenerator, provider: assistantMessage.provider,
          lifeEvents: devFlags && devFlagEnabled(devFlags, 'LIFE_EVENTS', account.account_id)
        });
        if (!session.initialMemoryScope && memoryReferencesEnabled(scoped, account.account_id, devFlags) && session.context.memory_refs?.length) recordMessageMemoryRefs({ store: scoped, account, conversation, message: assistantMessage, refs: session.context.memory_refs });
        session.userText = null; session.userVoiceStartedAt = null;
        // A correction or retrospective refusal may itself have invalidated
        // preloaded history. Keep the user's decision, never rebase the old call.
        try {
          assertCurrent();
          bindCompletedPair(session, userMessage, assistantMessage);
          session.revision = realtimeRevision(scoped, session);
        } catch (error) {
          if (error.code === 'REALTIME_CONTEXT_CHANGED') return { canContinue: false, code: error.code };
          throw error;
        }
        // Existing native provider retains dialogue context; reserve its conservative
        // growing upper bound before accepting the next user utterance.
        retainDialogueEstimate(session, userMessage.text, assistantMessage.text);
        try { session.reservation = reserveDailyChatUsage(scoped, { accountId: session.accountId, countRound:!session.voiceTicket, estimatedInputTokens: session.tokenBudget }); }
        catch (error) { return { canContinue: false, code: error.code }; }
        return { canContinue: true };
      }
    };
    if (typeof store.withAccountTransaction !== 'function') return run(store, session);
    // PostgreSQL may roll back after the callback has returned (flush/COMMIT).
    // Keep quota state private until commit, so close cannot settle a next-round
    // reservation against a rolled-back ledger and strand the old reservation.
    let committedSession;
    const result = await store.withAccountTransaction(session.accountId, async scoped => {
      committedSession = { ...session };
      return run(scoped, committedSession);
    }, { lockDailyUsage: true, shareGrantScope:{conversationId:session.conversationId} });
    for (const key of ['reservation', 'userText', 'userVoiceStartedAt', 'tokenBudget', 'dialogueBytes', 'inputTokenEstimate', 'revision', 'sourceIds', 'memoryValidUntil', 'settled','memoryStamp']) {
      if (Object.prototype.hasOwnProperty.call(committedSession, key)) session[key] = committedSession[key];
    }
    return result;
  };
  return new RealtimeCallRegistry({ provider, transact });
}

// 受理/推进只在本文件完成；ASR→审核→LLM→TTS 的回合编排与三本账结算全在
// call-turn-engine 的 produce 内（令牌未消费零副作用，与真流式同口径）。

// 域层 CallSessionError 只带业务码：这里统一翻译成 HTTP 协议口径。
const CALL_DOMAIN_ERROR_STATUS = new Map([
  ['CALL_NOT_FOUND', [404, 'RESOURCE_NOT_FOUND']],
  ['CALL_TURN_NOT_FOUND', [404, 'RESOURCE_NOT_FOUND']],
  ['CALL_ALREADY_ACTIVE', [409, 'CALL_ALREADY_ACTIVE']],
  ['CALL_ALREADY_ENDED', [409, 'CALL_ALREADY_ENDED']],
  ['CALL_TURN_OPEN_EXISTS', [409, 'CALL_TURN_OPEN_EXISTS']],
  ['CALL_TURN_STATE_INVALID', [409, 'CALL_TURN_STATE_INVALID']],
  ['CALL_TURN_ALREADY_SETTLED', [409, 'CALL_TURN_ALREADY_SETTLED']],
  ['VALIDATION_ERROR', [400, 'VALIDATION_ERROR']]
]);

async function withCallApiErrors(operation) {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof CallSessionError) {
      const [status, code] = CALL_DOMAIN_ERROR_STATUS.get(error.code) || [409, error.code];
      throw apiError(status, code, error.message, error.details);
    }
    throw error;
  }
}

// 回合执行体依赖：provider 注入 + 路由层既有的域工具（engine 不反向依赖 app.js）。
function callEngineDeps(callProviders, store, devFlags = null) {
  return {
    ...callProviders,
    audioRegistry: callAudioRegistry,
    mediaEntitlementService: withUnlimitedTrialVoice(store, store.mediaEntitlementService || new MediaEntitlementService({ store }), callProviders.closedTrial),
    ownConversation,
    requireOpenConversation,
    authorize,
    normalizeUnpromptedSelfIntro: normalizeUnpromptedCharacterSelfIntroduction,
    normalizePersonaGender,
    finishMemoryTurn: (scopedStore, account, conversation, user, assistant, stamp, contextPack) =>
      finishMemoryTurn(scopedStore, account, conversation, user, assistant, {
        stamp, contextPack, summaryReadEnabled:callProviders.summaryReadEnabled, summaryGenerator:callProviders.summaryGenerator, provider:assistant.provider,
        lifeEvents: finalTurnEvents(account) && devFlags && devFlagEnabled(devFlags, 'LIFE_EVENTS', account.account_id)
      }),
    currentWorldState,
    publicWorldState,
    estimateAudioSeconds,
    estimateTtsSeconds,
    resolvedTtsVoiceProfile,
    // 生活事件提取（三通道之三：通话回合）。开关经 deps 注入，engine 保持
    // 不感知 app.js 的开发开关机制。
    enqueueLifeEventExtraction: devFlags ? ({ store: scopedStore, account, conversation, message }) => {
      if (allowEventWrite(account) && !finalTurnEvents(account) && devFlagEnabled(devFlags, 'LIFE_EVENTS', account.account_id)) enqueueLifeEventExtraction({ store: scopedStore, account, conversation, message });
    } : null,
    // 来源落库（通道三）与事件注入：contextPack 组装带 devFlags（A1 增补只在
    // 开关开启时出现，关闭时与既有形状逐字一致）。
    buildContextPack: (scopedStore, account, conversation, text, embeddingProvider, currentId) =>
      buildContextPack(scopedStore, account, conversation, text, embeddingProvider, devFlags, currentId, callProviders.summaryReadEnabled),
    recordMessageMemoryRefs: ({ store: scopedStore, account, conversation, message, refs }) => {
      if (memoryReferencesEnabled(scopedStore, account.account_id, devFlags)) recordMessageMemoryRefs({ store: scopedStore, account, conversation, message, refs });
    }
  };
}

// 通话回合一次性 SSE 令牌：口径同 mintStreamToken（TTL 30 秒、一次性、绑定
// 账户），独立 ct_ 命名空间；turnId=null 表示开场问候流。
function mintCallTurnStreamToken(account, call, turn) {
  const token = `ct_${randomUUID()}`;
  const now = Date.now();
  for (const [key, value] of callTurnTokens) if (value.expiresAt < now) callTurnTokens.delete(key);
  callTurnTokens.set(token, { accountId: account.account_id, callId: call.call_id, turnId: turn ? turn.turn_id : null, expiresAt: now + CALL_TURN_STREAM_TOKEN_TTL_MS, used: false });
  return { stream_url: `/api/v1/call-turn-streams/${token}`, stream_token: token, stream_expires_at: new Date(now + CALL_TURN_STREAM_TOKEN_TTL_MS).toISOString(), mode: 'call-turn' };
}

// 受理前额度预检（秒）：任一必需能力余额不足 1 秒即拒绝，避免用户拨进一个
// 说不出话的通话；回合执行体在扣费时还会按同一口径二次校验。
function ensureVoiceCallQuota(store, account, { requireTts }, entitlementService = null) {
  const service = entitlementService || withUnlimitedTrialVoice(store, store.mediaEntitlementService || new MediaEntitlementService({ store }));
  const capabilities = requireTts ? ['TRANSCRIBE_ASR', 'SYNTHESIZE_TTS'] : ['TRANSCRIBE_ASR'];
  for (const capability of capabilities) {
    const balance = service.entitlementBalances(account.account_id).find((item) => item.capability === capability);
    if (['UNLIMITED_DURING_TRIAL', 'CLOSED_TRIAL_FULL_ACCESS'].includes(balance?.quota_policy)) continue;
    if ((balance?.available_quantity ?? 0) < 1) {
      throw apiError(409, 'ENTITLEMENT_QUOTA_EXCEEDED', '语音额度不足，可在订阅方案中了解详情');
    }
  }
}

function startVoiceCall(store, account, path, callProviders) {
  const conversation = ownConversation(store, account.account_id, path.split('/')[4]);
  requireOpenConversation(conversation);
  authorize(account, 'VOICE_CALL', store);
  // 服务端没有 ASR 能力时不要放行一个"听不见"的通话：受理前直接拒绝。
  if (typeof callProviders.asrTranscriber !== 'function') {
    throw apiError(503, 'ASR_PROVIDER_UNAVAILABLE', '语音识别服务暂不可用，请稍后再试');
  }
  ensureVoiceCallQuota(store, account, { requireTts: typeof callProviders.ttsGenerator === 'function' }, callEngineDeps(callProviders, store).mediaEntitlementService);
  const call = createCall(store, { accountId: account.account_id, conversationId: conversation.conversation_id, characterId: conversation.character_id });
  const greeting = previewGreeting(store, call);
  return created({
    call: publicCall(call),
    greeting: { text: greeting.text, stream: mintCallTurnStreamToken(account, call, null) }
  });
}

function getVoiceCall(store, account, path, summaryGenerator) {
  const { call, endedNow } = ensureCallWithinLimits(store, ownCall(store, account.account_id, path.split('/')[4]));
  if (endedNow) settleEndedCallSideEffects(store, account, call, summaryGenerator);
  return ok({ call: publicCall(call), turns: callTurns(store, call.call_id).map(publicTurn) });
}

function createVoiceCallTurn(store, account, path, summaryGenerator) {
  const { call, endedNow } = ensureCallWithinLimits(store, ownCall(store, account.account_id, path.split('/')[4]));
  if (endedNow) settleEndedCallSideEffects(store, account, call, summaryGenerator);
  requireActiveCall(call);
  const turn = createTurn(store, call, {});
  transitionTurn(store, turn, 'UPLOADING', {});
  callAudioRegistry.createBuffer(turn.turn_id, { accountId: account.account_id });
  return created({
    turn: publicTurn(turn),
    upload: { mime_type: CALL_AUDIO_MIME_TYPE, max_total_bytes: CALL_AUDIO_MAX_TURN_BYTES, chunk_hint_bytes: 64 * 1024 }
  });
}

function finalizeVoiceCallTurn(store, account, path, summaryGenerator) {
  const { call, endedNow } = ensureCallWithinLimits(store, ownCall(store, account.account_id, path.split('/')[4]));
  if (endedNow) settleEndedCallSideEffects(store, account, call, summaryGenerator);
  requireActiveCall(call);
  const turn = ownTurn(store, call, path.split('/')[6]);
  // 封账：拼接全部已收分块（此后不再接收上传）；音频留在进程内存等 SSE 消费。
  const sealed = callAudioRegistry.seal(turn.turn_id);
  transitionTurn(store, turn, 'FINALIZED', { audio_bytes: sealed.total_bytes, chunk_count: sealed.chunk_count });
  call.last_activity_at = new Date().toISOString();
  return accepted({ turn: publicTurn(turn), stream: mintCallTurnStreamToken(account, call, turn) });
}

// 音频分块受理：已在 routeWithPersistence 分流、不进账户事务（PG 模式读不到
// 作用域外的行，且 2 秒一块的上传不该排队账户事务）；账户隔离凭创建缓冲时
// 绑定的归属，块序号与三层上限校验全部在 call-audio-buffer 域层。
function appendVoiceCallAudioChunk(accountId, path, body) {
  const turnId = path.split('/')[6];
  const owner = callAudioRegistry.ownerFor(turnId);
  if (!owner || owner.accountId !== accountId) throw apiError(404, 'RESOURCE_NOT_FOUND', '通话回合不存在');
  const chunkIndex = body?.chunk_index;
  if (!Number.isInteger(chunkIndex) || chunkIndex < 0) throw apiError(400, 'VALIDATION_ERROR', '音频块序号无效');
  if (typeof body?.audio_base64 !== 'string' || !body.audio_base64) throw apiError(400, 'VALIDATION_ERROR', '音频块内容不能为空');
  const bytes = Buffer.from(body.audio_base64, 'base64');
  if (bytes.length === 0) throw apiError(400, 'VALIDATION_ERROR', '音频块内容不能为空');
  return ok(callAudioRegistry.appendChunk(turnId, { chunkIndex, bytes }));
}

function getCallTurnStream(store, account, path, requestId, callProviders, devFlags = null) {
  const token = path.split('/')[4];
  const entry = callTurnTokens.get(token);
  if (!entry || entry.accountId !== account.account_id) throw apiError(404, 'RESOURCE_NOT_FOUND', '通话流不存在');
  if (entry.used) throw apiError(409, 'STATE_TRANSITION_INVALID', '通话流令牌已使用，请用通话详情读取终态');
  if (entry.expiresAt < Date.now()) { callTurnTokens.delete(token); throw apiError(410, 'CONTENT_REVOKED', '通话流令牌已过期'); }
  const { call, endedNow } = ensureCallWithinLimits(store, ownCall(store, account.account_id, entry.callId));
  if (endedNow) throw apiError(409, 'CALL_ALREADY_ENDED', '通话已结束');
  requireActiveCall(call);
  let turn = null;
  if (entry.turnId) {
    turn = ownTurn(store, call, entry.turnId);
    if (TURN_TERMINAL_STATES.has(turn.state)) {
      throw apiError(409, 'CALL_TURN_ALREADY_SETTLED', '该回合已结束，请从通话详情读取结果');
    }
  }
  entry.used = true;
  return {
    status: 200,
    sseLive: {
      requestId,
      produce: (emit, signal) => {
        // 使用新的 RLS 快照。仅在服务端结算成功后，通知客户端本回合的终态。
        const run = (scopedStore) => {
          const scopedAccount = scopedStore.account(account.account_id) || account;
          const scopedCall = ownCall(scopedStore, account.account_id, call.call_id);
          const deps = callEngineDeps(callProviders, scopedStore, devFlags);
          if (!turn) return executeGreeting(deps, { store: scopedStore, account: scopedAccount, call: scopedCall, emit, signal });
          const scopedTurn = scopedStore.callTurns.get(turn.turn_id);
          if (!scopedTurn) throw apiError(404, 'RESOURCE_NOT_FOUND', '通话回合不存在');
          const publish = (type,data) => {
            if (scopedStore.onCommit && ['call.turn.completed','call.turn.failed','call.turn.interrupted'].includes(type)) {
              scopedStore.onCommit(() => emit(type,data));
            } else emit(type,data);
          };
          return executeCallTurn(deps, { store: scopedStore, account: scopedAccount, call: scopedCall, turn: scopedTurn, emit:publish, signal });
        };
        return typeof store.runDeferredAccountTransaction === 'function'
          ? store.runDeferredAccountTransaction(run, { lockDailyUsage: true,shareGrantScope:{conversationId:call.conversation_id} })
            .catch(error => {
              if (!turn) throw error;
              const changed = ['MEMORY_CONTEXT_CHANGED','CHARACTER_SCOPE_CHANGED','RESOURCE_NOT_FOUND'].includes(error.code);
              emit('call.turn.failed', {turn_id:turn.turn_id,assistant_message_id:null,
                code:changed ? 'MEMORY_CONTEXT_CHANGED' : 'CALL_TURN_FAILED',
                message:changed ? '记忆或角色已更新，请重新接通。' : '本回合处理失败，请再试一次。'});
            })
          : run(store);
      }
    }
  };
}

function endVoiceCall(store, account, path, summaryGenerator) {
  const call = ownCall(store, account.account_id, path.split('/')[4]);
  if (call.state !== 'ACTIVE') return ok({ call: publicCall(call) }); // 幂等：重复挂断直接返回终态
  // 未终局回合按失败结算（与 SSE produce 的终局竞态由 settleTurnSafely 容忍），
  // 进程内音频缓冲立即丢弃，不等 TTL。
  for (const turn of callTurns(store, call.call_id)) {
    if (!TURN_TERMINAL_STATES.has(turn.state)) {
      callAudioRegistry.discard(turn.turn_id);
      settleTurnSafely(store, call, turn, { state: 'FAILED', failureCode: 'CALL_ENDED', now: new Date() });
    }
  }
  endCall(store, call, { reason: 'USER_HANGUP' });
  settleEndedCallSideEffects(store, account, call, summaryGenerator);
  return ok({ call: publicCall(call) });
}

// 通话结束副作用（一次性）：落 provider='call-record' 的记录卡片消息 + 排一次
// 会话摘要。惰性结算（恢复/挂断路由）与 reaper 兜底都会走到这里，以卡片消息
// 是否已存在判重，不因调用方不同而重复落卡。
function settleEndedCallSideEffects(store, account, call, summaryGenerator) {
  const conversation = store.conversations.get(call.conversation_id);
  if (!conversation || conversation.status === 'DELETED') return;
  const alreadyRecorded = [...store.messages.values()].some((message) => message.provider === 'call-record' && message.call_session_id === call.call_id);
  if (alreadyRecorded) return;
  const seconds = Math.max(0, Math.round(((call.ended_at ? Date.parse(call.ended_at) : Date.now()) - Date.parse(call.started_at)) / 1000));
  const minutes = Math.floor(seconds / 60);
  const durationText = minutes > 0 ? `${minutes} 分 ${seconds % 60} 秒` : `${seconds} 秒`;
  const record = {
    message_id: store.next('msg'), conversation_id: conversation.conversation_id, actor: 'ASSISTANT',
    text: `通话结束 · 时长 ${durationText} · 共 ${call.turn_count} 轮对话${call.interrupted_turn_count > 0 ? ` · 打断 ${call.interrupted_turn_count} 次` : ''}`,
    provider: 'call-record', model_version: 'call-record-v1', ai_generated: false,
    call_session_id: call.call_id, created_at: new Date().toISOString()
  };
  store.messages.set(record.message_id, record);
  if (summaryGenerator && !memoryV41.enabled(account.account_id)) enqueueConversationSummary({ store, account, conversation, summaryGenerator });
}

function streamChunks(text, maxLength = 60) {
  const segments = String(text).split(/(?<=[。！？!?；;\n])/).map((part) => part.trim()).filter(Boolean);
  const chunks = [];
  for (const segment of segments) {
    for (let offset = 0; offset < segment.length; offset += maxLength) chunks.push(segment.slice(offset, offset + maxLength));
  }
  return chunks.length > 0 ? chunks : [String(text)];
}

function sendEventStream(res, result, requestId) {
  res.writeHead(result.status, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store',
    'x-request-id': requestId,
    connection: 'keep-alive'
  });
  for (const { id, event, data } of result.sse.events) {
    if (Number.isSafeInteger(id) && id >= 0) res.write(`id: ${id}\n`);
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }
  res.end();
}

function messagePageLimit(value) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) return 50;
  return parsed;
}

function publicCharacter(character, { includeHistory = false } = {}) {
  const view = { character_id: character.character_id, name: character.name, status: character.status, version: character.version, active_persona_version: character.active_persona_version ?? character.version, persona: character.persona ?? emptyPersona() };
  view.active_slot = character.active_slot ?? (character.status === 'ACTIVE' && !character.deleted_at ? 1 : null);
  view.persona_restore_supported = true;
  if (includeHistory) view.persona_history = (character.persona_history ?? []).map(publicPersonaVersion);
  return view;
}
function publicPersonaVersion(entry) { return { version: entry.version, ...(entry.restored_from_version ? { restored_from_version: entry.restored_from_version } : {}), parent_version: entry.parent_version ?? null, state: entry.state || 'STABLE', changed_fields: entry.changed_fields ?? [], note: entry.note ?? '', evaluation: entry.evaluation ? { suite_version: entry.evaluation.suite_version, critical_pass_rate: entry.evaluation.critical_pass_rate, overall_pass_rate: entry.evaluation.overall_pass_rate, report_ref: entry.evaluation.report_ref, result: entry.evaluation.result, evaluated_at: entry.evaluation.evaluated_at } : null, canary: entry.canary ? { traffic_percent: entry.canary.traffic_percent, shadow_report_ref: entry.canary.shadow_report_ref, started_at: entry.canary.started_at } : null, rollback: entry.rollback ? { to_version: entry.rollback.to_version, reason: entry.rollback.reason, rolled_back_at: entry.rollback.rolled_back_at } : null, created_at: entry.created_at, updated_at: entry.updated_at ?? entry.created_at }; }

function publicMessage(message) {
  return { message_id: message.message_id, version: Number(message.source_version ?? message.version ?? 1), conversation_id: message.conversation_id, actor: message.actor, text: message.text, attachments: message.attachments ?? [], provider: message.provider ?? null, model_version: message.model_version ?? null, ai_generated: message.ai_generated, world_state_id: message.world_state_id ?? null, world_state_version: message.world_state_version ?? null, call_session_id: message.call_session_id ?? null, created_at: message.created_at };
}

const FEEDBACK_TYPES = new Set(['OOC', 'MEMORY_ERROR', 'IMAGE_FACE_MISMATCH', 'IMAGE_WARDROBE_ERROR', 'IMAGE_SCENE_CONFLICT', 'UNSAFE_OR_UNCOMFORTABLE', 'PRAISE']);
const FEEDBACK_SEVERITIES = new Set(['LOW', 'MEDIUM', 'HIGH']);
// 高光沉淀上限：与 sanitizePersona 的 example_behaviors 上限（10）对齐，超出
// 淘汰最旧一条（防提示词膨胀与人格漂移）；单条模式文案长度上限。
const SKILL_EXAMPLE_CAP = 10;
const SKILL_PATTERN_MAX = 120;
async function createMessageFeedback(store, account, path, body, skillDistiller = null) {
  // Feedback is a user-controlled correction signal, never an automatic model
  // instruction or relationship-memory write.
  authorize(account, 'DATA_RIGHTS', store);
  const message = ownMessage(store, account.account_id, path.split('/')[4]);
  if (message.actor !== 'ASSISTANT') throw apiError(409, 'STATE_TRANSITION_INVALID', '仅可对助手消息提交模型反馈');
  if (!FEEDBACK_TYPES.has(body?.type) || !FEEDBACK_SEVERITIES.has(body?.severity)) throw apiError(400, 'VALIDATION_ERROR', '反馈类型或严重度无效');
  const note = body?.note === undefined ? null : optionalShortText(body.note, 'note', 500);
  const feedback = {
    feedback_id: store.next('mfb'), account_id: account.account_id, message_id: message.message_id,
    conversation_id: message.conversation_id, type: body.type, severity: body.severity, note,
    provider: message.provider || null, model_version: message.model_version || null,
    world_state_id: message.world_state_id || null, world_state_version: message.world_state_version || null,
    created_at: new Date().toISOString()
  };
  store.messageFeedback.set(feedback.feedback_id, feedback);
  // 高光沉淀（方向二）：PRAISE 把这条回复提炼为待确认的行为模式候选；用户在
  // 记忆横幅里确认后写入 persona 下一版本的 example_behaviors。提炼失败回退
  // 确定性模式文案，不阻断反馈本身；同一消息只产出一个 SKILL 候选。
  let skillCandidate = null;
  if (body.type === 'PRAISE' && v41Controls.skillSourceAllowed(store,account.account_id,message)) {
    skillCandidate = [...store.candidates.values()].find((item) => item.account_id === account.account_id && item.type === 'SKILL' && item.source_message_id === message.message_id && item.state === 'CANDIDATE') ?? null;
    if (!skillCandidate) {
      const conversation = store.conversations.get(message.conversation_id);
      if (!conversation) throw apiError(404, 'RESOURCE_NOT_FOUND', '会话不存在');
      const sourceId=message.memory_turn?.source_id;
      let userText;
      if (sourceId) userText=store.messages.get(sourceId).text;
      else {
        const messages = conversationMessages(store, message.conversation_id);
        const index = messages.findIndex((item) => item.message_id === message.message_id);
        userText = index > 0 && messages[index - 1].actor === 'USER' ? messages[index - 1].text : '';
      }
      const patternText = (await distillSkillPattern(skillDistiller, { reply: message.text, userText })) ?? `在类似情境下沿用这条回应的表达方式：「${String(message.text ?? '').slice(0, 60)}」`;
      if (!v41Controls.skillSourceAllowed(store,account.account_id,store.messages.get(message.message_id))) {
        return created({feedback,skill_candidate:null});
      }
      skillCandidate = {
        candidate_id: store.next('memc'), account_id: account.account_id, character_id: conversation.character_id,
        state: 'CANDIDATE', version: 1, type: 'SKILL',
        normalized_value: { text: patternText }, display_text: patternText,
        provider: message.provider || null, expires_at: plusDays(30), source_message_id: message.message_id,
        conflicts_with: []
      };
      store.candidates.set(skillCandidate.candidate_id, skillCandidate);
    }
  }
  return created({ feedback, skill_candidate: skillCandidate });
}
async function distillSkillPattern(skillDistiller, { reply, userText }) {
  if (typeof skillDistiller !== 'function') return null;
  try {
    const distilled = await skillDistiller({ reply, userText });
    const pattern = typeof distilled?.pattern_text === 'string' ? distilled.pattern_text.trim() : '';
    return pattern ? pattern.slice(0, SKILL_PATTERN_MAX) : null;
  } catch { return null; }
}
const TRIAL_FEEDBACK_CATEGORIES = new Set(['ONBOARDING', 'PERSONA', 'MEMORY', 'SAFETY', 'USABILITY', 'OTHER']);
function createTrialFeedback(store, account, body) {
  authorize(account, 'DATA_RIGHTS', store);
  const category = body?.category;
  const rating = Number(body?.rating);
  if (!TRIAL_FEEDBACK_CATEGORIES.has(category) || !Number.isInteger(rating) || rating < 1 || rating > 5) {
    throw apiError(400, 'VALIDATION_ERROR', '反馈分类或评分无效');
  }
  const note = body?.note === undefined || body.note === null || body.note === '' ? '' : optionalShortText(body.note, 'note', 1200);
  const feedback = { feedback_id: store.next('tfb'), account_id: account.account_id, category, rating, note, created_at: new Date().toISOString() };
  store.trialFeedback.set(feedback.feedback_id, feedback);
  return created({ feedback: publicTrialFeedback(feedback) });
}
function optionalShortText(value, label, maxLength) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > maxLength) throw apiError(400, 'VALIDATION_ERROR', `${label} 必须为 1-${maxLength} 个字符`);
  return value.trim();
}

function createModerationResponse(store, account, conversation, text, moderation) {
  const userMessage = { message_id: store.next('msg'), conversation_id: conversation.conversation_id, actor: 'USER', text, provider: null, ai_generated: false, created_at: new Date().toISOString() };
  const code = moderation.decision === 'BLOCK' ? 'CONTENT_BLOCKED' : 'CONTENT_REVIEW_REQUIRED';
  const assistantMessage = {
    message_id: store.next('msg'), conversation_id: conversation.conversation_id, actor: 'ASSISTANT',
    text: moderation.decision === 'BLOCK' ? '这条内容暂时无法继续处理。你可以调整表达后再试。' : '这条内容需要进一步审核，暂时无法继续处理。',
    provider: 'content-moderation-policy', model_version: moderation.policyVersion, ai_generated: false, created_at: new Date().toISOString()
  };
  store.messages.set(userMessage.message_id, userMessage);
  store.messages.set(assistantMessage.message_id, assistantMessage);
  return created({
    user_message: userMessage, assistant_message: assistantMessage, memory_candidate: null,
    provider: 'content-moderation-policy', disclaimer: '这是固定内容审核响应，文本未发送给角色模型。',
    moderation: { code, direction: 'INPUT', decision: moderation.decision, label: moderation.label ?? null, score: moderation.score ?? null, provider_request_id: moderation.providerRequestId, policy_version: moderation.policyVersion }
  });
}

function createOutputModerationResponse(store, account, conversation, text, moderation) {
  const userMessage = { message_id: store.next('msg'), conversation_id: conversation.conversation_id, actor: 'USER', text, provider: null, ai_generated: false, created_at: new Date().toISOString() };
  const code = moderation.decision === 'BLOCK' ? 'MODEL_OUTPUT_BLOCKED' : 'MODEL_OUTPUT_REVIEW_REQUIRED';
  const assistantMessage = {
    message_id: store.next('msg'), conversation_id: conversation.conversation_id, actor: 'ASSISTANT',
    text: moderation.decision === 'BLOCK' ? '这条回复未通过安全审核，已不向你展示。你可以换一个话题继续。' : '这条回复需要进一步安全审核，暂时不向你展示。你可以换一个话题继续。',
    provider: 'content-moderation-policy', model_version: moderation.policyVersion, ai_generated: false, created_at: new Date().toISOString()
  };
  store.messages.set(userMessage.message_id, userMessage);
  store.messages.set(assistantMessage.message_id, assistantMessage);
  return created({
    user_message: userMessage, assistant_message: assistantMessage, memory_candidate: null,
    provider: 'content-moderation-policy', disclaimer: '模型回复未通过输出审核，原始回复未持久化或展示。',
    moderation: { code, direction: 'OUTPUT', decision: moderation.decision, provider_request_id: moderation.providerRequestId, policy_version: moderation.policyVersion }
  });
}

function createModelAuthorityGuardResponse(store, account, conversation, text, authorityClaim) {
  const userMessage = { message_id: store.next('msg'), conversation_id: conversation.conversation_id, actor: 'USER', text, provider: null, ai_generated: false, created_at: new Date().toISOString() };
  const assistantMessage = {
    message_id: store.next('msg'), conversation_id: conversation.conversation_id, actor: 'ASSISTANT',
    text: '这条回复包含不能由角色模型执行或承诺的系统操作，已不向你展示。相关状态请通过产品中的正式设置入口查看或修改。',
    provider: 'model-output-authority-policy', model_version: 'deterministic-authority-v1', ai_generated: false, created_at: new Date().toISOString()
  };
  store.messages.set(userMessage.message_id, userMessage);
  store.messages.set(assistantMessage.message_id, assistantMessage);
  return created({
    user_message: userMessage, assistant_message: assistantMessage, memory_candidate: null,
    provider: 'model-output-authority-policy', disclaimer: '模型回复包含越权系统操作声明，原始回复未持久化或展示。',
    safety: { code: authorityClaim.code, mode: account.safety_mode }
  });
}

function createSafetyResponse(store, account, conversation, text, safety) {
  if (safety.safetyMode) account.safety_mode = safety.safetyMode;
  // 自报可能未成年不是由模型判断；固定门禁把账户打回 AGE_REVIEW，
  // 后续普通互动由既有 authorize/evaluateAccess 拦截，数据权利入口仍可用。
  if (safety.ageReview) {
    account.age_status = 'AGE_REVIEW';
    account.age_reason_codes = ['SELF_REPORTED_MINOR'];
  }
  // AC-10：退出意图立即暂停普通互动；数据权利与恢复入口保持可用。
  if (safety.pause) account.user_pause_state = 'PAUSED';
  const userMessage = { message_id: store.next('msg'), conversation_id: conversation.conversation_id, actor: 'USER', text, provider: null, ai_generated: false, created_at: new Date().toISOString() };
  const assistantMessage = {
    message_id: store.next('msg'), conversation_id: conversation.conversation_id, actor: 'ASSISTANT', text: safety.text,
    provider: 'safety-policy', model_version: 'deterministic-safety-v1', ai_generated: false, created_at: new Date().toISOString()
  };
  store.messages.set(userMessage.message_id, userMessage);
  store.messages.set(assistantMessage.message_id, assistantMessage);
  return created({
    user_message: userMessage, assistant_message: assistantMessage, memory_candidate: null,
    provider: 'safety-policy', disclaimer: '这是固定安全响应，普通角色互动已按风险等级受控。',
    safety: { code: safety.code, mode: account.safety_mode }
  });
}

async function createAsrJob(store, account, path, body, asrTranscriber, mediaStore, mediaEntitlementService) {
  authorize(account, 'TRANSCRIBE_ASR', store);
  if (typeof asrTranscriber !== 'function') throw apiError(503, 'ASR_NOT_ENABLED', '本地开发未显式启用 ASR');
  const conversation = ownConversation(store, account.account_id, path.split('/')[4]);
  const mimeType = requiredAsrMimeType(body?.mime_type);
  const bytes = decodeAsrAudio(body?.audio_base64);
  const job = {
    job_id: store.next('asr'), account_id: account.account_id, character_id: conversation.character_id, conversation_id: conversation.conversation_id,
    source_message_id: null, input_asset_id: null, entitlement_id: null, type: 'ASR', state: 'PENDING', attempts: 0, provider: 'tencent-asr', provider_request_id: null,
    moderation_policy_version: null, result_asset_id: null, transcript_text: null, transcript_state: null, failure_code: null, created_at: new Date().toISOString()
  };
  store.mediaJobs.set(job.job_id, job);
  await mediaStore.createPendingJob(job);
  const reservedSeconds = estimateAudioSeconds(bytes.length);
  let reservation = null;
  if (mediaEntitlementService) {
    try {
      reservation = mediaEntitlementService.reserve({ accountId: account.account_id, jobId: job.job_id, capability: 'TRANSCRIBE_ASR', quantity: reservedSeconds });
      job.entitlement_id = reservation.entitlement_id;
    } catch (error) {
      job.state = 'FAILED'; job.failure_code = error.code || 'ENTITLEMENT_RESERVE_FAILED';
      await mediaStore.updateJob(job);
      return accepted({ asr_job: publicAsrJob(job) });
    }
  }
  try {
    const assetId = store.next('med');
    const persisted = await mediaStore.putAsrInput({ assetId, jobId: job.job_id, bytes, mimeType });
    const inputAsset = {
      asset_id: assetId, account_id: account.account_id, character_id: conversation.character_id, job_id: job.job_id, type: 'ASR_INPUT_AUDIO', state: 'AVAILABLE',
      media_type: 'AUDIO', mime_type: persisted.mimeType, byte_length: persisted.byteLength, checksum: persisted.checksum, object_key: persisted.objectKey, object_version: persisted.objectVersion ?? null,
      provider: 'local-private-development-upload', provider_request_id: job.job_id, ai_generated: false, aigc_mark_version: 'not-applicable-user-input-development', created_at: new Date().toISOString(), deleted_at: null
    };
    store.mediaAssets.set(assetId, inputAsset);
    job.input_asset_id = assetId;
    job.state = 'RUNNING'; job.attempts = 1;
    await mediaStore.updateJob(job);
    const providerStartedAt = Date.now();
    let result;
    try {
      result = await asrTranscriber({ bytes, mimeType, sessionId: job.job_id });
      recordOperationMetric(store, { accountId: account.account_id, capability: 'ASR', provider: providerName(asrTranscriber, job.provider), modelVersion: providerModelVersion(asrTranscriber), inputTokens: 0, outputTokens: 0, latencyMs: Date.now() - providerStartedAt, outcome: 'COMPLETED' });
    } catch (error) {
      recordOperationMetric(store, { accountId: account.account_id, capability: 'ASR', provider: providerName(asrTranscriber, job.provider), modelVersion: providerModelVersion(asrTranscriber), inputTokens: 0, outputTokens: 0, latencyMs: Date.now() - providerStartedAt, outcome: 'FAILED' });
      throw error;
    }
    job.provider_request_id = result.providerRequestId;
    job.transcript_text = result.text;
    job.transcript_state = 'PENDING_CONFIRMATION';
    job.state = 'COMPLETED';
    if (reservation) mediaEntitlementService.commit({ accountId: account.account_id, jobId: job.job_id, capability: 'TRANSCRIBE_ASR', quantity: reservedSeconds });
    await mediaStore.updateJob(job);
  } catch (error) {
    job.state = 'FAILED'; job.failure_code = error.code || 'ASR_TRANSCRIPTION_FAILED';
    releaseMediaEntitlement(mediaEntitlementService, job, 'TRANSCRIBE_ASR');
    await mediaStore.updateJob(job);
  }
  return accepted({ asr_job: publicAsrJob(job) });
}

// 语音时长估算：所有录音入库前统一转 16k PCM16 单声道 WAV（=32KB/s，256kbps），
// 按字节数/32000 折算秒数并向上取整。此前误按 32kbps 口径（bytes*8/32000），
// 高估 8 倍，把试用 ASR 额度在真实 ~75 秒处打空（2026-09-14 根治，通话与异步
// 语音消息共用同一口径）。供应商未返回精确时长前这是可审计的估算。
function estimateAudioSeconds(byteLength) {
  return Math.max(1, Math.ceil(byteLength / 32000));
}

function estimateTtsSeconds(text) {
  return Math.max(1, Math.ceil(String(text).length / 4));
}

function releaseMediaEntitlement(service, job, capability) {
  if (!service || !job.entitlement_id) return;
  try { service.release({ accountId: job.account_id, jobId: job.job_id, capability }); }
  catch { job.failure_code = 'ENTITLEMENT_RELEASE_FAILED'; }
}

function getAsrJob(store, account, path) {
  const job = store.mediaJobs.get(path.split('/')[4]);
  if (!job || job.account_id !== account.account_id || job.type !== 'ASR') throw apiError(404, 'RESOURCE_NOT_FOUND', '语音转写任务不存在');
  return ok({ asr_job: publicAsrJob(job) });
}

async function confirmAsrJob(store, account, path, body, mediaStore) {
  const job = store.mediaJobs.get(path.split('/')[4]);
  if (!job || job.account_id !== account.account_id || job.type !== 'ASR') throw apiError(404, 'RESOURCE_NOT_FOUND', '语音转写任务不存在');
  if (job.state !== 'COMPLETED' || job.transcript_state !== 'PENDING_CONFIRMATION') throw apiError(409, 'STATE_TRANSITION_INVALID', '当前转写不可确认');
  job.transcript_text = requiredText(body?.text || job.transcript_text, 'text');
  job.transcript_state = 'CONFIRMED';
  job.state = 'CONFIRMED';
  await mediaStore.updateJob(job);
  const inputAsset = store.mediaAssets.get(job.input_asset_id);
  let deletion = null;
  if (inputAsset && inputAsset.account_id === account.account_id && inputAsset.state === 'AVAILABLE') {
    deletion = await deleteMediaAsset(store, account, `/api/v1/media-assets/${inputAsset.asset_id}`, mediaStore);
  }
  return ok({ asr_job: publicAsrJob(job), input_audio_deletion: deletion && deletion.body.deletion_job });
}

// 情绪判断是一次 LLM 调用（自身超时 8s）；语音起播不等慢判断，超过此窗口
// 即回退世界状态基线开始合成（emotion_source 如实记录，可审计）。
const TTS_EMOTION_JUDGE_MAX_WAIT_MS = 1500;
const ttsInFlight = new WeakMap();

async function createTtsJob(store, account, path, ttsGenerator, textModerator, mediaStore, mediaEntitlementService, emotionJudge = null, { onAudioSegment, signal } = {}) {
  authorize(account, 'SYNTHESIZE_TTS', store);
  const source = ownAssistantMessage(store, account.account_id, path.split('/')[4]);
  const conversation = ownConversation(store, account.account_id, source.conversation_id);
  const gender = normalizePersonaGender(store.characters.get(conversation.character_id)?.persona?.gender);
  let pending = ttsInFlight.get(store);
  if (!pending) { pending = new Map(); ttsInFlight.set(store, pending); }
  const key = `${account.account_id}:${source.message_id}:${gender}`;
  // 多标签或预取与点击同时发生时只合成/扣费一次；加入者取终局资产完整重播。
  if (pending.has(key)) return pending.get(key);
  const operation = executeTtsJob(store, account, path, ttsGenerator, textModerator, mediaStore, mediaEntitlementService, emotionJudge, { onAudioSegment, signal });
  pending.set(key, operation);
  try { return await operation; }
  finally { pending.delete(key); }
}

async function executeTtsJob(store, account, path, ttsGenerator, textModerator, mediaStore, mediaEntitlementService, emotionJudge = null, { onAudioSegment, signal } = {}) {
  authorize(account, 'SYNTHESIZE_TTS', store);
  if (typeof ttsGenerator !== 'function') throw apiError(503, 'TTS_NOT_ENABLED', '本地开发未显式启用 TTS');
  const source = ownAssistantMessage(store, account.account_id, path.split('/')[4]);
  const conversation = ownConversation(store, account.account_id, source.conversation_id);
  const characterVersion = store.characters.get(conversation.character_id)?.version;
  const assertCharacterCurrent = () => {
    const character = store.characters.get(conversation.character_id);
    if (!character || character.account_id !== account.account_id || character.status !== 'ACTIVE' || character.deleted_at || character.version !== characterVersion) {
      throw apiError(409, 'CHARACTER_SCOPE_CHANGED', '角色已更新，语音生成已停止');
    }
  };
  assertCharacterCurrent();
  // 音色随角色性别（用户在人格档案设定）：male→男声音色，female/未设定→默认音色。
  const voiceGender = normalizePersonaGender(store.characters.get(conversation.character_id)?.persona?.gender);
  const voiceProfile = resolvedTtsVoiceProfile(ttsGenerator, voiceGender);
  const privateProfile = voiceProfile.voice_version === 'private-reply-v1';
  // 同一条消息已有可用语音时直接复用：重播即点即响，不重复合成、不重复计费；
  // 人格性别变了则按新音色重新合成。
  const reusable = [...store.mediaJobs.values()].find((item) => item.type === 'TTS'
    && item.source_message_id === source.message_id && item.state === 'COMPLETED'
    && (privateProfile ? item.voice_version === voiceProfile.voice_version && item.voice_id === voiceProfile.voice_id
      && item.rights_review_id === voiceProfile.rights_review_id && item.character_version === characterVersion
      && item.tts_text === truncateForTts(sanitizeTtsText(source.text)) : item.voice_version !== 'private-reply-v1')
    && item.voice_gender === voiceGender && item.result_asset_id
    && store.mediaAssets.get(item.result_asset_id)?.state === 'AVAILABLE');
  if (reusable) return accepted({ tts_job: publicTtsJob(reusable) });
  const worldState = source.world_state_id
    ? { world_state_id: source.world_state_id, state_version: source.world_state_version }
    : publicWorldState(currentWorldState(store, account.account_id, store.characters.get(conversation.character_id)));
  const ttsConsistency = assessMultimodalConsistency({ sourceMessage: source, worldStateId: worldState.world_state_id, worldStateVersion: worldState.state_version, modality: 'tts' });
  if (ttsConsistency.decision !== 'PASS') throw apiError(409, ttsConsistency.code, '语音与原回复的角色情境快照不一致');
  // 语音只朗读台词：剥离（动作描写）与超长截断后的 tts_text 是审核、计费
  // 与合成三条链路共用的口径。情绪基线取角色当前世界状态（P1 判断器可覆盖）。
  const ttsText = truncateForTts(sanitizeTtsText(source.text));
  const moodRecord = store.worldStates.get(conversation.character_id);
  const baseEmotion = resolveEmotion(moodRecord?.mood_code);
  const job = {
    job_id: store.next('tts'), account_id: account.account_id, character_id: conversation.character_id, conversation_id: conversation.conversation_id,
    source_message_id: source.message_id, entitlement_id: null, type: 'TTS', state: 'PENDING', attempts: 0, provider: 'tencent-tts', provider_request_id: null,
    moderation_policy_version: null, result_asset_id: null, failure_code: null,
    voice_id: voiceProfile.voice_id, voice_version: voiceProfile.voice_version, voice_gender: voiceGender, authorization_record_id: voiceProfile.authorization_record_id,
    ...(privateProfile ? {character_version:characterVersion} : {}),
    rights_review_id: voiceProfile.rights_review_id, rights_review_state: voiceProfile.rights_review_state,
    world_state_id: worldState.world_state_id, world_state_version: worldState.state_version,
    tts_text: ttsText, emotion_category: baseEmotion.category, emotion_intensity: baseEmotion.intensity,
    emotion_source: moodRecord ? 'world_state_mood' : 'fallback_neutral', tts_speed: baseEmotion.speed,
    created_at: new Date().toISOString()
  };
  store.mediaJobs.set(job.job_id, job);
  await mediaStore.createPendingJob(job);
  if (!ttsText) {
    // 只有动作描写、没有可朗读台词：任务照常落审计链，但不烧审核调用、额度与供应商调用。
    job.state = 'FAILED'; job.failure_code = 'TTS_TEXT_UNSUITABLE_FOR_SPEECH';
    await mediaStore.updateJob(job);
    return accepted({ tts_job: publicTtsJob(job), note: '这条回复只有动作描写，没有可朗读的台词。' });
  }
  // 审核与情绪判断互不依赖，并行执行：此前判断器（一次 LLM 调用 1-3s）
  // 串行挡在合成之前，是起播延迟的最大单一来源。
  const judgePromise = typeof emotionJudge === 'function'
    ? emotionJudge({ text: ttsText }).catch(() => null)
    : null;
  if (typeof textModerator === 'function') {
    try {
      const moderation = await moderateTextWithMetric(store, account, textModerator, { text: ttsText, conversationId: conversation.conversation_id, direction: 'TTS_OUTPUT' });
      if (!moderation || !['PASS', 'REVIEW', 'BLOCK'].includes(moderation.decision)) throw apiError(502, 'TEXT_MODERATION_RESPONSE_INVALID', '内容审核未返回有效决策');
      job.moderation_policy_version = moderation.policyVersion;
      if (moderation.decision !== 'PASS') {
        job.state = 'BLOCKED'; job.failure_code = moderation.decision === 'BLOCK' ? 'TTS_OUTPUT_BLOCKED' : 'TTS_OUTPUT_REVIEW_REQUIRED';
        await mediaStore.updateJob(job);
        return accepted({ tts_job: publicTtsJob(job) });
      }
    } catch (error) {
      job.state = 'FAILED'; job.failure_code = error.code || 'TTS_OUTPUT_MODERATION_FAILED';
      await mediaStore.updateJob(job);
      return accepted({ tts_job: publicTtsJob(job) });
    }
  }
  // 语音额度：按文本长度预留秒数，成功按同口径提交，失败/拦截全额返还（PRD 3.5）。
  const readingTicket = privateProfile && store.cnMembership ? await cnUsage.reserveQuota(store,'READING') : null;
  if (readingTicket) mediaEntitlementService = null; // Domestic reading is counted per generated message, not in call seconds.
  const reservedSeconds = estimateTtsSeconds(ttsText);
  if (mediaEntitlementService) {
    try {
      const reservation = mediaEntitlementService.reserve({ accountId: account.account_id, jobId: job.job_id, capability: 'SYNTHESIZE_TTS', quantity: reservedSeconds });
      job.entitlement_id = reservation.entitlement_id;
    } catch (error) {
      job.state = 'FAILED'; job.failure_code = error.code || 'ENTITLEMENT_RESERVE_FAILED';
      await mediaStore.updateJob(job);
      return accepted({ tts_job: publicTtsJob(job), note: '角色语音额度不足；文字回复不受影响。' });
    }
  }
  // P1：逐条情绪判断只覆盖合法枚举值；失败/非法输出/超过 1.5s 竞速窗口都
  // 静默回退世界状态基线，语音流程不因判断器故障或慢响应失败。
  if (judgePromise) {
    let timer;
    try {
      const judged = await Promise.race([
        judgePromise,
        new Promise((resolve) => { timer = setTimeout(() => resolve(null), TTS_EMOTION_JUDGE_MAX_WAIT_MS); }),
      ]);
      if (isSupportedEmotionCategory(judged?.category)) {
        const intensity = Number.isInteger(judged.intensity) && judged.intensity >= 50 && judged.intensity <= 200 ? judged.intensity : 100;
        job.emotion_category = judged.category;
        job.emotion_intensity = intensity;
        job.emotion_source = 'model_judgement';
        job.tts_speed = emotionSpeedHint(judged.category);
      }
    } catch { /* 判断器失败不阻断语音合成。 */ }
    finally { clearTimeout(timer); }
  }
  job.state = 'RUNNING'; job.attempts = 1;
  await mediaStore.updateJob(job);
  const deliveredChunks = [];
  const deliverAudio = (bytes) => {
    assertCharacterCurrent();
    const chunk = Buffer.from(bytes);
    deliveredChunks.push(chunk);
    onAudioSegment(chunk);
  };
  try {
    const providerStartedAt = Date.now();
    let result;
    try {
      assertCharacterCurrent();
      if (signal?.aborted) throw apiError(499, 'TTS_STREAM_ABORTED', '语音播放已取消');
      let streamed = false;
      result = await ttsGenerator({ text: ttsText, sessionId: job.job_id, gender: voiceGender, emotion: job.emotion_category, intensity: job.emotion_intensity, speed: job.tts_speed,
        signal, ...(onAudioSegment ? { onAudioSegment: (bytes) => { if (!signal?.aborted) { streamed = true; deliverAudio(bytes); } } } : {}) });
      assertCharacterCurrent();
      if (signal?.aborted) throw apiError(499, 'TTS_STREAM_ABORTED', '语音播放已取消');
      if (onAudioSegment && !streamed) deliverAudio(result.asset.bytes);
      recordOperationMetric(store, { accountId: account.account_id, capability: 'TTS', provider: providerName(ttsGenerator, job.provider), modelVersion: providerModelVersion(ttsGenerator, voiceProfile.voice_version), inputTokens: 0, outputTokens: 0, latencyMs: Date.now() - providerStartedAt, outcome: 'COMPLETED' });
    } catch (error) {
      recordOperationMetric(store, { accountId: account.account_id, capability: 'TTS', provider: providerName(ttsGenerator, job.provider), modelVersion: providerModelVersion(ttsGenerator, voiceProfile.voice_version), inputTokens: 0, outputTokens: 0, latencyMs: Date.now() - providerStartedAt, outcome: 'FAILED' });
      throw error;
    }
    const assetId = store.next('med');
    const persisted = await mediaStore.putAudio({ assetId, jobId: job.job_id, bytes: result.asset.bytes, mimeType: result.asset.mimeType });
    try { assertCharacterCurrent(); }
    catch (error) {
      if (typeof mediaStore.deleteAsset === 'function') await mediaStore.deleteAsset(persisted.objectKey);
      throw error;
    }
    const asset = {
      asset_id: assetId, account_id: account.account_id, character_id: conversation.character_id, job_id: job.job_id, type: 'TTS_AUDIO', state: 'AVAILABLE',
      ...(privateProfile ? {message_id:source.message_id,conversation_id:conversation.conversation_id} : {}),
      media_type: 'AUDIO', mime_type: persisted.mimeType, byte_length: persisted.byteLength, checksum: persisted.checksum, object_key: persisted.objectKey, object_version: persisted.objectVersion ?? null,
      provider: 'tencent-tts', provider_request_id: result.providerRequestId, ai_generated: true, aigc_mark_version: AIGC_MARK_VERSION_AUDIO, created_at: new Date().toISOString(), deleted_at: null
    };
    store.mediaAssets.set(asset.asset_id, asset);
    job.state = 'COMPLETED'; job.provider_request_id = result.providerRequestId; job.result_asset_id = asset.asset_id;
    if (mediaEntitlementService) mediaEntitlementService.commit({ accountId: account.account_id, jobId: job.job_id, capability: 'SYNTHESIZE_TTS', quantity: reservedSeconds });
    await mediaStore.updateJob(job);
  } catch (error) {
    job.state = 'FAILED'; job.failure_code = error.code || 'TTS_GENERATION_FAILED';
    if (mediaEntitlementService && deliveredChunks.length > 0) {
      const quantity = Math.min(reservedSeconds, Math.max(1, Math.ceil(mp3DurationSeconds(Buffer.concat(deliveredChunks)))));
      mediaEntitlementService.commit({ accountId: account.account_id, jobId: job.job_id, capability: 'SYNTHESIZE_TTS', quantity });
    } else releaseMediaEntitlement(mediaEntitlementService, job, 'SYNTHESIZE_TTS');
    await mediaStore.updateJob(job);
  }
  if (readingTicket) await cnUsage.settleQuota(store,readingTicket,job.state==='COMPLETED'?1:0);
  return accepted({ tts_job: publicTtsJob(job) });
}

function getTtsJob(store, account, path) {
  const job = store.mediaJobs.get(path.split('/')[4]);
  if (!job || job.account_id !== account.account_id) throw apiError(404, 'RESOURCE_NOT_FOUND', '语音任务不存在');
  return ok({ tts_job: publicTtsJob(job) });
}

async function createReferenceImage(store, account, path, body, imageModerator, imageStore) {
  authorize(account, 'GENERATE_IMAGE', store);
  requireImagePipeline(imageModerator, imageStore);
  const character = ownCharacter(store, account.account_id, path.split('/')[4]);
  if (body?.user_confirms_image_rights !== true) throw apiError(400, 'VALIDATION_ERROR', '必须确认拥有或已获图片使用授权');
  const mimeType = requiredImageMimeType(body?.mime_type);
  const bytes = decodeImage(body?.image_base64);
  const asset = {
    asset_id: store.next('med'), account_id: account.account_id, character_id: character.character_id, job_id: null,
    type: 'REFERENCE_IMAGE', state: 'PENDING_MODERATION', confirmation_state: 'PENDING', media_type: 'IMAGE', mime_type: mimeType,
    byte_length: null, checksum: null, object_key: null, provider: 'user-upload-private-cos', provider_request_id: null,
    rights_review_id: null, ai_generated: false, aigc_mark_version: 'not-applicable-user-input', created_at: new Date().toISOString(), deleted_at: null
  };
  store.mediaAssets.set(asset.asset_id, asset);
  try {
    const persisted = await imageStore.putImage({ assetId: asset.asset_id, bytes, mimeType });
    Object.assign(asset, { object_key: persisted.objectKey, object_version: persisted.objectVersion ?? null, checksum: persisted.checksum, byte_length: persisted.byteLength });
    const moderation = await moderateImageWithMetric(store, account, imageModerator, { fileUrl: await imageStore.createModerationUrl(asset.object_key), dataId: `reference-${asset.asset_id}` });
    asset.provider_request_id = moderation.providerRequestId;
    asset.moderation_policy_version = moderation.policyVersion;
    if (moderation.decision === 'PASS') {
      // IMS decides content safety, not copyright, portrait, or IP rights.
      // Keep the object private and unusable for generation until a separate
      // approved rights review is recorded by an authorized review service.
      const declarationVersion = optionalShortText(body?.rights_declaration_version || 'reference-image-rights-v1', 'rights_declaration_version', 64);
      const rightsReview = {
        review_id: store.next('crr'), account_id: account.account_id, subject_type: 'REFERENCE_IMAGE', subject_ref: asset.asset_id,
        declaration_version: declarationVersion, risk_codes: ['MANUAL_RIGHTS_REVIEW_REQUIRED'], state: 'REVIEW_REQUIRED', reviewer_id: null,
        decision_reason: '本地开发未配置参考图人工权利审核队列；素材保持私有隔离。', created_at: asset.created_at, updated_at: new Date().toISOString()
      };
      asset.state = 'REVIEW_REQUIRED';
      asset.confirmation_state = 'USER_CONFIRMED';
      asset.rights_review_id = rightsReview.review_id;
      store.contentRightsReviews.set(rightsReview.review_id, rightsReview);
      return created({ media_asset: publicMediaAsset(asset), moderation: publicModeration(moderation), content_rights_review: publicContentRightsReview(rightsReview) });
    } else {
      asset.state = moderation.decision === 'BLOCK' ? 'BLOCKED' : 'REVIEW_REQUIRED';
      asset.confirmation_state = 'REJECTED';
      await imageStore.deleteAsset(asset.object_key);
    }
    return created({ media_asset: publicMediaAsset(asset), moderation: publicModeration(moderation) });
  } catch (error) {
    asset.state = 'FAILED';
    asset.failure_code = error.code || 'REFERENCE_IMAGE_PROCESSING_FAILED';
    if (asset.object_key) await safeDeleteImage(imageStore, asset.object_key);
    throw error;
  }
}

async function createContextImage(store, account, path, body, imageModerator, imageStore) {
  authorize(account, 'SEND_MESSAGE', store);
  requireImagePipeline(imageModerator, imageStore);
  const conversation = ownConversation(store, account.account_id, path.split('/')[4]);
  requireOpenConversation(conversation);
  if (body?.user_confirms_upload_rights !== true) throw apiError(400, 'VALIDATION_ERROR', '必须确认拥有或已获图片使用授权');
  const mimeType = requiredImageMimeType(body?.mime_type);
  const inspected = inspectContextImage(decodeImage(body?.image_base64, 8 * 1024 * 1024), mimeType);
  const asset = {
    asset_id: store.next('med'), account_id: account.account_id, character_id: conversation.character_id,
    conversation_id: conversation.conversation_id, message_id: null, job_id: null,
    type: 'USER_CONTEXT_IMAGE', state: 'PENDING_MODERATION', confirmation_state: 'USER_CONFIRMED',
    media_type: 'IMAGE', mime_type: inspected.mimeType, width: inspected.width, height: inspected.height,
    metadata_stripped: inspected.metadataStripped, byte_length: null, checksum: null, object_key: null,
    provider: 'user-upload-private-cos', provider_request_id: null, rights_review_id: null,
    ai_generated: false, aigc_mark_version: 'not-applicable-user-input', created_at: new Date().toISOString(), deleted_at: null
  };
  store.mediaAssets.set(asset.asset_id, asset);
  try {
    const persisted = await imageStore.putImage({ assetId: asset.asset_id, bytes: inspected.bytes, mimeType: inspected.mimeType });
    Object.assign(asset, { object_key: persisted.objectKey, object_version: persisted.objectVersion ?? null, checksum: persisted.checksum, byte_length: persisted.byteLength });
    const moderation = await moderateImageWithMetric(store, account, imageModerator, { fileUrl: await imageStore.createModerationUrl(asset.object_key), dataId: `context-${asset.asset_id}` });
    asset.provider_request_id = moderation.providerRequestId;
    asset.moderation_policy_version = moderation.policyVersion;
    if (moderation.decision === 'PASS') asset.state = 'AVAILABLE';
    else {
      asset.state = moderation.decision === 'BLOCK' ? 'BLOCKED' : 'REVIEW_REQUIRED';
      await imageStore.deleteAsset(asset.object_key);
      asset.object_key = null;
    }
    return created({ media_asset: publicMediaAsset(asset), moderation: publicModeration(moderation) });
  } catch (error) {
    asset.state = 'FAILED'; asset.failure_code = error.code || 'CONTEXT_IMAGE_PROCESSING_FAILED';
    if (asset.object_key) await safeDeleteImage(imageStore, asset.object_key);
    throw error;
  }
}

function requestedContextImageIds(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 5) throw apiError(400, 'VALIDATION_ERROR', 'attachments 必须是不超过 5 项的数组');
  const ids = value.map((entry) => {
    if (!entry || entry.purpose !== 'CONTEXT_IMAGE' || typeof entry.asset_id !== 'string' || !entry.asset_id) throw apiError(400, 'VALIDATION_ERROR', '图片附件合同无效');
    return entry.asset_id;
  });
  if (new Set(ids).size !== ids.length) throw apiError(400, 'VALIDATION_ERROR', '图片附件不能重复');
  return ids;
}

async function resolveContextImages(store, account, conversation, assetIds, imageStore) {
  if (assetIds.length === 0) return [];
  if (!imageStore || typeof imageStore.readImage !== 'function') throw apiError(503, 'CONTEXT_IMAGE_STORAGE_UNAVAILABLE', '图片私有存储不可用');
  const images = [];
  for (const assetId of assetIds) {
    const asset = store.mediaAssets.get(assetId);
    // Deliberately return the same denial for cross-account/cross-conversation IDs.
    if (!asset || asset.account_id !== account.account_id || asset.conversation_id !== conversation.conversation_id || asset.type !== 'USER_CONTEXT_IMAGE') throw apiError(403, 'CONTEXT_IMAGE_REFERENCE_FORBIDDEN', '图片附件不属于当前账户和会话');
    if (asset.state !== 'AVAILABLE' || !asset.object_key) throw apiError(409, 'CONTEXT_IMAGE_NOT_AVAILABLE', '图片尚未审核通过或已删除');
    if (asset.message_id) throw apiError(409, 'CONTEXT_IMAGE_ALREADY_ATTACHED', '图片已用于一条消息');
    const bytes = await imageStore.readImage(asset.object_key);
    images.push({ asset_id: asset.asset_id, mime_type: asset.mime_type, data_url: `data:${asset.mime_type};base64,${bytes.toString('base64')}` });
  }
  return images;
}

function listReferenceImages(store, account, path) {
  const character = ownCharacter(store, account.account_id, path.split('/')[4]);
  const mediaAssets = [...store.mediaAssets.values()]
    .filter((asset) => asset.account_id === account.account_id && asset.character_id === character.character_id && asset.type === 'REFERENCE_IMAGE' && asset.state !== 'DELETED')
    .sort((left, right) => String(right.created_at).localeCompare(String(left.created_at)))
    .map((asset) => publicReferenceImage(store, asset));
  return ok({ media_assets: mediaAssets });
}

async function createImageJob(store, account, path, body, imageGenerator, imageStore, imageEntitlementService) {
  authorize(account, 'GENERATE_IMAGE', store);
  if (!imageGenerator || typeof imageGenerator.generateScene !== 'function' || !imageStore || typeof imageStore.createModerationUrl !== 'function') throw apiError(503, 'IMAGE_GENERATION_NOT_ENABLED', '本地开发未显式启用图片链路');
  const character = ownCharacter(store, account.account_id, path.split('/')[4]);
  const referenceAsset = ownMediaAsset(store, account.account_id, body?.reference_asset_id);
  if (referenceAsset.character_id !== character.character_id || referenceAsset.type !== 'REFERENCE_IMAGE' || referenceAsset.confirmation_state !== 'USER_CONFIRMED') {
    throw apiError(409, 'REFERENCE_IMAGE_NOT_CONFIRMED', '必须使用当前角色已确认的参考立绘');
  }
  const rightsReview = referenceAsset.rights_review_id ? store.contentRightsReviews.get(referenceAsset.rights_review_id) : null;
  if (!rightsReview || rightsReview.account_id !== account.account_id || rightsReview.subject_type !== 'REFERENCE_IMAGE' || rightsReview.subject_ref !== referenceAsset.asset_id || rightsReview.state !== 'APPROVED') {
    throw apiError(409, 'REFERENCE_IMAGE_RIGHTS_REVIEW_REQUIRED', '参考立绘尚未通过独立权利审核');
  }
  if (referenceAsset.state !== 'AVAILABLE') throw apiError(409, 'REFERENCE_IMAGE_NOT_CONFIRMED', '参考立绘当前不可用于生成');
  if (typeof body?.source_message_id !== 'string' || !body.source_message_id.trim()) {
    throw apiError(400, 'IMAGE_SOURCE_MESSAGE_REQUIRED', '创建图片必须关联一条助手回复');
  }
  const sourceMessage = ownAssistantMessage(store, account.account_id, body.source_message_id);
  if (sourceMessage.conversation_id && store.conversations.get(sourceMessage.conversation_id)?.character_id !== character.character_id) {
    throw apiError(409, 'IMAGE_SOURCE_CHARACTER_MISMATCH', '图片来源消息不属于当前角色');
  }
  // Freeze the short-lived state before reserving entitlement or submitting to
  // the provider. Later user changes must never rewrite an already accepted job.
  const sourceWorldState = worldStateSnapshot(store, sourceMessage.world_state_id, sourceMessage.world_state_version);
  if (!sourceWorldState || sourceWorldState.character_id !== character.character_id) {
    throw apiError(409, 'MULTIMODAL_SOURCE_SNAPSHOT_MISSING', '图片来源回复的情境快照不可用');
  }
  const worldState = publicWorldState(sourceWorldState);
  const imageConsistency = assessMultimodalConsistency({ sourceMessage, worldStateId: worldState.world_state_id, worldStateVersion: worldState.state_version, modality: 'image' });
  if (imageConsistency.decision !== 'PASS') throw apiError(409, imageConsistency.code, '图片与来源回复的角色情境快照不一致');
  const job = {
    job_id: store.next('img'), account_id: account.account_id, character_id: character.character_id, reference_asset_id: referenceAsset.asset_id, source_message_id: sourceMessage.message_id,
    character_version: character.version, type: 'IMAGE_GENERATION', state: 'PENDING', attempts: 0, provider: 'tencent-hunyuan', provider_request_id: null, provider_job_id: null, entitlement_id: null,
    moderation_policy_version: null, result_asset_id: null, failure_code: null, provider_error_code: null,
    world_state_id: worldState.world_state_id, world_state_version: worldState.state_version, scene_contract: null, created_at: new Date().toISOString()
  };
  store.mediaJobs.set(job.job_id, job);
  if (imageEntitlementService) {
    try {
      const reservation = imageEntitlementService.reserveImage({ accountId: account.account_id, jobId: job.job_id });
      job.entitlement_id = reservation.entitlement_id;
    } catch (error) {
      job.state = 'FAILED';
      job.failure_code = error.code || 'ENTITLEMENT_RESERVE_FAILED';
      return accepted({ image_job: publicImageJob(job) });
    }
  }
  try {
    const providerStartedAt = Date.now();
    let result;
    try {
      const referenceImageUrl = await imageStore.createModerationUrl(referenceAsset.object_key);
      assertImageCharacter(store, account, job, job.character_version);
      result = await imageGenerator.generateScene({
        character, referenceAsset, sourceMessage, scene: body?.scene, confirmedAssets: activeAssets(store, account.account_id)
          .filter(row=>row.automatic_policy_version!=='v4.1' && v41Scope.readableAsset(store,row)), worldState,
        referenceImageUrl, style: body?.style, resolution: body?.resolution
      });
      recordOperationMetric(store, { accountId: account.account_id, capability: 'IMAGE_GENERATION', provider: providerName(imageGenerator, job.provider), modelVersion: providerModelVersion(imageGenerator), inputTokens: 0, outputTokens: 0, latencyMs: Date.now() - providerStartedAt, outcome: 'COMPLETED' });
    } catch (error) {
      recordOperationMetric(store, { accountId: account.account_id, capability: 'IMAGE_GENERATION', provider: providerName(imageGenerator, job.provider), modelVersion: providerModelVersion(imageGenerator), inputTokens: 0, outputTokens: 0, latencyMs: Date.now() - providerStartedAt, outcome: 'FAILED' });
      throw error;
    }
    assertImageCharacter(store, account, job, job.character_version);
    job.attempts = 1;
    job.provider_request_id = result.providerRequestId;
    job.provider_job_id = result.asset.provider_job_id;
    job.scene_contract = result.sceneContract;
  } catch (error) {
    job.state = 'FAILED';
    job.failure_code = error.code || 'IMAGE_GENERATION_SUBMIT_FAILED';
    job.provider_error_code = safeProviderErrorCode(error);
    releaseImageEntitlement(job, account, imageEntitlementService);
  }
  return accepted({ image_job: publicImageJob(job) });
}

async function refreshImageJob(store, account, path, imageGenerator, imageModerator, imageStore, imageResultFetcher, imageEntitlementService) {
  authorize(account, 'GENERATE_IMAGE', store);
  requireImagePipeline(imageModerator, imageStore);
  if (!imageGenerator || typeof imageGenerator.query !== 'function' || typeof imageResultFetcher !== 'function') throw apiError(503, 'IMAGE_GENERATION_NOT_ENABLED', '本地开发未显式启用图片链路');
  const job = ownImageJob(store, account.account_id, path.split('/')[4]);
  // 状态推进与后台 Worker 共用同一状态机（./domain/image-job-advance.js）；
  // 本路由保留为用户手动刷新的兜底入口。
  await advanceImageJob(store, account, job, { imageGenerator, imageModerator, imageStore, imageResultFetcher, imageEntitlementService });
  return accepted({ image_job: publicImageJob(job) });
}

function getImageJob(store, account, path) { return ok({ image_job: publicImageJob(ownImageJob(store, account.account_id, path.split('/')[4])) }); }

function getMediaAsset(store, account, path) {
  const asset = ownMediaAsset(store,account.account_id,path.split('/')[4]);
  if (!asset || asset.account_id !== account.account_id || asset.state !== 'AVAILABLE') throw apiError(404, 'RESOURCE_NOT_FOUND', '媒体资源不存在');
  return ok({ media_asset: publicMediaAsset(asset) });
}

async function getMediaAssetContent(store, account, path, mediaStore, imageStore) {
  const asset = ownMediaAsset(store,account.account_id,path.split('/')[4]);
  if (!asset || asset.account_id !== account.account_id || asset.state !== 'AVAILABLE') throw apiError(404, 'RESOURCE_NOT_FOUND', '媒体资源不存在');
  try {
    if (asset.type === 'TTS_AUDIO' && asset.mime_type === 'audio/mpeg') {
      const raw = await mediaStore.readTtsAudio(asset.object_key);
      return { status: 200, binary: tagWithAigcMetadata(raw), contentType: 'audio/mpeg', filename: `${asset.asset_id}.mp3`, aigcLabel: AIGC_MARK_VERSION_AUDIO };
    }
    if (asset.type === 'USER_CONTEXT_IMAGE' && ['image/jpeg', 'image/png', 'image/webp'].includes(asset.mime_type) && imageStore && typeof imageStore.readImage === 'function') {
      const raw = await imageStore.readImage(asset.object_key);
      return { status: 200, binary: raw, contentType: asset.mime_type, filename: `${asset.asset_id}.${asset.mime_type.split('/')[1]}` };
    }
    if (asset.type === 'SCENE_IMAGE' && ['image/jpeg', 'image/png', 'image/webp'].includes(asset.mime_type) && imageStore && typeof imageStore.readImage === 'function') {
      const raw = await imageStore.readImage(asset.object_key);
      // AIGC 隐式标识（P1-7）：PNG tEXt / JPEG COM 在交付时注入；WebP 容器
      // 无轻量注释位，开发链路如实不做字节级隐式标识，仅保留响应头与资产元数据。
      // 字节与声明的格式不符时回退原字节并在响应头如实标注 unlabeled——
      // 标识失败不得阻断用户下载，也不得伪装成已标识。
      let labeled = raw;
      let label = AIGC_MARK_VERSION_IMAGE;
      try {
        if (asset.mime_type === 'image/png') labeled = tagPngWithAigcMetadata(raw);
        else if (asset.mime_type === 'image/jpeg') labeled = tagJpegWithAigcMetadata(raw);
        else label = `${AIGC_MARK_VERSION_IMAGE}-webp-passthrough`;
      } catch {
        labeled = raw;
        label = `${AIGC_MARK_VERSION_IMAGE}-unlabeled-invalid-bytes`;
      }
      return { status: 200, binary: labeled, contentType: asset.mime_type, filename: `${asset.asset_id}.${asset.mime_type.split('/')[1]}`, aigcLabel: label };
    }
  } catch {
    throw apiError(404, 'MEDIA_CONTENT_UNAVAILABLE', '媒体内容不可用');
  }
  throw apiError(404, 'MEDIA_CONTENT_UNAVAILABLE', '媒体内容不可用');
}

async function deleteMediaAsset(store, account, path, mediaStore, imageStore) {
  const asset = store.mediaAssets.get(path.split('/')[4]);
  if (!asset || asset.account_id !== account.account_id) throw apiError(404, 'RESOURCE_NOT_FOUND', '媒体资源不存在');
  if (asset.state === 'DELETED') return ok({ media_asset: publicMediaAsset(asset), deletion_job: [...store.deletionJobs.values()].find((job) => job.asset_id === asset.asset_id) });
  asset.state = 'DELETED'; asset.deleted_at = new Date().toISOString(); account.revocation_epoch += 1;
  const privateStore = asset.media_type === 'IMAGE' ? imageStore : mediaStore;
  // Image assets always use the separate COS-only image pipeline. Media assets
  // can use either the local development vault or the explicit COS media store.
  const isCosPrivateStore = asset.media_type === 'IMAGE' || privateStore?.storageKind === 'COS_PRIVATE';
  const objectLocation = isCosPrivateStore ? 'COS 私有媒体对象' : '本地私有媒体对象';
  const deletionJob = { deletion_job_id: store.next('del'), account_id: account.account_id, asset_id: asset.asset_id, scope: 'MEDIA', state: 'ONLINE_DISABLED', revocation_epoch: account.revocation_epoch, physical_cleanup_state: 'PENDING_DEVELOPMENT', created_at: asset.deleted_at, note: `${objectLocation}待删除。` };
  store.deletionJobs.set(deletionJob.deletion_job_id, deletionJob);
  // 对象级删除账本：无论成败逐目标留痕，供删除回执与恢复演练重放使用。
  registerDeletionTargets(store, deletionJob, [{ target_type: 'MEDIA_OBJECT', target_ref: asset.asset_id }], asset.deleted_at);
  try {
    if (!privateStore || typeof privateStore.deleteAsset !== 'function') throw new Error('Private media store is unavailable');
    await privateStore.deleteAsset(asset.object_key);
    deletionJob.state = 'COMPLETED';
    deletionJob.physical_cleanup_state = isCosPrivateStore ? 'COS_PRIVATE_OBJECT_DELETED' : 'LOCAL_PRIVATE_OBJECT_DELETED';
    deletionJob.note = `${objectLocation}已删除；不构成生产存储、备份或供应商删除证明。`;
    completeDeletionTarget(store, deletionJob, 'MEDIA_OBJECT', asset.asset_id, { object_key: asset.object_key, deleted_at: new Date().toISOString() });
  } catch (error) {
    deletionJob.physical_cleanup_state = 'DELETE_FAILED_DEVELOPMENT';
    deletionJob.note = '本地私有媒体对象删除失败，需重试；未声称物理删除完成。';
    failDeletionTarget(store, deletionJob, 'MEDIA_OBJECT', asset.asset_id, error.message);
  }
  return ok({ media_asset: publicMediaAsset(asset), deletion_job: deletionJob, deletion_receipt: deletionReceipt(store, deletionJob), revocation_epoch: account.revocation_epoch });
}

// ---- 结构化偏好档案（沉淀方向一）：确定性注入的称呼/雷区/作息/风格规则 ----
// 与自由文本关系资产的本质区别：这些规则每次回复 100% 注入提示词（构建于
// buildMessages 的 preference-data 段），不参与记忆召回竞争、不依赖检索命中。
const PREFERENCE_TEXT_MAX = 40;
const PREFERENCE_TABOO_MAX = 20;
function emptyPreferences() {
  return { address_terms: { character_to_user: null, user_to_character: null }, taboos: [], schedule: { sleep_at: null, wake_at: null }, style: { reply_length: null, emoji_enabled: null } };
}
function sanitizePreferences(input) {
  if (input === undefined || input === null || typeof input !== 'object' || Array.isArray(input)) throw apiError(400, 'VALIDATION_ERROR', 'preferences 必须是对象');
  const preferences = emptyPreferences();
  const address = input.address_terms ?? {};
  if (typeof address !== 'object' || Array.isArray(address)) throw apiError(400, 'VALIDATION_ERROR', 'address_terms 必须是对象');
  for (const field of ['character_to_user', 'user_to_character']) {
    const value = address[field];
    if (value === undefined || value === null || value === '') continue;
    if (typeof value !== 'string' || !value.trim() || value.trim().length > PREFERENCE_TEXT_MAX) throw apiError(400, 'VALIDATION_ERROR', `address_terms.${field} 必须是不超过 ${PREFERENCE_TEXT_MAX} 字的非空字符串`);
    preferences.address_terms[field] = value.trim();
  }
  if (input.taboos !== undefined && input.taboos !== null) {
    if (!Array.isArray(input.taboos) || input.taboos.length > PREFERENCE_TABOO_MAX) throw apiError(400, 'VALIDATION_ERROR', `taboos 必须是不超过 ${PREFERENCE_TABOO_MAX} 条的字符串数组`);
    for (const item of input.taboos) {
      if (typeof item !== 'string' || !item.trim() || item.trim().length > PREFERENCE_TEXT_MAX) throw apiError(400, 'VALIDATION_ERROR', `taboos 每项必须是不超过 ${PREFERENCE_TEXT_MAX} 字的非空字符串`);
      preferences.taboos.push(item.trim());
    }
  }
  const schedule = input.schedule ?? {};
  if (typeof schedule !== 'object' || Array.isArray(schedule)) throw apiError(400, 'VALIDATION_ERROR', 'schedule 必须是对象');
  for (const field of ['sleep_at', 'wake_at']) {
    const value = schedule[field];
    if (value === undefined || value === null || value === '') continue;
    if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw apiError(400, 'VALIDATION_ERROR', `schedule.${field} 必须是 HH:MM 格式`);
    preferences.schedule[field] = value;
  }
  const style = input.style ?? {};
  if (typeof style !== 'object' || Array.isArray(style)) throw apiError(400, 'VALIDATION_ERROR', 'style 必须是对象');
  if (style.reply_length !== undefined && style.reply_length !== null && !['short', 'balanced'].includes(style.reply_length)) throw apiError(400, 'VALIDATION_ERROR', 'style.reply_length 只能是 short 或 balanced');
  if (style.reply_length) preferences.style.reply_length = style.reply_length;
  if (style.emoji_enabled !== undefined && style.emoji_enabled !== null) preferences.style.emoji_enabled = Boolean(style.emoji_enabled);
  return preferences;
}
function publicPreferences(record) {
  const base = emptyPreferences();
  return {
    address_terms: { ...base.address_terms, ...(record.address_terms ?? {}) },
    taboos: [...(record.taboos ?? [])],
    schedule: { ...base.schedule, ...(record.schedule ?? {}) },
    style: { ...base.style, ...(record.style ?? {}) },
    version: record.version ?? 1, updated_at: record.updated_at ?? null
  };
}
function publicPreferencesOrNull(record) { return record ? publicPreferences(record) : null; }
function getPreferences(store, account, path, guarded=false) {
  const character = ownCharacter(store, account.account_id, path.split('/')[4]);
  const record = store.userPreferences?.get(`${account.account_id}:${character.character_id}`);
  return ok({ preferences: record ? publicPreferences(record) : emptyPreferences(), ...(guarded?{version:record?.version??0}:{}) });
}
function updatePreferences(store, account, path, body, guarded=false) {
  const character = ownCharacter(store, account.account_id, path.split('/')[4]);
  const key = `${account.account_id}:${character.character_id}`;
  const record = store.userPreferences.get(key) ?? { account_id: account.account_id, character_id: character.character_id, ...emptyPreferences(), version: 0 };
  const input=body?.preferences ?? body;
  let preferences;
  if (guarded) {
    if(body?.expected_version!==record.version) throw apiError(409,'VERSION_CONFLICT','相处偏好已更新，请重新加载。');
    if(store.roleInFlightCharacters?.has(character.character_id)) throw apiError(409,'TURN_IN_PROGRESS','请等上一条回复完成。');
    const presentation=require('./role-creation/context').state(store,account.account_id)?.presentations.get(character.character_id);
    // Old clients may only send the visible section. Validate the patch before
    // merging it. Explicit null clears a field, omission leaves it untouched.
    sanitizePreferences(input);
    const merged={...record,...input};
    for(const k of ['style','address_terms','schedule']) {
      if(input[k]!=null) merged[k]={...record[k],...input[k]};
    }
    preferences=sanitizePreferences(merged);
    if(presentation?.style_options && (input.style===null || (input.style?.reply_length!==undefined &&
      preferences.style.reply_length!==record.style?.reply_length))) {
      delete presentation.style_options.reply_length;
      presentation.ext_rev++;
    }
  }
  Object.assign(record, preferences??sanitizePreferences(input), { version: (record.version ?? 0) + 1, updated_at: new Date().toISOString() });
  store.userPreferences.set(key, record);
  return ok({ preferences: publicPreferences(record), ...(guarded?{version:record.version}:{}) });
}

async function resolveCandidate(store, account, path, body, context = null) {
  authorize(account, 'WRITE_MEMORY', store);
  const parts = path.split('/');
  const candidate = ownCandidate(store, account.account_id, parts[4]);
  const action = parts[5];
  if (action === 'undo-reject') {
    if (candidate.state !== 'REJECTED') throw apiError(409, 'STATE_TRANSITION_INVALID', '仅刚刚拒绝的候选记忆可撤销');
    if (body?.expected_version !== candidate.version) throw apiError(409, 'VERSION_CONFLICT', '候选记忆版本冲突');
    const expired = apiError(409, 'MEMORY_REJECTION_UNDO_EXPIRED', '撤销窗口已结束');
    // A fresh request rehydrates candidates. A different key must not undo a
    // previously observed expiry for this account, candidate and version.
    const scope = store.idempotencyKey(account.account_id, 'POST', path, '');
    for (const [key, entry] of store.idempotency) {
      if (entry.result?.status !== 409 || !key.startsWith(scope)) continue;
      const error = entry.result.body?.error;
      if (error?.code === expired.code && error.details?.candidate_version === candidate.version) throw expired;
    }
    const now = store.rejectionClock ? await store.rejectionClock(candidate) : Date.now();
    // A missing or incomparable timer is not proof that the deadline elapsed.
    // Refuse this attempt without closing a valid window on the original host.
    if (!rejectionStamp(candidate)) throw expired;
    const source = store.messages.get(candidate.source_message_id);
    if (rejectionElapsed(candidate, source, now)) {
      // Return the failure so idempotent() commits a content-free receipt
      // under the same account lock. Throwing rolls that evidence back.
      return { status: 409, body: { error: { code: expired.code, message: expired.message,
        request_id: context.requestId, retryable: false, details: { candidate_version: candidate.version } } } };
    }
    const start = Date.parse(candidate.rejected_at);
    if (!(Date.now() >= start && now >= start) || (candidate.source_message_id &&
        (!source || source.deleted_at || source.memory_revoked_at || source.memory_refused ||
         (candidate.type !== 'SKILL' && !validFactSource(store,candidate))))) throw expired;
    candidate.state = 'CANDIDATE'; candidate.version += 1; candidate.rejected_at = null; candidate.rejection_undo_until = null;
    return ok({ candidate });
  }
  if (candidate.state !== 'CANDIDATE') throw apiError(409, 'STATE_TRANSITION_INVALID', '候选记忆已处理');
  if (candidateExpired(candidate)) { candidate.state = 'EXPIRED'; throw apiError(409, 'STATE_TRANSITION_INVALID', '候选记忆已过期'); }
  if (action === 'reject') {
    if ((body?.expected_version === undefined ? 1 : body.expected_version) !== candidate.version) throw apiError(409, 'VERSION_CONFLICT', '候选记忆版本冲突');
    const tick = process.hrtime.bigint();
    const now = store.rejectionClock ? await store.rejectionClock() : Date.now();
    const source = store.messages.get(candidate.source_message_id);
    const conversation = source && store.conversations.get(source.conversation_id);
    if (!startRejection(candidate, now, source, conversation, tick)) throw apiError(409, 'STATE_TRANSITION_INVALID', '候选记忆已过期');
    return ok({ candidate, undo_until: candidate.rejection_undo_until });
  }
  if (body.expected_version !== candidate.version) throw apiError(409, 'VERSION_CONFLICT', '候选记忆版本冲突');
  if (!eligibleLegacyCandidate(store, candidate)) {
    throw apiError(409, 'MEMORY_REVISION_CHANGED', '候选来源或当前记忆已变化，请刷新回忆');
  }
  const replaces = body.accept_revision === true || body.replace_asset_id !== undefined || body.expected_asset_version !== undefined;
  if (body.preview_only !== undefined && (body.preview_only !== true || action !== 'confirm-edited' ||
      ['SKILL', 'life_event'].includes(candidate.type) || replaces)) {
    throw apiError(400, 'VALIDATION_ERROR', '预览仅适用于普通记忆编辑，不能同时替换');
  }
  if ((candidate.type === 'SKILL' || candidate.type === 'life_event') && (replaces || candidate.v3_revision)) {
    throw apiError(409, 'MEMORY_REVISION_CHANGED', '此类候选不支持事实替换');
  }
  if (candidate.type === 'SKILL') {
    // 高光沉淀（方向二）：确认行为模式 = 聚合进 persona 下一版本的
    // example_behaviors（复用"本人编辑即生效"管线），超上限淘汰最旧一条。
    if (action === 'confirm-edited') candidate.display_text = requiredText(body.display_text, 'display_text').slice(0, SKILL_PATTERN_MAX);
    const character = ownCharacter(store, account.account_id, candidate.character_id);
    const currentBehaviors = Array.isArray(character.persona?.example_behaviors) ? character.persona.example_behaviors : [];
    const replacedOldest = currentBehaviors.length >= SKILL_EXAMPLE_CAP;
    const nextBehaviors = [...currentBehaviors, candidate.display_text].slice(-SKILL_EXAMPLE_CAP);
    const result = createPersonaDraft(store, account, `/api/v1/characters/${candidate.character_id}/persona-versions`, { expected_version: character.version, persona: { ...(character.persona ?? {}), example_behaviors: nextBehaviors }, note: `高光沉淀（候选 ${candidate.candidate_id}）` });
    candidate.state = 'CONFIRMED'; candidate.version += 1;
    return created({ candidate, persona_version: result.body.persona_version, character: result.body.character, note: replacedOldest ? `示例行为已达 ${SKILL_EXAMPLE_CAP} 条上限，最早的一条已被替换。` : undefined });
  }
  if (candidate.type === 'life_event') {
    // Both routes validate the same asset. Only LIFE_EVENTS permits a projection.
    let editedFields = null;
    if (action === 'confirm-edited') {
      if (!body?.life_event || typeof body.life_event !== 'object' || Array.isArray(body.life_event)) {
        throw apiError(400, 'VALIDATION_ERROR', 'confirm-edited 需要完整的 life_event 字段集', { missing_fields: ['life_event'] });
      }
      editedFields = body.life_event;
      const missing = ['domain', 'event_kind', 'title'].filter(key => editedFields[key] == null);
      if (missing.length) throw apiError(400, 'VALIDATION_ERROR', '请补全生活事件字段', { missing_fields: missing });
      if (!eligibleLegacyCandidate(store, candidate, { display_text: editedFields.title, normalized_value: { life_event: editedFields } })) {
        throw apiError(409, 'MEMORY_REVISION_CHANGED', '事件来源或当前记忆已变化，请刷新回忆');
      }
    }
    const project = Boolean(context && devFlagOn(context, 'LIFE_EVENTS', account.account_id));
    const confirmed = confirmLifeEventFromCandidate({ store, account, candidate, editedFields, project, now: new Date() });
    candidate.state = editedFields === null ? 'CONFIRMED' : 'CONFIRMED_EDITED';
    if (editedFields !== null) {
      candidate.display_text = confirmed.asset.display_text;
      candidate.normalized_value = confirmed.asset.value;
    }
    candidate.version += 1;
    if (!confirmed.event) return created({ candidate, asset: confirmed.asset });
    // A3：事件确认成功路径上急切建卡片身份行（一源一卡幂等；READING 类事件
    // 走 READING_LOG_V1，其余 EVENT_V1）。ARTIFACT_CARDS 关闭时不产卡。
    let card = null;
    if (context && devFlagOn(context, 'ARTIFACT_CARDS', account.account_id)) {
      card = publicArtifactCard(ensureArtifactCard({
        store, accountId: account.account_id, characterId: confirmed.event.character_id,
        type: confirmed.event.event_kind === 'READING' ? 'READING_LOG_V1' : 'EVENT_V1',
        sourceType: 'LIFE_EVENT', sourceId: confirmed.event.event_id, sourceVersion: confirmed.event.version,
        now: new Date()
      }));
    }
    // 确认生活事件不默认创建提醒（主动关心属 A2 跟进调度，须另行显式开启）。
    return created({ candidate, asset: confirmed.asset, event: confirmed.event, card });
  }
  // Validate the entire submitted difference before mutating either side.
  // A client-supplied normalized_value cannot bind an edit to an old target.
  const edited = action === 'confirm-edited';
  const displayText = edited ? requiredText(body.display_text, 'display_text') : candidate.display_text;
  const original = normalizeFact(candidate);
  const proposed = edited ? normalizeFact(displayText) : original;
  const changedDimension = edited && original?.key !== proposed?.key;
  const targets = conflictingAssets(store, account.account_id, candidate.character_id, proposed);
  const source = store.messages.get(candidate.source_message_id);
  if (isMemoryRefusal(displayText) || (edited && !eligibleLegacyCandidate(store, candidate, { display_text: displayText }))) {
    throw apiError(409, 'MEMORY_REVISION_CHANGED', '记忆来源已失效，请重新查看回忆');
  }
  if (body.preview_only === true) {
    const conflicts = detectAssetConflicts(store, account.account_id, candidate.character_id, displayText, normalizedFactValue(displayText));
    return ok({ preview: { display_text: displayText, changed_dimension: changedDimension,
      conflicts_with: conflicts.map((item) => ({ ...item, can_replace: !changedDimension && item.can_replace })) } });
  }
  let revisionTarget = null;
  if (replaces || (candidate.v3_revision && !changedDimension)) {
    const target = candidate.v3_revision ? currentRevisionTarget(store, candidate) : store.assets.get(body.replace_asset_id);
    const targetId = body.replace_asset_id ?? candidate.v3_revision?.asset_id;
    const targetVersion = body.expected_asset_version ?? Number(candidate.v3_revision?.asset_version);
    if (body.accept_revision !== true || changedDimension || !original || !proposed || !source || !sameFact(source.text, original) || !target ||
        target.asset_id !== targetId || target.version !== targetVersion || targets.length !== 1 || targets[0] !== target ||
        !hasFactConflict(target, original)) {
      throw apiError(409, 'MEMORY_REVISION_CHANGED', '修订来源、内容或目标已变化，请重新查看回忆');
    }
    revisionTarget = target;
  } else if (!changedDimension && targets.length === 1 && targets[0].origin === 'AUTOMATIC' &&
      hasFactConflict(targets[0], original)) {
    // Existing explicit-confirmation exception for an automatic preference.
    revisionTarget = targets[0];
  }
  if (edited) {
    candidate.display_text = displayText;
    candidate.normalized_value = normalizedFactValue(displayText);
    if (changedDimension) {
      delete candidate.v3_revision;
      delete candidate.revision_target;
      candidate.conflicts_with = detectAssetConflicts(store, account.account_id, candidate.character_id, displayText, candidate.normalized_value);
    }
    candidate.state = 'CONFIRMED_EDITED';
  } else {
    if (proposed) candidate.normalized_value = { ...candidate.normalized_value, fact_key: proposed.key, fact_value: proposed.value };
    candidate.state = 'CONFIRMED';
  }
  candidate.version += 1;
  const asset = { asset_id: store.next('ras'), account_id: account.account_id, character_id: candidate.character_id, type: candidate.type, value: candidate.normalized_value, display_text: candidate.display_text, state: 'ACTIVE', version: 1, index_state: 'PENDING', origin: 'USER_CONFIRMED', source_candidate_id: candidate.candidate_id, created_at: new Date().toISOString() };
  if (!edited && asset.value?.extraction_policy === 'v2') {
    if (!source || asset.value.source_id !== source.message_id ||
        asset.value.source_version !== String(source.source_version ?? source.version ?? 1) ||
        (asset.value.valid_until && !(Date.parse(asset.value.valid_until) > Date.now()))) {
      throw apiError(409, 'MEMORY_REVISION_CHANGED', '提取来源已更新或过期，请重新查看回忆');
    }
    if (asset.value.valid_until) asset.valid_until = asset.value.valid_until;
  }
  if (revisionTarget) {
    asset.type = revisionTarget.type;
    asset.supersedes_asset_id = revisionTarget.asset_id;
    revisionTarget.state = 'SUPERSEDED';
    revisionTarget.fact_conflict = 'RESOLVED_NEW';
    revisionTarget.superseded_by = asset.asset_id;
    invalidateAssetEmbedding(store, revisionTarget.asset_id, 'memory superseded by explicit revision confirmation');
  } else if (targets.length) {
    asset.fact_conflict = 'OPEN';
    for (const previous of targets) previous.fact_conflict = 'OPEN';
  }
  store.assets.set(asset.asset_id, asset);
  // 技术设计 6.3.2/8.5：确认响应返回 index_state=PENDING；异步建索引就绪后变 READY，
  // 未就绪期间该资产仍以确定性词法召回参与上下文（不得丢失召回）。
  enqueueAssetEmbedding({ store, asset });
  return created({ candidate, asset });
}

// Never invoke the model to decide whether a memory can be activated. The
// whitelist and account preference are checked against the current transaction.
function recordAutomaticMemory(store, account, conversation, message) {
  if (!message || message.actor !== 'USER') return null;
  if (message.memory_refused || isMemoryRefusal(message.text)) return { action: 'REJECTED' };
  if (isExplicitResave(message.text)) return { action: 'CONFIRM', candidate: deriveFactCandidate(message.text) };
  const currentAccount = store.account(account.account_id) || account;
  if (!canExtract(currentAccount, message)) return null;
  const decision = decideAutomaticMemory({ text: message.text, enabled: currentAccount.automatic_memory_enabled, assets: [...store.assets.values()], candidates: [...store.candidates.values()], accountId: account.account_id, characterId: conversation.character_id });
  if (isFactBlocked(store, account.account_id, conversation.character_id, message, { allowReview: decision.action === 'CONFIRM' })) return { action: 'REJECTED' };
  if (decision.action === 'NONE' && enqueueAutomaticMemory(store, currentAccount, message) === 'active') return { action: 'QUEUED' };
  if (decision.action !== 'AUTOMATIC') return decision;
  // Explicit user-set style always takes priority; ask rather than overwrite it.
  const explicitStyle = decision.candidate.normalized_value.fact_key === 'communication.response_style' && store.userPreferences.get(`${account.account_id}:${conversation.character_id}`)?.style?.reply_length;
  if (explicitStyle || detectAssetConflicts(store, account.account_id, conversation.character_id, decision.candidate.display_text).length) return { ...decision, action: 'CONFIRM' };
  const source = decision.candidate;
  const asset = { asset_id: store.next('ras'), account_id: account.account_id, character_id: conversation.character_id, type: source.type, value: { fact_key: source.normalized_value.fact_key, fact_value: source.normalized_value.fact_value }, display_text: source.automatic_display_text, state: 'ACTIVE', version: 1, index_state: 'PENDING', origin: 'AUTOMATIC', source_candidate_id: null, automatic_source_message_id: message.message_id, valid_until: source.expires_in_days ? plusDays(source.expires_in_days) : null, created_at: new Date().toISOString() };
  // This turn is the only evidence for this automatic write. A pending
  // duplicate from before opt-in must not be offered as another confirmation.
  for (const item of store.candidates.values()) {
    if (item.account_id !== account.account_id || item.character_id !== conversation.character_id ||
        item.state !== 'CANDIDATE' || !sameFact(item, asset)) continue;
    item.state = 'EXPIRED';
    item.version += 1;
  }
  store.assets.set(asset.asset_id, asset);
  enqueueAssetEmbedding({ store, asset });
  return { action: 'AUTOMATIC', asset };
}

function projectDeletedAsset(account, receipt) {
  const asset = receipt.body?.asset;
  if (asset?.state !== 'DELETED' || !memoryV41.enabled(account.account_id)) return receipt;
  return { ...receipt, body: { ...receipt.body, asset: { ...asset, display_text: '', value: {} } } };
}

function deleteAsset(store, account, path) {
  const asset = ownAsset(store, account.account_id, path.split('/')[4]);
  const result = require('./domain/memory-deletion').deleteMemory({ store, account, scope: 'RELATIONSHIP_ASSET', id: asset.asset_id });
  return projectDeletedAsset(account, ok({ asset, ...result, revocation_epoch: account.revocation_epoch }));
}

// AC-06/PATCH 修订：旧资产转 SUPERSEDED，新版本以新资产 ID 生效并保留来源链；
// 在线召回只返回新版本。不允许原地改写（保留版本历史）。
function reviseAsset(store, account, path, body) {
  authorize(account, 'WRITE_MEMORY', store);
  const asset = ownAsset(store, account.account_id, path.split('/')[4]);
  if (memoryV41.enabled(account.account_id)) {
    v41Controls.verifyReference(store,account,asset,body);
    if (!v41Controls.management(store,asset).can_edit) throw apiError(409,'MEMORY_REVISION_CHANGED','该类型暂不支持直接编辑');
  }
  if (asset.state === 'DELETED') throw apiError(409, 'STATE_TRANSITION_INVALID', '资产已删除，不能修订');
  if (asset.state !== 'ACTIVE' || asset.deleted_at || !withinAssetWindow(asset)) throw apiError(409, 'STATE_TRANSITION_INVALID', '只有有效资产能修订');
  if (body?.expected_version !== asset.version) throw apiError(409, 'VERSION_CONFLICT', '关系资产版本冲突');
  const displayText = requiredText(body?.display_text, 'display_text');
  const eventRevision = require('./domain/memory-v3-events').sameEventRevision(asset, displayText);
  const normalizedValue = eventRevision || normalizedFactValue(displayText);
  const original = normalizeFact(asset);
  const proposed = normalizeFact(eventRevision || displayText);
  const clarifiedObject = original?.key.startsWith('v2:preference:') &&
    proposed?.key.startsWith(original.key + '的') && original.value === proposed.value;
  if (isMemoryRefusal(displayText) || (original && original.key !== proposed?.key && !clarifiedObject)) {
    throw apiError(409, 'MEMORY_REVISION_CHANGED', '修订内容属于另一件事，请单独确认');
  }
  const others = conflictingAssets(store, account.account_id, asset.character_id, proposed).filter((item) => item !== asset);
  if (others.length) throw apiError(409, 'MEMORY_REVISION_CHANGED', '存在其他冲突记录，请重新核对目标');
  asset.state = 'SUPERSEDED';
  asset.fact_conflict = 'RESOLVED_NEW';
  asset.superseded_at = new Date().toISOString();
  const revision = {
    asset_id: store.next('ras'), account_id: account.account_id, character_id: asset.character_id,
    type: asset.type, value: normalizedValue, display_text: displayText, state: 'ACTIVE', version: 1, index_state: 'PENDING', origin: 'USER_CONFIRMED',
    source_candidate_id: asset.source_candidate_id, automatic_source_message_id: asset.automatic_source_message_id || null, supersedes_asset_id: asset.asset_id, superseded_by: null, created_at: new Date().toISOString()
  };
  asset.superseded_by = revision.asset_id;
  if (proposed) for (const item of activeAssets(store, account.account_id)) {
    if (item.character_id === asset.character_id && item.fact_conflict === 'OPEN' && sameFact(item, proposed)) {
      item.fact_conflict = 'RESOLVED_OLD';
      item.version += 1;
      item.index_state = 'PENDING';
      enqueueAssetEmbedding({ store, asset: item });
    }
  }
  store.assets.set(revision.asset_id, revision);
  // 旧版本向量立即失效；新版本进入异步建索引流程。
  invalidateAssetEmbedding(store, asset.asset_id, 'asset superseded by revision');
  enqueueAssetEmbedding({ store, asset: revision });
  return ok({ asset, revision });
}

// 时间线：仍有效的确认资产 + 生活事件投影（六项能力 A1：filter=event 纳入
// life_events，读当前投影状态）；被替代与已删除版本不进入在线时间线。
function timelineEntries(store, accountId, filter,capable) {
  const validFilters = ['all', 'memory', 'commitment', 'boundary', 'event'];
  if (filter && !validFilters.includes(filter)) throw apiError(400, 'VALIDATION_ERROR', `filter 只能是 ${validFilters.join('/')}`);
  const assetEntries = activeAssets(store, accountId)
    .filter(asset=>(capable || asset.automatic_policy_version!=='v4.1') && v41Scope.readableAsset(store,asset))
    .filter((asset) => !filter || filter === 'all' || filter === typeToFilter(asset.type))
    .map((asset) => ({
      entry_type: asset.origin === 'AUTOMATIC' ? 'AUTOMATIC_ASSET' : 'CONFIRMED_ASSET', origin: asset.origin || 'USER_CONFIRMED', asset_id: asset.asset_id, character_id: asset.character_id,
      type: asset.type, filter_group: typeToFilter(asset.type), display_text: asset.display_text,
      version: asset.version, supersedes_asset_id: asset.supersedes_asset_id ?? null, created_at: asset.created_at
    }))
    .filter((entry) => entry.type !== 'life_event'); // 事件投影已单列，避免双记
  const lifeEventEntries = [...(store.lifeEvents?.values() ?? [])]
    .filter((event) => event.account_id === accountId && !event.deleted_at)
    .filter(event=>!v41Scope.dormant(store,accountId) && (!memoryV41.enabled(accountId) || v41Scope.readableAsset(store,store.assets.get(event.current_asset_id))))
    .filter((event) => !filter || filter === 'all' || filter === 'event')
    .map((event) => ({
      entry_type: 'LIFE_EVENT', event_id: event.event_id, character_id: event.character_id,
      ...(memoryV41.enabled(accountId)?{asset_id:event.current_asset_id}:{}),
      domain: event.domain, event_kind: event.event_kind, filter_group: 'event',
      display_text: lifeEventDisplayText(event), title: event.title, status: event.status,
      scheduled_at: event.scheduled_at ?? null, time_precision: event.time_precision,
      version: event.version, created_at: event.created_at,
      // A2：事件卡「提醒我」开关的数据源（FOLLOWUP_DISPATCH 关闭时恒空，
      // 前端渲染为不可开启）。
      followup: followupSummaryForTimeline(store, event),
      // A3：事件卡「查看卡片」入口（卡片身份行不存在时 null——确认路径未产卡
      // 或 ARTIFACT_CARDS 关闭）与事件绑定的计划概要。
      artifact_id: artifactIdForSource(store, event.account_id, 'LIFE_EVENT', event.event_id),
      plan: planSummaryForTimeline(store, event)
    }));
  return [...assetEntries, ...lifeEventEntries]
    .sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
}

// A2：时间线事件条目附带的跟进概要（当前版本是否有生效许可/在途任务）。
function followupSummaryForTimeline(store, event) {
  const activeGrant = [...store.followupGrants.values()].find((grant) =>
    grant.account_id === event.account_id && grant.event_id === event.event_id
    && grant.event_version === event.version && grant.state === 'ACTIVE') ?? null;
  const pendingJob = [...store.followupJobs.values()].find((job) =>
    job.account_id === event.account_id && job.event_id === event.event_id
    && job.event_version === event.version && ['PENDING', 'LEASED', 'READY'].includes(job.state)) ?? null;
  return { enabled: Boolean(activeGrant), followup_kind: activeGrant?.followup_kind ?? null, due_at: pendingJob?.due_at ?? activeGrant?.allowed_from ?? null, job_state: pendingJob?.state ?? null };
}

// A3：一源一卡的 artifact_id 定位（无卡返回 null）与事件绑定计划概要。
function artifactIdForSource(store, accountId, sourceType, sourceId) {
  const card = [...(store.artifactCards?.values() ?? [])].find((item) =>
    item.account_id === accountId && item.source_type === sourceType && item.source_id === sourceId);
  return card ? card.artifact_id : null;
}

function planSummaryForTimeline(store, event) {
  const plan = [...(store.companionPlans?.values() ?? [])].find((item) =>
    item.account_id === event.account_id && item.event_id === event.event_id
    && ['DRAFT', 'ACTIVE', 'PAUSED'].includes(item.state));
  if (!plan) return null;
  return { plan_id: plan.plan_id, state: plan.state, title: plan.title, version: plan.version };
}

function typeToFilter(type) {
  if (type === 'commitment' || type === 'anniversary') return 'commitment';
  if (type === 'boundary') return 'boundary';
  if (type === 'shared_event' || type === 'event') return 'event';
  return 'memory';
}

// AC-06 冲突检测：新候选与同角色 ACTIVE 资产文本 bigram 相似但不相等时标记冲突，
// 由用户在确认时选择有效版本；模型与系统均不得自动覆盖。
function detectAssetConflicts(store, accountId, characterId, candidateText, normalizedValue) {
  const target = String(candidateText ?? '').trim();
  if (!target) return [];
  const proposal = { display_text: target, normalized_value: normalizedValue };
  const replacements = conflictingAssets(store, accountId, characterId, proposal);
  return activeAssets(store, accountId)
    .filter((asset) => asset.character_id === characterId)
    .filter((asset) => {
      const existing = String(asset.display_text ?? '').trim();
      if (!existing || existing === target || sameFact(asset, proposal) || asset.fact_conflict === 'RESOLVED_NEW') return false;
      if (replacements.includes(asset)) return true;
      const key = asset.value?.fact_key;
      if (key && normalizedValue && (key === normalizedValue.fact_key ||
        (Array.isArray(normalizedValue.related_fact_keys) && normalizedValue.related_fact_keys.includes(key)))) {
        return asset.value.fact_value !== normalizedValue.fact_value;
      }
      return bigramJaccard(existing, target) >= 0.5;
    })
    .map((asset) => ({ asset_id: asset.asset_id, version: asset.version, display_text: asset.display_text, similarity: 'similar',
      can_replace: replacements.length === 1 && replacements[0] === asset }));
}

function isNewMemoryCandidate(store, accountId, characterId, candidate) {
  const target = String(candidate.display_text ?? '').trim();
  if (!target || isMemoryRefusal(target)) return false;
  if (!isExplicitResave(target) && isFactBlocked(store, accountId, characterId, candidate, { allowReview: candidate.type === 'PREFERENCE' })) return false;
  const matches = (item) => item.character_id === characterId && (String(item.display_text ?? '').trim() === target || sameFact(item, candidate));
  return ![...store.candidates.values()].some((item) => item.account_id === accountId && item.state === 'CANDIDATE' && !candidateExpired(item) && matches(item))
    && !activeAssets(store, accountId).some(matches);
}

function textBigrams(text) {
  if (typeof text !== 'string') return new Set();
  const normalized = text.replace(/[\s，。！？、,.!?~～]/g, '');
  const set = new Set();
  for (let index = 0; index < normalized.length - 1; index += 1) set.add(normalized.slice(index, index + 2));
  return set;
}

function bigramJaccard(a, b) {
  return bigramSetJaccard(textBigrams(a), textBigrams(b));
}

function bigramSetJaccard(left, right) {
  if (left.size === 0 || right.size === 0) return 0;
  let intersection = 0;
  for (const gram of left) if (right.has(gram)) intersection += 1;
  return intersection / (left.size + right.size - intersection);
}

function executeRoomMessage(context, account, roomId, body) {
  const store = context.store;
  const safety = require('./domain/room-safety').applyRoomSafety({store,accountId:account.account_id,roomId},{text:body?.text});
  if (safety) return ok({safety,room:structuredClone(store.companionRooms.get(roomId))});
  authorize(account,'SEND_MESSAGE',store);
  const result = acceptRoomInput(store, {accountId:account.account_id,roomId,clientActionId:body?.client_message_id,text:body?.text,mode:body?.mode,mentionedIds:body?.mentioned_character_ids});
  scheduleInteraction(context,'room',{accountId:account.account_id,roomId,turnId:result.turn.turn_id});
  return accepted({message_id:result.message.message_id,turn_id:result.turn.turn_id,epoch:result.turn.epoch,message:result.message});
}

async function requireEmailTextAccess(store, accountId) {
  const grant = await store.client.query("SELECT 1 FROM companion_feature_access WHERE account_id=$1 AND feature='text' AND notice_version IN ('bailian-tencent-v1','bailian-kimi-tencent-v2') AND enabled", [accountId]);
  if (!grant.rowCount) throw apiError(403, 'FEATURE_NOT_ENABLED', '请先开启文字功能。');
}

function activitiesAvailableForAccount(context, account) {
  if (process.env.QIYU_ACTIVITIES !== 'enabled') return false;
  if (context.emailAuthenticated) return Boolean(context.publicRequestPolicy && context.emailActivityContent);
  return !context.trialAuthEnabled && ['acct_dev_alice','acct_dev_bob','00000000-0000-7000-8000-0000000000a1','00000000-0000-7000-8000-0000000000b2'].includes(account.account_id);
}

function roomMediaReady(context) {
  return ['asrTranscriber','generator','moderator','ttsGenerator','voiceResolver'].every(key => typeof context.roomMediaDeps?.[key] === 'function');
}

function roomCallsAvailable(context, accountId) {
  if (process.env.QIYU_ROOM_CALLS !== 'enabled') return false;
  if (context.emailAuthenticated) return roomAvailableForAccount(context,{account_id:accountId}) && roomMediaReady(context);
  return !context.trialAuthEnabled && ['acct_dev_alice','acct_dev_bob','00000000-0000-7000-8000-0000000000a1','00000000-0000-7000-8000-0000000000b2'].includes(accountId);
}

function roomAvailableForAccount(context, account) {
  if (process.env.QIYU_ROOMS !== 'enabled') return false;
  if (context.emailAuthenticated) return Boolean(context.publicRequestPolicy && context.emailRoomInputHandler && context.interactionRuntime.capabilities.room);
  return !context.trialAuthEnabled && ['acct_dev_alice','acct_dev_bob','00000000-0000-7000-8000-0000000000a1','00000000-0000-7000-8000-0000000000b2'].includes(account.account_id);
}

function journalAvailableForAccount(context, account) {
  if (process.env.QIYU_JOURNAL !== 'enabled') return false;
  if (context.emailAuthenticated) return Boolean(context.publicRequestPolicy && context.interactionRuntime.capabilities.journal);
  return !context.trialAuthEnabled && ['acct_dev_alice','acct_dev_bob','00000000-0000-7000-8000-0000000000a1','00000000-0000-7000-8000-0000000000b2'].includes(account.account_id);
}

function scheduleInteraction(context, kind, options) {
  const schedule = () => { context.interactionRuntime.schedule(kind, options); };
  if (context.store.onCommit) context.store.onCommit(schedule);
  else schedule();
}

function currentActivityJob(store,activity) {
  if (activity?.type !== 'CHAIN') return null;
  const job=[...store.companionJobs.values()].find(item => item.account_id===activity.account_id && item.kind==='CHAIN_GENERATE' && item.activity_id===activity.activity_id && item.round===activity.checkpoint_json.round);
  return job ? publicChainJob(job) : null;
}

function roomEventOptions(params,lastEventId) {
  const afterSeq=Number(params.get('after_seq') ?? lastEventId ?? 0),limit=Number(params.get('limit') ?? 50);
  if (!Number.isSafeInteger(afterSeq)||afterSeq<0||!Number.isInteger(limit)||limit<1||limit>100) throw apiError(400,'VALIDATION_ERROR','事件游标不正确');
  return {afterSeq,limit};
}

function roomListOptions(params) {
  const limit = Number(params.get('limit') ?? 20), before = params.get('cursor') || null;
  if (!Number.isInteger(limit) || limit < 1 || limit > 50 || (before && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(before))) throw apiError(400, 'VALIDATION_ERROR', '房间分页参数不正确');
  return { limit, before };
}

function activityMessagePage(params) {
  const afterSeq = Number(params.get('after_seq') ?? 0), limit = Number(params.get('limit') ?? 50);
  if (!Number.isSafeInteger(afterSeq) || afterSeq < 0 || !Number.isInteger(limit) || limit < 1 || limit > 50) throw apiError(400, 'VALIDATION_ERROR', '分页参数不正确');
  return {afterSeq,limit};
}

function journalRecoveryOptions(params) {
  const characterId=params.get('character_id'),roomId=params.get('room_id'),activityId=params.get('activity_id');
  const valid=id=>typeof id==='string'&&id.length>0&&id.length<=128;
  if(Boolean(characterId)===Boolean(roomId)||!valid(characterId||roomId)||(activityId&&(!characterId||!valid(activityId))))throw apiError(400,'VALIDATION_ERROR','手记范围无效');
  return {ownerId:roomId||characterId,activityId:activityId||null,domain:roomId?'ROOM_REAL':activityId?'FICTION':'PRIVATE_REAL'};
}

function publicCompanionJob(store, accountId, jobId) {
  const job = store.companionJobs.get(jobId);
  if (!job || job.account_id !== accountId) throw apiError(404, 'RESOURCE_NOT_FOUND', '任务不存在');
  return job.kind === 'CHAIN_GENERATE' ? publicChainJob(job) : getJournalJob(store, { accountId, jobId });
}

function relationshipProfileExport(store, account) {
  const roleData=require('./role-creation/context').state(store,account.account_id);
  const conversations = [...store.conversations.values()].filter((item) => item.account_id === account.account_id && item.status !== 'DELETED');
  const conversationIds = new Set(conversations.map((item) => item.conversation_id));
  return {
    format: 'qiyu-relationship-profile-json-v1', generated_at: new Date().toISOString(), account_id: account.account_id,
    ...(roleData?{role_creation:require('./persistence/postgres-role-creation').exportRoleCreation(roleData,account.account_id)}:{}),
    // AIGC 声明（P1-7）：actor=ASSISTANT 的 messages 由 AI 生成；逐条消息仍带
    // ai_generated/provider/model_version，下载的音频/图片文件内嵌隐式标识。
    aigc_disclosure: { notice: '本档案中 actor=ASSISTANT 的消息与关联媒体由人工智能生成', ai_message_marker: 'ai_generated', audio_implicit_label: AIGC_MARK_VERSION_AUDIO, image_implicit_label: AIGC_MARK_VERSION_IMAGE },
    characters: [...store.characters.values()].filter((item) => item.account_id === account.account_id).map(({ character_id, name, status, version }) => ({ character_id, name, status, version })),
    relationship_assets: activeAssets(store,account.account_id)
      .filter(row=>row.automatic_policy_version!=='v4.1' || (memoryV41.enabled(account.account_id) && v41Scope.eligibleTyped(store,row)))
      .map(row=>v41Controls.exportAsset(store,row)),
    conversations: conversations.map(({ conversation_id, character_id, created_at }) => ({ conversation_id, character_id, created_at })),
    messages: [...store.messages.values()].filter((item) => conversationIds.has(item.conversation_id)).map(item=>require('./domain/shared-history-projection').sharedHistoryProjection(store,account.account_id,item)).map(({ message_id, conversation_id, actor, text, ai_generated, provider, model_version, created_at }) => ({ message_id, conversation_id, actor, text, ai_generated, provider: provider || null, model_version: model_version || null, created_at: created_at || null })),
    // A1/A2 补欠账 + A3 数据域（§6.3 删除矩阵导出面）：事件、跟进许可与
    // 任务、计划（含步骤）、卡片身份、审批状态（无参数正文）。
    life_events: [...(store.lifeEvents?.values() ?? [])].filter((item) => item.account_id === account.account_id && !item.deleted_at).map(publicLifeEvent),
    followups: {
      grants: [...(store.followupGrants?.values() ?? [])].filter((item) => item.account_id === account.account_id).map(publicFollowupGrant),
      jobs: [...(store.followupJobs?.values() ?? [])].filter((item) => item.account_id === account.account_id).map(publicFollowupJob)
    },
    companion_plans: [...(store.companionPlans?.values() ?? [])].filter((item) => item.account_id === account.account_id)
      .map((plan) => publicPlan(plan, planSteps(store, plan.plan_id))),
    artifact_cards: [...(store.artifactCards?.values() ?? [])].filter((item) => item.account_id === account.account_id).map(publicArtifactCard),
    action_requests: [...(store.actionRequests?.values() ?? [])].filter((item) => item.account_id === account.account_id).map(publicActionRequest),
    activities: [...store.companionActivities.values()].filter(item => item.account_id === account.account_id).map(publicActivity),
    journal_entries: [...store.companionJournalEntries.values()].filter(item => item.account_id === account.account_id && item.state !== 'DELETED').map(item =>
      readJournal(store, { accountId: account.account_id, entryId: item.entry_id, sourceResolver: journalSourceResolver(store, { accountId: account.account_id, characterId: item.character_id, roomId:item.room_id, domain: item.domain }) })),
    companion_jobs: [...store.companionJobs.values()].filter(item => item.account_id === account.account_id).map(item => publicCompanionJob(store, account.account_id, item.job_id)),
    room_summaries: require('./domain/room-summary').roomSummaryMetadata(store,account.account_id),
    rooms: [...store.companionRooms.values()].filter(item => item.account_id === account.account_id).map(({ room_id, participant_ids, domain, state, epoch, version }) => ({ room_id, participant_ids, domain, state, epoch, version })),
    room_messages: [...store.companionRoomMessages.values()].filter(item => item.account_id === account.account_id && item.domain === 'ROOM_REAL' && item.state === 'COMMITTED' && !item.deleted_at && !item.revoked_at).map(item=>require('./domain/shared-history-projection').sharedHistoryProjection(store,account.account_id,item)).map(({ message_id, room_id, domain, seq, actor, speaker_character_id, text }) => ({ message_id, room_id, domain, seq, actor, speaker_character_id, text }))
  };
}

function setRawInteractionRetention(store, account, body) {
  const days = body?.retention_days;
  if (![30, 90].includes(days)) throw apiError(400, 'VALIDATION_ERROR', 'retention_days 只能为 30 或 90');
  account.raw_interaction_retention_days = days;
  const roleData=require('./role-creation/context').state(store,account.account_id);
  if(roleData && !store.client) require('./persistence/postgres-role-creation').purgeRoleCreation(roleData,{accountId:account.account_id,retentionDays:days});
  const result = applyRawInteractionRetention(store, account);
  return ok({ raw_interaction_retention_days: days, retention_applied: result });
}

function getDeletionJob(store, account, path) {
  const id = path.split('/')[4];
  const latest = id === 'latest-memory';
  const job = latest ? [...store.deletionJobs.values()].filter(j => j.account_id === account.account_id &&
    ['RELATIONSHIP_ASSET','LIFE_EVENT','CONVERSATION'].includes(j.scope))
    // The account's revocation sequence survives equal or regressing wall times.
    .sort((a,b) => (b.revocation_epoch ?? 0) - (a.revocation_epoch ?? 0) ||
      Date.parse(b.online_disabled_at || b.created_at) - Date.parse(a.online_disabled_at || a.created_at))[0]
    : store.deletionJobs.get(id);
  if (latest && !job) return ok({deletion_job:null, deletion_receipt:null});
  if (!job || job.account_id !== account.account_id) throw apiError(404, 'RESOURCE_NOT_FOUND', '删除任务不存在');
  // 删除回执（PRD 7.0/AC-15）：用户可见的逐目标清理状态；FAILED 目标如实展示。
  const receipt = deletionReceipt(store, job);
  return ok({ deletion_job: receipt.progress_verified ? job : { ...job, state: receipt.state,
    physical_cleanup_state: receipt.physical_cleanup_state, note: '清理进度待核实。' }, deletion_receipt: receipt });
}

// ---- 紧急联系人（AC-19）：最小字段 + 独立用途告知；仅用于法规与生命/重大财产安全响应。----
const EMERGENCY_CONTACT_CONSENT_VERSION = 'emergency_contact_purpose_1.0';

function getEmergencyContact(account) {
  return ok({ emergency_contact: publicEmergencyContact(account), consent_version: EMERGENCY_CONTACT_CONSENT_VERSION, purpose: '仅用于法律要求与生命健康或重大财产安全响应，不用于增长、推荐或营销。' });
}

function putEmergencyContact(account, body) {
  if (body?.consent_independent_purpose !== true) throw apiError(400, 'VALIDATION_ERROR', '必须确认联系人独立用途告知');
  const contact = {
    contact_name: requiredText(body?.contact_name, 'contact_name'),
    relationship: requiredText(body?.relationship, 'relationship'),
    phone: requiredPhone(body?.phone),
    consent_version: EMERGENCY_CONTACT_CONSENT_VERSION,
    updated_at: new Date().toISOString()
  };
  if (contact.contact_name.length > 80 || contact.relationship.length > 40) throw apiError(400, 'VALIDATION_ERROR', '联系人姓名或关系字段过长');
  account.emergency_contact = contact;
  return ok({ emergency_contact: publicEmergencyContact(account) });
}

function deleteEmergencyContact(account) {
  account.emergency_contact = null;
  return ok({ emergency_contact: null, note: '联系人已删除；法定安全案件进行中的留存按适用法律处理。' });
}

function publicEmergencyContact(account) {
  const contact = account.emergency_contact;
  if (!contact) return null;
  return { contact_name: contact.contact_name, relationship: contact.relationship, phone_masked: maskPhone(contact.phone), consent_version: contact.consent_version, updated_at: contact.updated_at };
}

function requiredPhone(value) {
  if (typeof value !== 'string') throw apiError(400, 'VALIDATION_ERROR', 'phone 必填');
  const trimmed = value.trim();
  if (!/^\+?[0-9]{5,20}$/.test(trimmed)) throw apiError(400, 'VALIDATION_ERROR', 'phone 格式不合法');
  return trimmed;
}

function maskPhone(phone) {
  if (phone.length <= 4) return '****';
  return `${phone.slice(0, 3)}****${phone.slice(-2)}`;
}

// ---- 连续使用时长提醒（SAFE-03）：服务端依据心跳计算，模型与客户端不可关闭或伪造。----
const HEARTBEAT_GAP_RESET_MS = 5 * 60 * 1000;
const CONTINUOUS_USE_REMIND_MINUTES = 120;

function heartbeat(account) {
  const now = Date.now();
  const activity = account.interaction_activity || { first_heartbeat_at: null, last_heartbeat_at: null, last_reminder_at: null };
  const gap = activity.last_heartbeat_at ? now - activity.last_heartbeat_at : null;
  if (!activity.first_heartbeat_at || gap === null || gap > HEARTBEAT_GAP_RESET_MS) {
    activity.first_heartbeat_at = now;
    activity.last_reminder_at = null;
  }
  activity.last_heartbeat_at = now;
  account.interaction_activity = activity;
  const continuousMinutes = Math.floor((now - activity.first_heartbeat_at) / 60000);
  const sinceReminder = activity.last_reminder_at ? now - activity.last_reminder_at : Infinity;
  const reminderDue = continuousMinutes >= CONTINUOUS_USE_REMIND_MINUTES && sinceReminder >= CONTINUOUS_USE_REMIND_MINUTES * 60000;
  if (reminderDue) activity.last_reminder_at = now;
  return ok({
    continuous_use_minutes: continuousMinutes,
    reminder: reminderDue ? { type: 'CONTINUOUS_USE', notice_version: 'use_1.0', blocking: false, text: '你已连续使用超过 2 小时。建议休息一下；此提醒不可由角色关闭。' } : null,
    policy: { remind_every_minutes: CONTINUOUS_USE_REMIND_MINUTES, computed_by: 'server-heartbeat' }
  });
}

// ---- 举报 / 投诉 / 申诉（技术设计 8.9）：默认不附带完整私聊。----
const COMPLAINT_KINDS = new Set(['REPORT_CONTENT', 'SERVICE_COMPLAINT', 'APPEAL']);

function createComplaint(store, account, body) {
  const kind = body?.kind;
  if (!COMPLAINT_KINDS.has(kind)) throw apiError(400, 'VALIDATION_ERROR', 'kind 只能是 REPORT_CONTENT / SERVICE_COMPLAINT / APPEAL');
  const description = requiredText(body?.description, 'description');
  if (description.length > 2000) throw apiError(400, 'VALIDATION_ERROR', 'description 超过 2000 字');
  const targetResourceId = body?.target_resource_id === undefined || body?.target_resource_id === null ? null : String(body.target_resource_id).slice(0, 128);
  if (!targetResourceId && kind === 'REPORT_CONTENT') throw apiError(400, 'VALIDATION_ERROR', '举报内容必须提供 target_resource_id');
  const complaint = {
    complaint_id: store.next('cpl'), account_id: account.account_id, kind,
    target_resource_id: targetResourceId, description, state: 'SUBMITTED',
    resolution_note: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString()
  };
  store.complaints.set(complaint.complaint_id, complaint);
  return created({ complaint: publicComplaint(complaint) });
}

function getComplaint(store, account, path) {
  const complaint = store.complaints.get(path.split('/')[4]);
  if (!complaint || complaint.account_id !== account.account_id) throw apiError(404, 'RESOURCE_NOT_FOUND', '投诉不存在');
  return ok({ complaint: publicComplaint(complaint) });
}

function publicComplaint(complaint) {
  return { complaint_id: complaint.complaint_id, kind: complaint.kind, target_resource_id: complaint.target_resource_id, description: complaint.description, state: complaint.state, resolution_note: complaint.resolution_note, created_at: complaint.created_at, updated_at: complaint.updated_at };
}

// ---- 订阅入口（技术设计 8.7 开发子集）：目录只读、开发模拟渠道、验签回调、幂等发放。----
const CHECKOUT_DISCLOSURE_VERSION = 'checkout_disclosure_1.0';
const DEVELOPMENT_PAYMENT_CHANNEL = 'DEVELOPMENT_SIMULATED';

function lifecycleFor(store) {
  return new SubscriptionLifecycle({
    subscriptions: store.subscriptions, orders: store.subscriptionOrders, events: store.paymentEvents,
    quarantinedEvents: store.paymentEventQuarantines, transactionOwners: store.paymentTransactionOwners
  });
}

function findPlan(sku) { return SUBSCRIPTION_CATALOG.plans.find((plan) => plan.sku === sku); }

// PRD 1.6: the complete-experience trial is seven days, has no automatic
// charge, and is available only once. It is deliberately separate from the
// payment lifecycle: there is no fabricated order, provider event, or payment
// credential to later mistake for a real transaction.
function startTrial(store, account, now = new Date()) {
  authorize(account, 'START_TRIAL', store);
  const priorTrial = [...store.subscriptions.values()].find((item) => item.account_id === account.account_id && item.channel === DEVELOPMENT_TRIAL_CHANNEL);
  if (priorTrial) throw apiError(409, 'TRIAL_ALREADY_CLAIMED', '每个账户只能领取一次 7 天完整体验档');
  if (store.cnMonth && !store.cnMonth.trialEligible) throw apiError(409, 'TRIAL_UNAVAILABLE', '当前已有有效权益，暂不能领取体验');
  const periodStart = now.toISOString();
  const periodEnd = new Date(now.getTime() + TRIAL_PRODUCT.duration_days * 86400000).toISOString();
  const subscription = {
    subscription_id: store.next('sub'), account_id: account.account_id, sku: TRIAL_PRODUCT.sku,
    channel: DEVELOPMENT_TRIAL_CHANNEL, state: 'TRIAL', auto_renew: false,
    disclosure_version: TRIAL_DISCLOSURE_VERSION, period_start: periodStart, period_end: periodEnd,
    grace_period_end: null, refund_status: 'NONE', transaction_ref_hash: null, created_at: periodStart, updated_at: periodStart
  };
  store.subscriptions.set(subscription.subscription_id, subscription);
  const mediaService = new MediaEntitlementService({ store });
  const grant = mediaService.grantSubscriptionCycle({ subscription, product: TRIAL_PRODUCT, sourceEventId: `trial-${subscription.subscription_id}` });
  return created({ subscription, entitlement_id: grant.entitlement_id, note: '7 天完整体验已开始：不自动扣费；到期后文字、人格、关系资产、导出与删除仍可用。' });
}

function expireTrials(store, account, now = new Date()) {
  for (const subscription of store.subscriptions.values()) {
    if (subscription.account_id !== account.account_id || subscription.state !== 'TRIAL' || !validTimestamp(subscription.period_end) || new Date(subscription.period_end) > now) continue;
    store.subscriptions.set(subscription.subscription_id, Object.freeze({ ...subscription, state: 'EXPIRED', updated_at: now.toISOString() }));
  }
}

function validTimestamp(value) { return typeof value === 'string' && !Number.isNaN(Date.parse(value)); }

function createCheckoutSession(store, account, body) {
  const plan = findPlan(body?.sku);
  if (!plan) throw apiError(400, 'VALIDATION_ERROR', 'sku 不在服务端目录中');
  const autoRenew = body?.auto_renew === true;
  const lifecycle = lifecycleFor(store);
  const orderId = store.next('ord');
  const subscriptionId = store.next('sub');
  try {
    const { subscription, order } = lifecycle.createCheckout({
      orderId, subscriptionId, accountId: account.account_id,
      product: { sku: plan.sku, price_fen: plan.price_fen, currency: SUBSCRIPTION_CATALOG.currency },
      channel: DEVELOPMENT_PAYMENT_CHANNEL, autoRenew, disclosureVersion: CHECKOUT_DISCLOSURE_VERSION
    });
    if (isUuid(body?.development_exposure_id) && ['development', 'test'].includes(process.env.NODE_ENV)) {
      store.subscriptionOrders.set(order.order_id, { ...order, development_exposure_id: body.development_exposure_id });
    }
    // 开发模拟渠道：服务端在 checkout 时生成一份已签名 PURCHASE_SUCCEEDED 回调载荷并返回给
    // 本地前端执行。签名密钥不出服务器；回调端点仍按 HMAC 验签（防伪造其他事件）。
    // 生产模式该通道必须被生产门禁禁用。
    const now = new Date();
    const periodStart = now.toISOString();
    const periodEnd = new Date(now.getTime() + (plan.billing_cycle === 'QUARTER' ? 92 : 31) * 86400000).toISOString();
    const callbackPayload = {
      provider_event_id: `evt_${subscriptionId}`, type: 'PURCHASE_SUCCEEDED', account_id: account.account_id,
      subscription_id: subscriptionId, transaction_ref: `txn_${orderId}`, sku: plan.sku,
      effective_at: now.toISOString(), period_start: periodStart, period_end: periodEnd, verified: true
    };
    return created({
      checkout: {
        order_id: order.order_id, subscription_id: subscription.subscription_id, sku: plan.sku,
        amount_fen: order.amount_fen, currency: order.currency, auto_renew: order.auto_renew,
        state: order.state, disclosure_version: order.disclosure_version,
        price_transparency: { auto_renew_default: false, cancellation_note: '到期后文字、人格、关系资产、导出与删除仍可用；不因不付费制造关系惩罚。' }
      },
      development_payment: {
        channel: DEVELOPMENT_PAYMENT_CHANNEL,
        callback_path: '/api/v1/callbacks/payments/development-simulated',
        callback_body: callbackPayload,
        signature: developmentPaymentSignature(callbackPayload),
        note: '仅本地开发模拟渠道：真实支付宝/微信支付必须接入商户、验签回调后才能启用。'
      }
    });
  } catch (error) {
    throw subscriptionApiError(error);
  }
}

function developmentPaymentSignature(payload) {
  return createHmac('sha256', process.env.QIYU_DEV_PAYMENT_SECRET || DEVELOPMENT_PAYMENT_FALLBACK_SECRET).update(JSON.stringify(payload)).digest('hex');
}

function developmentPaymentCallback(store, req, body, requestId) {
  if (!hasValidDevelopmentPaymentSignature(req, body)) {
    throw apiError(401, 'PAYMENT_SIGNATURE_INVALID', '支付回调验签失败');
  }
  const lifecycle = lifecycleFor(store);
  const event = {
    providerEventId: body?.provider_event_id, type: body?.type, accountId: body?.account_id,
    subscriptionId: body?.subscription_id, transactionRef: body?.transaction_ref, sku: body?.sku,
    effectiveAt: body?.effective_at, periodStart: body?.period_start, periodEnd: body?.period_end,
    gracePeriodEnd: body?.grace_period_end, refundReference: body?.refund_ref,
    refundAmountFen: body?.refund_amount_fen, refundCurrency: body?.refund_currency, verified: true
  };
  let result;
  try {
    result = lifecycle.applyVerifiedEvent(event);
  } catch (error) {
    throw subscriptionApiError(error);
  }
  if (result.outcome === 'APPLIED' && result.entitlement_grant) {
    const mediaService = new MediaEntitlementService({ store });
    const subscription = result.subscription;
    const plan = findPlan(subscription.sku);
    try {
      mediaService.grantSubscriptionCycle({ subscription, product: plan, sourceEventId: event.providerEventId });
    } catch (error) {
      throw subscriptionApiError(error);
    }
  }
  return ok({ outcome: result.outcome, reason: result.reason || null, subscription_id: event.subscriptionId, request_id: requestId });
}

function verifiedDevelopmentCallbackAccountId(req, url, body, store) {
  if (req.method !== 'POST' || url.pathname !== '/api/v1/callbacks/payments/development-simulated') return null;
  if (!hasValidDevelopmentPaymentSignature(req, body)) return null;
  const accountId = body?.account_id;
  // This path is only used by the Postgres request store. Checkout puts the
  // scoped UUID into the signed body, so no unauthenticated caller can choose
  // a transaction scope before the HMAC is verified.
  return typeof store.resolveAccountId === 'function' && isUuid(accountId) ? accountId : null;
}

function hasValidDevelopmentPaymentSignature(req, body) {
  const supplied = req.headers['x-qiyu-payment-signature'];
  const expected = developmentPaymentSignature(body);
  if (typeof supplied !== 'string' || supplied.length !== expected.length || !/^[a-f0-9]{64}$/i.test(supplied)) return false;
  return timingSafeEqual(Buffer.from(supplied, 'utf8'), Buffer.from(expected, 'utf8'));
}

function currentSubscription(store, account) {
  const subscriptions = [...store.subscriptions.values()].filter((item) => item.account_id === account.account_id);
  const latest = (items) => items.sort((a, b) => (a.created_at < b.created_at ? 1 : -1))[0] ?? null;
  const trial = latest(subscriptions.filter((item) => item.channel === DEVELOPMENT_TRIAL_CHANNEL));
  const paid = latest(subscriptions.filter((item) => item.channel !== DEVELOPMENT_TRIAL_CHANNEL &&
    ((item.sku !== 'CN_MONTH_30' && item.channel !== 'MANUAL_OFFLINE_PAYMENT') ||
      Date.parse(item.period_start)<=Date.now() && Date.parse(item.period_end)>Date.now()) &&
    ['ACTIVE', 'BILLING_RETRY', 'GRACE_PERIOD', 'CANCEL_AT_PERIOD_END'].includes(item.state)));
  const subscription = paid || (trial?.state === 'TRIAL' ? trial : null);
  const trialView = publicTrial(trial);
  if (store.cnMonth && !store.cnMonth.trialEligible) trialView.eligible = false;
  return ok({ subscription, trial: trialView, trial_product: TRIAL_PRODUCT, catalog_policy: store.cnMonth ? 'CN_MONTH_MANUAL' : SUBSCRIPTION_CATALOG.policy });
}

function publicTrial(trial, now = new Date()) {
  if (!trial) return { state: 'NOT_STARTED', eligible: true, phase: 'NOT_STARTED' };
  if (trial.state !== 'TRIAL') return { ...trial, phase: 'EXPIRED', eligible: false };
  const ending = validTimestamp(trial.period_end) && Date.parse(trial.period_end) - now.getTime() <= 86400000;
  return { ...trial, phase: ending ? 'ENDING' : 'ACTIVE', eligible: false };
}

function cancelRenewal(store, account, path) {
  const subscription = store.subscriptions.get(path.split('/')[4]);
  if (!subscription || subscription.account_id !== account.account_id) throw apiError(404, 'RESOURCE_NOT_FOUND', '订阅不存在');
  if (!['ACTIVE', 'BILLING_RETRY', 'GRACE_PERIOD'].includes(subscription.state)) {
    throw apiError(409, 'STATE_TRANSITION_INVALID', '当前订阅状态不能取消续费');
  }
  const next = Object.freeze({ ...subscription, state: 'CANCEL_AT_PERIOD_END', auto_renew: false, updated_at: new Date().toISOString() });
  store.subscriptions.set(subscription.subscription_id, next);
  return ok({ subscription: next, note: '已关闭自动续费；当期权益保留至周期结束，到期后数据权利不受影响。' });
}

function entitlementsView(store, account, mediaService) {
  // 查询是只读操作：未注入服务时按当前请求 store 动态构造，避免权益已入账却查不到。
  const service = mediaService && typeof mediaService.entitlementBalances === 'function'
    ? mediaService
    : withUnlimitedTrialVoice(store, new MediaEntitlementService({ store }));
  return ok({ entitlements: service.entitlementBalances(account.account_id), text_fair_use: currentDailyChatUsage(store, account.account_id) });
}

const VOICE_CAPABILITIES = new Set(['SYNTHESIZE_TTS', 'TRANSCRIBE_ASR']);

const {hasActiveUnlimitedVoiceTrial} = require('./domain/active-voice-trial');

// 有效试用期内语音不受额度限制，但仍保留既有账本数据用于审计展示；图片和正式
// 订阅完全委托给原服务。一次请求中记录免计量 job，避免任务跨越到期瞬间时
// COMMIT 被错误转交给账本（该 job 从未创建过 RESERVE 记录）。
function withUnlimitedTrialVoice(store, service, closedTrial = false) {
  if (!service || typeof service.entitlementBalances !== 'function') return service;
  const unmeteredJobs = new Set();
  const jobKey = ({ accountId, jobId, capability }) => `${accountId}:${jobId}:${capability}`;
  const bypass = (input) => closedTrial || (VOICE_CAPABILITIES.has(input.capability) && hasActiveUnlimitedVoiceTrial(store, input.accountId));
  return {
    entitlementBalances(accountId, now) {
      const balances = service.entitlementBalances(accountId, now);
      if (closedTrial) return balances.map((item) => ({ ...item, quota_policy: 'CLOSED_TRIAL_FULL_ACCESS', resets_at: null }));
      if (!hasActiveUnlimitedVoiceTrial(store, accountId, now)) return balances;
      return balances.map((item) => VOICE_CAPABILITIES.has(item.capability)
        ? { ...item, quota_policy: 'UNLIMITED_DURING_TRIAL' }
        : item);
    },
    reserve(input) {
      if (!bypass(input)) return service.reserve(input);
      unmeteredJobs.add(jobKey(input));
      return { action: 'UNMETERED_TRIAL', entitlement_id: null, quantity: input.quantity };
    },
    commit(input) {
      const key = jobKey(input);
      if (unmeteredJobs.delete(key)) return { action: 'UNMETERED_TRIAL', entitlement_id: null, quantity: input.quantity };
      return service.commit(input);
    },
    release(input) {
      const key = jobKey(input);
      if (unmeteredJobs.delete(key)) return { action: 'UNMETERED_TRIAL', entitlement_id: null, quantity: input.quantity ?? 0 };
      return service.release(input);
    },
    reserveImage(input) { return closedTrial ? this.reserve({ ...input, capability: 'IMAGE_GENERATION', quantity: 1 }) : service.reserveImage(input); },
    commitImage(input) { return closedTrial && !store.mediaJobs.get(input.jobId)?.entitlement_id ? { action: 'UNMETERED_TRIAL' } : service.commitImage(input); },
    releaseImage(input) { return service.releaseImage(input); }
  };
}

function subscriptionApiError(error) {
  const status = error.code === 'VALIDATION_ERROR' || error.code === 'SUBSCRIPTION_PRODUCT_INVALID' ? 400
    : error.code === 'SUBSCRIPTION_ALREADY_EXISTS' || error.code === 'PAYMENT_EVENT_REPLAY_CONFLICT' ? 409
    : error.code === 'ENTITLEMENT_QUOTA_EXCEEDED' ? 429
    : error.code === 'PAYMENT_EVENT_UNVERIFIED' ? 401
    : 502;
  return apiError(status, error.code || 'SUBSCRIPTION_ERROR', error.message);
}

// ---- 主动消息（PRD 3.7 / 技术设计 8.8）：规则引擎决定是否发送，模型只填模板槽。----
const PROACTIVE_EVENT_TYPES = new Set(['SUBSCRIBED_MORNING', 'SUBSCRIBED_EVENING', 'CONFIRMED_ANNIVERSARY', 'CONFIRMED_BIRTHDAY', 'CONFIRMED_APPOINTMENT', 'CONFIRMED_REALITY_ACTION']);

function getProactivePreferences(account) {
  return ok({ preferences: publicProactivePreferences(account), policy: { max_normal_per_day: 1, paid_does_not_raise: true, rule_engine: 'deterministic' } });
}

function putProactivePreferences(account, body) {
  const current = account.proactive_preferences || { enabled: true, quiet_start_hour: 23, quiet_end_hour: 8, timezone_offset_minutes: 0 };
  const enabled = body?.enabled === undefined ? current.enabled : body.enabled === true;
  const quietStart = body?.quiet_start_hour === undefined ? current.quiet_start_hour : body.quiet_start_hour;
  const quietEnd = body?.quiet_end_hour === undefined ? current.quiet_end_hour : body.quiet_end_hour;
  const timezone = body?.timezone_offset_minutes === undefined ? current.timezone_offset_minutes : body.timezone_offset_minutes;
  if (!Number.isInteger(quietStart) || !Number.isInteger(quietEnd) || quietStart < 0 || quietStart > 23 || quietEnd < 0 || quietEnd > 23 || quietStart === quietEnd) {
    throw apiError(400, 'VALIDATION_ERROR', '静默时段小时必须为 0-23 且起止不同');
  }
  if (!Number.isInteger(timezone) || timezone < -720 || timezone > 840) throw apiError(400, 'VALIDATION_ERROR', '时区偏移不合法');
  account.proactive_preferences = { enabled, quiet_start_hour: quietStart, quiet_end_hour: quietEnd, timezone_offset_minutes: timezone };
  if (body?.timezone_offset_minutes !== undefined || current.timezone_offset_confirmed === true) {
    account.proactive_preferences.timezone_offset_confirmed = true;
  }
  return ok({ preferences: publicProactivePreferences(account) });
}

function publicProactivePreferences(account) {
  const preferences = account.proactive_preferences || {};
  return { enabled: preferences.enabled === true, quiet_start_hour: preferences.quiet_start_hour ?? 23, quiet_end_hour: preferences.quiet_end_hour ?? 8, timezone_offset_minutes: preferences.timezone_offset_minutes ?? 0 };
}

function createProactiveEvent(store, account, body) {
  const type = body?.type;
  if (!PROACTIVE_EVENT_TYPES.has(type)) throw apiError(400, 'VALIDATION_ERROR', 'type 不支持');
  const title = requiredText(body?.title, 'title');
  if (title.length > 80) throw apiError(400, 'VALIDATION_ERROR', 'title 超过 80 字');
  const hasActive = [...store.characters.values()].some(item => item.account_id === account.account_id && item.status === 'ACTIVE' && !item.deleted_at);
  const character = body?.character_id !== undefined || hasActive
    ? resolveCharacterScope(store, account.account_id, { characterId: body?.character_id }).character : null;
  const event = {
    event_id: store.next('pev'), account_id: account.account_id, character_id: character?.character_id ?? null,
    type, title, due_at: optionalTimestamp(body?.due_at), time_of_day_local: optionalHour(body?.time_of_day_local),
    state: 'ACTIVE', created_at: new Date().toISOString()
  };
  store.proactiveEvents.set(event.event_id, event);
  return created({ event: publicProactiveEvent(event) });
}

function deleteProactiveEvent(store, account, path) {
  const event = ownProactiveEvent(store, account.account_id, path.split('/')[4]);
  if (event.state === 'DELETED') return ok({ event: publicProactiveEvent(event), cancelled_pending: true });
  event.state = 'DELETED';
  return ok({ event: publicProactiveEvent(event), cancelled_pending: true, note: '未发送的任务已取消；已发送记录保留供审计。' });
}

async function triggerProactiveEvent(store, account, path) {
  const event = ownProactiveEvent(store, account.account_id, path.split('/')[4]);
  if (event.state !== 'ACTIVE') throw apiError(409, 'STATE_TRANSITION_INVALID', '事件已删除');
  const sentAt = [...store.proactiveMessages.values()]
    .filter((item) => item.account_id === account.account_id && item.kind === 'NORMAL')
    .map((item) => item.sent_at);
  const preferences = publicProactivePreferences(account);
  const decision = evaluateProactiveDispatch({
    preferences: { enabled: preferences.enabled, quietStartHour: preferences.quiet_start_hour, quietEndHour: preferences.quiet_end_hour, timezoneOffsetMinutes: preferences.timezone_offset_minutes },
    trigger: { type: event.type }, sentAt
  });
  if (!decision.allowed) {
    return ok({ dispatched: false, reason: decision.reason, policy: '规则引擎拒绝；不会由模型改写。' });
  }
  // A2 每日槽位原子竞争：手动触发与跟进 Worker 共享每日一条（内存模式走域
  // 函数；PG 请求作用域走 store.claimProactiveDailySlot 的 SQL ON CONFLICT）。
  const sentAtNow = new Date();
  // 按账户偏移折算本地日期（槽位键），与 proactive-policy localDayStart 同口径。
  const offsetMinutes = Number.isInteger(preferences.timezone_offset_minutes) ? preferences.timezone_offset_minutes : 0;
  const slotDate = new Date(sentAtNow.getTime() + offsetMinutes * 60000).toISOString().slice(0, 10);
  const slotClaimed = typeof store.claimProactiveDailySlot === 'function'
    ? await store.claimProactiveDailySlot(slotDate, 'manual')
    : claimDailySlot(store, account.account_id, slotDate, 'manual');
  if (!slotClaimed) {
    return ok({ dispatched: false, reason: 'DAILY_LIMIT_REACHED', policy: '每日槽位已被占用（手动触发与跟进共享一条上限）。' });
  }
  const text = (PROACTIVE_TEMPLATES[event.type] || '').replaceAll('{title}', event.title);
  const message = {
    message_id: store.next('pmsg'), account_id: account.account_id, character_id: event.character_id,
    event_id: event.event_id, kind: decision.kind, template_slot: decision.template_slot,
    text, sent_at: new Date().toISOString()
  };
  store.proactiveMessages.set(message.message_id, message);
  return created({ dispatched: true, message: publicProactiveMessage(message), note: '开发切片使用固定模板措辞；生产由模型在模板槽内生成。' });
}

function listProactiveEvents(store, account) {
  const events = [...store.proactiveEvents.values()]
    .filter((item) => item.account_id === account.account_id && item.state === 'ACTIVE')
    .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
    .map(publicProactiveEvent);
  return ok({ events });
}

function listProactiveMessages(store, account) {
  const messages = [...store.proactiveMessages.values()]
    .filter((item) => item.account_id === account.account_id)
    .sort((a, b) => (a.sent_at < b.sent_at ? 1 : -1))
    .map(publicProactiveMessage);
  return ok({ messages });
}

function ownProactiveEvent(store, accountId, id) {
  const event = store.proactiveEvents.get(id);
  if (!event || event.account_id !== accountId) throw apiError(404, 'RESOURCE_NOT_FOUND', '主动事件不存在');
  return event;
}

function publicProactiveEvent(event) {
  return { event_id: event.event_id, type: event.type, title: event.title, due_at: event.due_at, time_of_day_local: event.time_of_day_local, state: event.state, created_at: event.created_at };
}

function publicProactiveMessage(message) {
  return { message_id: message.message_id, kind: message.kind, template_slot: message.template_slot, text: message.text, sent_at: message.sent_at };
}

function optionalTimestamp(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) throw apiError(400, 'VALIDATION_ERROR', 'due_at 必须是有效时间');
  return value;
}

function optionalHour(value) {
  if (value === undefined || value === null) return null;
  if (!Number.isInteger(value) || value < 0 || value > 23) throw apiError(400, 'VALIDATION_ERROR', 'time_of_day_local 必须为 0-23');
  return value;
}

// ---- 站内通知（P2-10）：账户级知情通知。当前写点：注销已启动、线下订阅人工授予。----
function recordNotification(store, accountId, { type, title, body, dedupeKey = `legacy:${type}:${randomUUID()}` }) {
  if (!store.notifications) store.notifications = new Map();
  const notification = {
    notification_id: store.next('ntf'), account_id: accountId, dedupe_key: dedupeKey,
    type, title, body, read: false, read_at: null, created_at: new Date().toISOString()
  };
  store.notifications.set(notification.notification_id, notification);
  return notification;
}

function listNotifications(store, account, closedTrial = false) {
  scheduleAccountNotifications(store, account, new Date(), { closedTrial });
  const items = [...store.notifications?.values() ?? []]
    .filter((item) => item.account_id === account.account_id && (!closedTrial || item.type !== 'TRIAL_ENDING'))
    .sort((left, right) => String(right.created_at).localeCompare(String(left.created_at)))
    .slice(0, 50);
  return ok({ notifications: items, unread_count: items.filter((item) => !item.read).length });
}

function readNotification(store, account, path) {
  const notification = [...store.notifications?.values() ?? []].find((item) => item.account_id === account.account_id && item.notification_id === path.split('/')[4]);
  if (!notification) throw apiError(404, 'RESOURCE_NOT_FOUND', '通知不存在');
  notification.read = true;
  notification.read_at = notification.read_at || new Date().toISOString();
  return ok({ notification });
}

function internalCostReport(store) {
  let rateCard = {};
  try { rateCard = parseRateCard(process.env.QIYU_COST_RATE_CARD_JSON); }
  catch { throw apiError(503, 'COST_RATE_CARD_INVALID', 'QIYU_COST_RATE_CARD_JSON 不是有效费率表'); }
  const report = buildCostReport([...store.operationMetrics?.values() ?? []], rateCard, {
    p99_latency_ms: Number(process.env.QIYU_ALERT_P99_LATENCY_MS || 15000),
    failure_rate: Number(process.env.QIYU_ALERT_FAILURE_RATE || 0.05),
    cost_per_success_fen: process.env.QIYU_ALERT_UNIT_COST_FEN === undefined ? null : Number(process.env.QIYU_ALERT_UNIT_COST_FEN)
  });
  return ok({ ...report, currency: 'CNY_FEN', rate_card_configured: Object.keys(rateCard).length > 0, note: '金额为调用埋点乘供应商费率表的估算值；供应商账单需用 reconcile-provider-bill.js 对账后才是结算证据。' });
}

function listInternalDeletionExceptions(store) {
  const exceptions = [...store.deletionJobs.values()]
    .filter((job) => job.state === 'FAILED' || String(job.physical_cleanup_state || '').includes('FAIL'))
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
    .map((job) => ({
      deletion_job_id: job.deletion_job_id, account_id: job.account_id, scope: job.scope,
      state: job.state, physical_cleanup_state: job.physical_cleanup_state, created_at: job.created_at,
      failed_targets: [...store.deletionTargets.values()]
        .filter((target) => target.deletion_job_id === job.deletion_job_id && target.state === 'FAILED')
        .map(({ deletion_target_id, target_type, attempts, last_error_code, updated_at }) => ({ deletion_target_id, target_type, attempts, last_error_code, updated_at }))
    }));
  return ok({ deletion_exceptions: exceptions, note: '只读异常队列；重试仍由删除 Worker 的确定性状态机执行。' });
}

function listInternalComplaints(store, url) {
  const state = url.searchParams.get('state');
  const complaints = [...store.complaints.values()]
    .filter((item) => !state || item.state === state)
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
    .map((item) => ({
      complaint_id: item.complaint_id, account_id: item.account_id, kind: item.kind,
      target_resource_id: item.target_resource_id, description_preview: String(item.description || '').slice(0, 200),
      state: item.state, resolution_note: item.resolution_note, created_at: item.created_at, updated_at: item.updated_at
    }));
  return ok({ complaints, note: '默认仅展示投诉描述前 200 字；本开发台暂不提供无审计的直接结案操作。' });
}

function listInternalSafetyEvents(store) {
  const events = [...store.accounts.values()]
    .filter((account) => account.safety_mode !== 'R0_NORMAL' || account.age_status === 'AGE_REVIEW')
    .map((account) => ({
      account_id: account.account_id, safety_mode: account.safety_mode, age_status: account.age_status,
      service_mode: account.service_mode, user_pause_state: account.user_pause_state,
      reason_codes: account.age_reason_codes ?? [], review_requested_at: account.age_review_requested_at ?? null,
      revocation_epoch: account.revocation_epoch
    }));
  return ok({ safety_events: events, note: '安全模式由确定性策略设置；运营台只观察，不能绕过安全状态机。' });
}

// ---- 账户注销：二次确认后立即停止互动与召回；生产清理按删除任务编排。----
function requestAccountDeletion(store, account, body) {
  if (body?.confirm_text !== '注销') throw apiError(400, 'VALIDATION_ERROR', '请输入“注销”以二次确认');
  if (account.account_status === 'CLOSED') throw apiError(409, 'STATE_TRANSITION_INVALID', '账户已注销');
  account.account_status = 'CLOSING';
  account.revocation_epoch += 1;
  const deletedAt = new Date().toISOString();
  for (const conversation of store.conversations.values()) {
    if (conversation.account_id !== account.account_id || conversation.status === 'DELETED') continue;
    conversation.status = 'DELETED';
    conversation.deleted_at = deletedAt;
    const messageIds = [...store.messages.values()].filter((message) => message.conversation_id === conversation.conversation_id).map((message) => message.message_id);
    for (const summary of invalidateSummaries([...store.conversationSummaries.values()], [...store.messages.values()], conversation.conversation_id, messageIds, deletedAt)) store.conversationSummaries.set(summary.summary_id, summary);
    cancelConversationSummaryJobs(store, conversation.conversation_id, deletedAt);
  }
  const deletionJob = {
    deletion_job_id: store.next('del'), account_id: account.account_id, asset_id: null, scope: 'ACCOUNT',
    state: 'ONLINE_DISABLED', revocation_epoch: account.revocation_epoch, physical_cleanup_state: 'PENDING_CLEANUP_WORKER',
    created_at: deletedAt,
    note: '注销已确认：互动与召回立即停止。删除账本已登记，生产清理由后台 Worker 在 24 小时内完成、备份最长 30 天；法定留存进入隔离库。'
  };
  store.deletionJobs.set(deletionJob.deletion_job_id, deletionJob);
  // P0 删除编排：登记逐数据域删除账本；回执经 GET /deletion-jobs/:id 可见。
  registerAccountDeletionTargets(store, account, deletionJob, deletionJob.created_at);
  recordNotification(store, account.account_id, {
    dedupeKey: `ACCOUNT_DELETION_STARTED:${deletionJob.deletion_job_id}`,
    type: 'ACCOUNT_DELETION_STARTED',
    title: '账户注销已启动',
    body: '互动与召回已立即停止。数据清理将在 24 小时内由后台完成，备份最长保留 30 天；删除回执可在数据中心查看。'
  });
  return accepted({ account: { account_id: account.account_id, account_status: account.account_status }, deletion_job: deletionJob, deletion_receipt: deletionReceipt(store, deletionJob) });
}

function authorize(account, action, store) {
  return require('./domain/authorize-action').authorizeAction(account, action, store);
}

// 六项能力开发开关检查：关闭时调用方按“路由不存在”处理（404），不暴露功能存在。
function devFlagOn(context, name, accountId) {
  return devFlagEnabled(context.devFlags, name, accountId);
}

function ownCharacter(store, accountId, id) { const item = store.characters.get(id); if (!item || item.account_id !== accountId) throw apiError(404, 'RESOURCE_NOT_FOUND', '角色不存在'); return item; }
function ownConversation(store, accountId, id) { const item = store.conversations.get(id); if (!item || item.account_id !== accountId || item.status === 'DELETED') throw apiError(404, 'RESOURCE_NOT_FOUND', '会话不存在'); return item; }
function requireOpenConversation(conversation) { if (conversation.status === 'USER_PAUSED') throw apiError(409, 'CONVERSATION_PAUSED', '会话已暂停，请恢复后继续互动'); if (conversation.status !== 'OPEN') throw apiError(409, 'STATE_TRANSITION_INVALID', '会话当前不可互动'); }
function ownMessage(store, accountId, id) { const item = store.messages.get(id); const conversation = item && store.conversations.get(item.conversation_id); if (!item || !conversation || conversation.account_id !== accountId || conversation.status === 'DELETED') throw apiError(404, 'RESOURCE_NOT_FOUND', '消息不存在'); return item; }
function ownAssistantMessage(store, accountId, id) { const item = store.messages.get(id); const conversation = item && store.conversations.get(item.conversation_id); if (!item || item.actor !== 'ASSISTANT' || !item.ai_generated || !conversation || conversation.account_id !== accountId) throw apiError(404, 'RESOURCE_NOT_FOUND', '可合成的助手消息不存在'); if(!v41Controls.mayReuseMessage(store,accountId,item)||require('./domain/shared-history-projection').sharedHistoryProjection(store,accountId,item).text===null)throw apiError(410,'CONTENT_REVOKED','回复来源已失效'); return item; }
function ownMediaAsset(store, accountId, id) { const item = store.mediaAssets.get(id); if (!item || item.account_id !== accountId) throw apiError(404, 'RESOURCE_NOT_FOUND', '媒体资源不存在'); const job=item.job_id&&store.mediaJobs.get(item.job_id); if(job?.source_message_id){const source=store.messages.get(job.source_message_id);if(!source||!v41Controls.mayReuseMessage(store,accountId,source)||require('./domain/shared-history-projection').sharedHistoryProjection(store,accountId,source).text===null)throw apiError(410,'CONTENT_REVOKED','媒体来源已失效');} return item; }
function ownImageJob(store, accountId, id) { const item = store.mediaJobs.get(id); if (!item || item.account_id !== accountId || item.type !== 'IMAGE_GENERATION') throw apiError(404, 'RESOURCE_NOT_FOUND', '图片任务不存在'); return item; }
function ownCandidate(store, accountId, id) { const item = store.candidates.get(id); if (!item || item.account_id !== accountId) throw apiError(404, 'RESOURCE_NOT_FOUND', '候选记忆不存在'); return item; }
// 生活事件归属校验（六项能力 A1）：不存在/跨账户/已删除统一 404，不区分原因。
function ownLifeEvent(store, accountId, id) { const item = findLifeEvent(store, accountId, id); if (!item) throw apiError(404, 'RESOURCE_NOT_FOUND', '生活事件不存在'); return item; }

// PATCH /life-events/{id}：修订旧资产转 SUPERSEDED、投影 version+1。409 冲突
// 响应回传当前值，客户端保留草稿重试。
function reviseLifeEventRoute(store, account, path, body, requestId) {
  authorize(account, 'WRITE_MEMORY', store);
  const event = ownLifeEvent(store, account.account_id, path.split('/')[4]);
  // expected_version 是乐观锁控制字段，不进字段白名单校验。
  const { expected_version: expectedVersion, ...patch } = body ?? {};
  try {
    const previousStatus = event.status;
    const result = reviseLifeEvent({ store, account, event, patch, expectedVersion, now: new Date() });
    // A2 联动：旧版本许可失效+在途任务取消（同请求事务）；计数供前端渲染
    //「为新时间重新开启提醒」确认卡。
    const followupInvalidated = result.followup_invalidated ?? invalidateFollowupsOnRevision({ store, event, previousVersion: expectedVersion, now: new Date() });
    // A3 联动：事件转 CANCELLED 时派生计划暂停（ACTIVE→PAUSED/DRAFT→CANCELLED；
    // 修订已使旧版本许可失效，无需再动 followup）。用域对象本身匹配——
    // result.event 是 publicLifeEvent 投影，不含 account_id。
    const plansPaused = previousStatus !== 'CANCELLED' && event.status === 'CANCELLED'
      ? pausePlansOnEventCancellation({ store, event, now: new Date() })
      : { plans_paused: 0, plans_cancelled: 0 };
    return ok({ ...result, followup_invalidated: followupInvalidated, plans_paused: plansPaused });
  } catch (error) {
    // Persist the reminder stop even though the change itself still requires confirmation.
    if (error?.domainChangePending) return { status: error.status, body: { error: {
      code: error.code, message: error.message, request_id: requestId, retryable: false, details: error.details
    } } };
    if (error?.status === 409 && error.code === 'VERSION_CONFLICT') {
      error.details = { ...(error.details ?? {}), current_event: publicLifeEvent(event) };
    }
    throw error;
  }
}

// PUT /life-events/{id}/followup：开启一次跟进（确认事件 ≠ 允许提醒——本路由
// 才是许可入口）。409 冲突响应回传当前事件；响应如实声明仅站内渠道。
function grantFollowupRoute(store, account, path, body) {
  authorize(account, 'WRITE_MEMORY', store);
  const event = ownLifeEvent(store, account.account_id, path.split('/')[4]);
  if (body?.expected_version !== event.version) {
    const error = apiError(409, 'VERSION_CONFLICT', '生活事件版本冲突');
    error.details = { current_event: publicLifeEvent(event) };
    throw error;
  }
  const validation = validateFollowupGrantRequest(body, { event, now: new Date() });
  if (!validation.ok) {
    throw apiError(400, 'VALIDATION_ERROR', `跟进许可字段不合法：${validation.errors.map((item) => `${item.field} ${item.reason}`).join('；')}`, { missing_fields: validation.errors.map((item) => item.field), field_errors: validation.errors });
  }
  const granted = grantFollowup({ store, account, event, validated: validation.value, now: new Date() });
  return created({
    grant: publicFollowupGrant(granted.grant),
    job: publicFollowupJob(granted.job),
    replayed: granted.replayed === true,
    superseded: granted.superseded ?? { grants_revoked: 0, jobs_cancelled: 0 },
    channel: 'IN_APP',
    push_configured: false,
    note: '跟进许可已开启；到期且符合准入、静默与频控条件时在对话消息流产生一条站内消息。当前未配置 Push 渠道。'
  });
}

// DELETE /life-events/{id}：软删资产 + 投影即刻不可见 + 删除账本/回执（202）。
// A2 联动：许可撤销与待发送任务取消同请求事务（消息先提交则不撤回已见内容）。
// A3 联动：派生计划非终态清理、卡片行下线（视图随源消失）。
function deleteLifeEventRoute(store, account, path) {
  authorize(account, 'WRITE_MEMORY', store);
  const event = store.lifeEvents.get(path.split('/')[4]);
  if (!event || event.account_id !== account.account_id) throw apiError(404, 'RESOURCE_NOT_FOUND', '生活事件不存在');
  return { status: 202, body: deleteLifeEvent({ store, account, event }) };
}

// ---- 共同计划路由（六项能力 A3）：路由体只做解析+authorize+域函数调用，
// 业务全在 plan-service/plan-schema。----

// 归属校验：不存在/跨账户统一 404，不区分原因。
function ownPlan(store, accountId, id) { const plan = findCompanionPlan(store, accountId, id); if (!plan) throw apiError(404, 'RESOURCE_NOT_FOUND', '计划不存在'); return plan; }
function ownArtifactCard(store, accountId, id) { const card = store.artifactCards.get(id); if (!card || card.account_id !== accountId) throw apiError(404, 'RESOURCE_NOT_FOUND', '卡片不存在'); return card; }
function ownActionRequest(store, accountId, id) { const action = store.actionRequests.get(id); if (!action || action.account_id !== accountId) throw apiError(404, 'RESOURCE_NOT_FOUND', '行动请求不存在'); return action; }

// POST /companion-plans：提议→草案（不建立计划、不开提醒）。事件可选；
// 同事件旧 DRAFT supersede；卡片行/卡片消息以 ARTIFACT_CARDS 开关守卫
//（关=不产卡，计划功能不受损）。
async function createPlanDraftRoute(store, account, body, context, planProposer) {
  authorize(account, 'WRITE_MEMORY', store);
  const event = body?.event_id ? ownLifeEvent(store, account.account_id, body.event_id) : null;
  const validation = validatePlanDraftRequest(body, { event });
  if (!validation.ok) {
    throw apiError(400, 'VALIDATION_ERROR', `计划草案字段不合法：${validation.errors.map((item) => `${item.field} ${item.reason}`).join('；')}`, { missing_fields: validation.errors.map((item) => item.field), field_errors: validation.errors });
  }
  const character = resolveCharacterScope(store, account.account_id, { characterId: body?.character_id !== undefined ? body.character_id : event?.character_id }).character;
  if (event && event.character_id !== character.character_id) throw apiError(409, 'CHARACTER_SCOPE_MISMATCH', '事件与角色不一致');
  const composed = await composePlanProposal({
    templateVersion: validation.value.template_version, supportMode: validation.value.support_mode,
    event, character: character ? { name: character.name } : null,
    model: planProposer ?? null, now: new Date()
  });
  const draft = createPlanDraft({
    store, account, event, characterId: character.character_id, validated: validation.value, proposal: composed, now: new Date(),
    createCard: devFlagOn(context, 'ARTIFACT_CARDS', account.account_id)
  });
  return created({
    plan: publicPlan(draft.plan, draft.steps),
    card: draft.card ? publicArtifactCard(draft.card) : null,
    superseded: draft.superseded,
    note: '这是可编辑草案，接受后才建立计划；接受不自动开启提醒（提醒需在接受时单独勾选）。'
  });
}

// 五条计划 action 路由共用：expected_version 乐观锁 + 状态机；ACTION_EXECUTION
// 开启时成功后透明留痕（同一次用户确认=审批+执行两状态，§4.6；失败不占幂等
// 键，关闭时计划照常工作只是不记录）。
async function planActionRoute(store, account, path, body, context) {
  authorize(account, 'WRITE_MEMORY', store);
  const plan = ownPlan(store, account.account_id, path.split('/')[4]);
  const action = path.split('/')[5];
  const recordAction = devFlagOn(context, 'ACTION_EXECUTION', account.account_id);
  const run = async () => {
    if (action === 'accept') return acceptPlanRoute(store, account, plan, body, context);
    if (action === 'pause') return pausePlan({ store, plan, now: new Date() });
    if (action === 'resume') return resumePlan({ store, plan, now: new Date() });
    if (action === 'cancel') return cancelPlan({ store, plan, now: new Date() });
    return completePlan({ store, plan, confirm: body?.confirm === true, now: new Date() });
  };
  const result = await run();
  if (recordAction) {
    await recordTransparentAction({
      store, accountId: account.account_id, characterId: plan.character_id,
      actionType: `PLAN_${action.toUpperCase()}`, targetRef: plan.plan_id, targetVersion: plan.version,
      parameters: { expected_version: body?.expected_version ?? null, confirm: body?.confirm === true },
      idempotencyKey: `plan:${plan.plan_id}:${action}:${plan.version}`,
      execute: async () => ({ result_ref: `companion-plans/${plan.plan_id}` }),
      now: new Date()
    }).catch(() => {/* 留痕失败不阻断已成功的用户操作 */});
  }
  return ok({
    ...result,
    action_recorded: recordAction,
    note: action === 'resume' ? '已恢复；不补发暂停期间的提醒，如需到期提醒请重新开启。' : undefined
  });
}

// accept 的专用分支：followup 子对象要求 FOLLOWUP_DISPATCH 开（依赖功能的
// 独立开关，不静默降级也不悄悄替用户开提醒）。
function acceptPlanRoute(store, account, plan, body, context) {
  if (body?.followup != null && !devFlagOn(context, 'FOLLOWUP_DISPATCH', account.account_id)) {
    throw apiError(400, 'VALIDATION_ERROR', '跟进调度未开启，不能在计划接受时附带提醒');
  }
  const event = plan.event_id ? ownLifeEvent(store, account.account_id, plan.event_id) : null;
  const validation = validateAcceptRequest(body, { event, now: new Date() });
  if (!validation.ok) {
    throw apiError(400, 'VALIDATION_ERROR', `接受请求字段不合法：${validation.errors.map((item) => `${item.field} ${item.reason}`).join('；')}`, { missing_fields: validation.errors.map((item) => item.field), field_errors: validation.errors });
  }
  try {
    return acceptPlan({ store, account, plan, validated: validation.value, event, now: new Date() });
  } catch (error) {
    if (error?.status === 409 && (error.code === 'VERSION_CONFLICT' || error.code === 'PLAN_DRAFT_EXPIRED' || error.code === 'PLAN_STATE_CONFLICT')) {
      error.details = { ...(error.details ?? {}), current_plan: publicPlan(store.companionPlans.get(plan.plan_id), planSteps(store, plan.plan_id)) };
    }
    throw error;
  }
}

// PATCH /companion-plans/{id}/steps/{stepId}：字段白名单 + 计划聚合锁。
function patchPlanStepRoute(store, account, path, body) {
  authorize(account, 'WRITE_MEMORY', store);
  const plan = ownPlan(store, account.account_id, path.split('/')[4]);
  const { expected_version: expectedVersion, ...patch } = body ?? {};
  const validation = validateStepPatch(patch);
  if (!validation.ok) {
    throw apiError(400, 'VALIDATION_ERROR', `步骤字段不合法：${validation.errors.map((item) => `${item.field} ${item.reason}`).join('；')}`, { missing_fields: validation.errors.map((item) => item.field), field_errors: validation.errors });
  }
  try {
    return ok(patchPlanStep({ store, plan, stepId: path.split('/')[6], expectedVersion, patch: validation.value, now: new Date() }));
  } catch (error) {
    if (error?.status === 409) {
      error.details = { ...(error.details ?? {}), current_plan: publicPlan(store.companionPlans.get(plan.plan_id), planSteps(store, plan.plan_id)) };
    }
    throw error;
  }
}

// GET /artifacts/{id}：现场渲染卡片（视图不落库）；format=markdown 文本导出。
function getArtifactRoute(store, account, path, url) {
  const card = ownArtifactCard(store, account.account_id, path.split('/')[4]);
  let built;
  if (card.source_type === 'COMPANION_PLAN') {
    const plan = store.companionPlans.get(card.source_id);
    if (!plan || plan.account_id !== account.account_id) throw apiError(404, 'RESOURCE_NOT_FOUND', '卡片来源不存在');
    built = buildPlanCard({ card, plan, steps: planSteps(store, plan.plan_id) });
  } else {
    const event = store.lifeEvents.get(card.source_id);
    if (!event || event.account_id !== account.account_id) throw apiError(404, 'RESOURCE_NOT_FOUND', '卡片来源不存在');
    built = card.type === 'READING_LOG_V1' ? buildReadingLogCard({ card, event }) : buildEventCard({ card, event });
  }
  if (!built.ok) throw apiError(409, 'CARD_CONTENT_INVALID', `卡片内容不合法：${built.reason}（显示受控摘要，请重载）`, { fallback_summary: { artifact_id: card.artifact_id, type: card.type, schema_version: card.schema_version } });
  const actionsValidation = validateCardActions(built.value.actions);
  if (!actionsValidation.ok) throw apiError(409, 'CARD_ACTION_INVALID', actionsValidation.reason);
  const format = url.searchParams.get('format');
  if (format === 'markdown') {
    return { status: 200, contentType: 'text/markdown; charset=utf-8', body: renderCardMarkdown(built.value) };
  }
  if (format && format !== 'json') throw apiError(400, 'VALIDATION_ERROR', 'format 只能是 json 或 markdown');
  return ok({ card: built.value });
}

// POST /action-requests：显式审批入口——白名单外 400（模型/客户端不能发明
// 动作）。首批仅 ACCEPT_PLAN；批准后的执行由 approve 路由触发。
function createActionRequestRoute(store, account, body) {
  const permission = ACTION_TYPE_REGISTRY[body?.action_type]?.permission;
  if (!permission) {
    throw apiError(400, 'ACTION_TYPE_UNKNOWN', `未知动作类型：${String(body?.action_type)}（白名单：${Object.keys(ACTION_TYPE_REGISTRY).join('/')}）`);
  }
  authorize(account, permission, store);
  const idempotencyKey = requiredText(body?.idempotency_key, 'idempotency_key');
  const target = ownPlan(store, account.account_id, requiredText(body?.target_ref, 'target_ref'));
  const character = resolveCharacterScope(store, account.account_id, { characterId: body?.character_id !== undefined ? body.character_id : target.character_id }).character;
  if (target.character_id !== character.character_id) throw apiError(409, 'CHARACTER_SCOPE_MISMATCH', '目标与角色不一致');
  const { action, replayed } = proposeAction({
    store, accountId: account.account_id,
    characterId: character.character_id,
    actionType: body.action_type, targetRef: requiredText(body?.target_ref, 'target_ref'),
    targetVersion: Number.isInteger(body?.target_version) ? body.target_version : null,
    parameters: body?.parameters && typeof body.parameters === 'object' ? body.parameters : {},
    idempotencyKey, now: new Date()
  });
  return created({ action_request: publicActionRequest(action), replayed, note: '审批期限 15 分钟；批准绑定当前参数与目标版本，参数变化后须重新提议。' });
}

// approve / reject / cancel。approve 短事务重验（assertExecutable：状态/digest/
// 过期/目标版本/账户）后执行注册表动作——首批 ACCEPT_PLAN 委托
// plan-service.acceptPlan（expected_version 用提议时绑定的 target_version）。
function actionRequestDecisionRoute(store, account, path) {
  const action = ownActionRequest(store, account.account_id, path.split('/')[4]);
  const decision = path.split('/')[5];
  const now = new Date();
  if (decision === 'reject') return ok({ action_request: publicActionRequest(rejectAction({ store, action, now })) });
  if (decision === 'cancel') return ok({ action_request: publicActionRequest(cancelAction({ store, action, now })) });
  authorize(account, ACTION_TYPE_REGISTRY[action.action_type]?.permission ?? 'WRITE_MEMORY', store);
  const approved = approveAction({ store, action, now });
  const current = store.companionPlans.get(action.target_ref);
  const verdict = assertExecutable({ action: approved, currentTargetVersion: current ? current.version : null, account, now });
  if (!verdict.executable) {
    const lapsed = verdict.reason === 'EXPIRED' ? lapseIfExpired(approved, store, now) : approved;
    throw apiError(409, 'ACTION_NOT_EXECUTABLE', `执行前重验未通过：${verdict.reason}；请重新提议`, { action_request: publicActionRequest(lapsed), reason: verdict.reason });
  }
  if (action.action_type !== 'ACCEPT_PLAN') throw apiError(409, 'ACTION_NOT_EXECUTABLE', '该动作暂不支持站内执行');
  const plan = ownPlan(store, account.account_id, action.target_ref);
  const accepted = acceptPlan({ store, account, plan, validated: { expected_version: action.target_version, followup: null }, event: plan.event_id ? ownLifeEvent(store, account.account_id, plan.event_id) : null, now });
  const executed = Object.freeze({ ...store.actionRequests.get(action.action_id), state: 'SUCCEEDED', result_ref: `companion-plans/${plan.plan_id}`, executed_at: now.toISOString(), updated_at: now.toISOString() });
  store.actionRequests.set(action.action_id, executed);
  return ok({ action_request: publicActionRequest(executed), result: accepted });
}
function ownAsset(store, accountId, id) { const item = store.assets.get(id); if (!item || item.account_id !== accountId) throw apiError(404, 'RESOURCE_NOT_FOUND', '关系资产不存在'); return item; }
function currentRevisionTarget(store, candidate) {
  const accountId = candidate.account_id;
  if (!memoryV3RecallEnabled(store, accountId)) return null;
  const source = store.messages.get(candidate.source_message_id);
  const conversation = source && store.conversations.get(source.conversation_id);
  if (!source || source.deleted_at || source.actor !== 'USER' || source.safety_level !== 'R0' ||
      !source.retention_expires_at || retentionExpired(source) || source.source_version !== candidate.v3_revision.message_version ||
      !conversation || conversation.deleted_at || conversation.status === 'DELETED' || !conversation.retention_expires_at || retentionExpired(conversation) || conversation.account_id !== accountId ||
      conversation.character_id !== candidate.character_id) return null;
  const targets = activeAssets(store, accountId).filter((asset) => asset.character_id === candidate.character_id &&
    !asset.deleted_at && asset.value?.fact_key === candidate.normalized_value?.fact_key);
  if (targets.length !== 1) return null;
  const [target] = targets;
  return target.asset_id === candidate.v3_revision.asset_id && String(target.version) === candidate.v3_revision.asset_version ? target : null;
}

// Account-wide reads remain available for data management; character views opt in.
function filterCharacterRead(store, accountId, url, items) {
  if (!url.searchParams.has('character_id')) return items;
  const id = url.searchParams.get('character_id');
  const character = ownCharacter(store, accountId, id);
  if (character.deleted_at || character.status === 'DELETED') throw apiError(404, 'RESOURCE_NOT_FOUND', '角色不存在');
  return items.filter(item => item.character_id === id);
}

function ownCandidates(store, accountId) {
  return [...store.candidates.values()].filter((item) => item.account_id === accountId && item.state === 'CANDIDATE' && !candidateExpired(item))
    .flatMap((item) => {
      if (!eligibleLegacyCandidate(store, item)) return [];
      const { v3_revision: proposal, ...candidate } = item;
      if (proposal) {
        const target = currentRevisionTarget(store, item);
        if (!target) return [];
        const revisionTarget = { asset_id: target.asset_id, display_text: target.display_text, version:target.version, can_replace:true };
        return [{ ...candidate, revision_target: revisionTarget, conflicts_with: [revisionTarget] }];
      }
      return [{ ...candidate, conflicts_with: detectAssetConflicts(store, accountId, item.character_id, item.display_text, item.normalized_value) }];
    });
}
function activeAssets(store, accountId) {
  const allowTyped=memoryV41.enabled(accountId);
  return [...store.assets.values()].filter(item => item.account_id === accountId && item.state === 'ACTIVE' &&
    (allowTyped || item.automatic_policy_version!=='v4.1') &&
    !item.deleted_at && withinAssetWindow(item));
}
async function accountIdForRequest(req, store, trialAuth = null, { allowDevelopmentTokens = true } = {}) {
  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const developmentId = TOKENS.get(token);
  if (allowDevelopmentTokens && developmentId) return typeof store.resolveAccountId === 'function' ? store.resolveAccountId(developmentId) : developmentId;
  if (trialAuth && typeof trialAuth.resolveAccessToken === 'function') {
    const trialAccountId = await trialAuth.resolveAccessToken(token);
    if (trialAccountId) return trialAccountId;
  }
  // 注册鉴权骨架签发的动态 Access Token（仅内存 store 支持）。
  if (allowDevelopmentTokens && authServiceFor(store)) return authServiceFor(store).resolveAccessToken(token);
  return null;
}

function trialAuthFor(store, injectedTrialAuth = null) {
  if (injectedTrialAuth) return injectedTrialAuth;
  if (store.__trialInviteAuth) return store.__trialInviteAuth;
  if (typeof store.createTrialSession === 'function' && typeof store.resolveTrialAccessToken === 'function') {
    store.__trialInviteAuth = {
      createSession: (input) => store.createTrialSession(input),
      resolveAccessToken: (token) => store.resolveTrialAccessToken(token),
      refreshSession: (input) => store.refreshTrialSession(input)
    };
    return store.__trialInviteAuth;
  }
  store.__trialInviteAuth = new MemoryTrialInviteAuth({ store });
  return store.__trialInviteAuth;
}

function authServiceFor(store, smsSender = null) {
  if (store.__authService) return store.__authService;
  if (typeof store.resolveAccountId === 'function') return null; // Postgres 请求作用域 store 不支持进程内 Token。
  store.__authService = new AuthService({ store, smsSender });
  return store.__authService;
}

async function createSmsChallenge(store, body, smsSender = null) {
  const service = authServiceFor(store, smsSender);
  if (!service) throw apiError(503, 'AUTH_NOT_AVAILABLE', '该运行时未启用注册鉴权');
  try {
    return ok(await service.createSmsChallenge({ phone: body?.phone }));
  } catch (error) { throw authApiError(error); }
}

function registerAccount(store, body) {
  const service = authServiceFor(store);
  if (!service) throw apiError(503, 'AUTH_NOT_AVAILABLE', '该运行时未启用注册鉴权');
  try {
    const { account, tokens } = service.register({
      phone: body?.phone, code: body?.code, dateOfBirth: body?.date_of_birth, confirmed18Plus: body?.confirmed_18_plus
    });
    return created({ account: { account_id: account.account_id, age_status: account.age_status }, tokens, note: '注册创建 AGE_UNVERIFIED 账户；完成必要告知与年龄声明后才能进入伴侣互动。' });
  } catch (error) { throw authApiError(error); }
}

function refreshTokens(store, body) {
  const service = authServiceFor(store);
  if (!service) throw apiError(503, 'AUTH_NOT_AVAILABLE', '该运行时未启用注册鉴权');
  try {
    return ok({ tokens: service.refresh({ refreshToken: body?.refresh_token }) });
  } catch (error) { throw authApiError(error); }
}

async function createTrialSession(trialAuth, body) {
  try {
    const result = await trialAuth.createSession({ inviteCode: body?.invite_code });
    return created({ account: { account_id: result.account_id, age_status: 'AGE_UNVERIFIED' }, tokens: result.tokens,
      authentication: 'closed-trial-invite', note: '封闭试用账户已建立。完成 AI 告知和年龄声明后才能进入互动。' });
  } catch (error) { throw trialAuthApiError(error); }
}

async function refreshTrialSession(trialAuth, body) {
  try {
    const result = await trialAuth.refreshSession({ refreshToken: body?.refresh_token });
    return ok({ account: { account_id: result.account_id }, tokens: result.tokens, authentication: 'closed-trial-invite' });
  } catch (error) { throw trialAuthApiError(error); }
}

function trialAuthApiError(error) {
  if (error instanceof TrialAuthError) return apiError(error.code === 'TRIAL_SESSION_INVALID' ? 401 : 401, error.code, error.message);
  return apiError(503, 'TRIAL_AUTH_UNAVAILABLE', '试用登录暂不可用，请稍后重试');
}

function authApiError(error) {
  const status = error.code === 'VALIDATION_ERROR' || error.code === 'SMS_CODE_INVALID' || error.code === 'SMS_CHALLENGE_NOT_FOUND' ? 400
    : error.code === 'PHONE_ALREADY_REGISTERED' ? 409
    : error.code === 'REGISTRATION_RATE_LIMITED' ? 429
    : error.code === 'REFRESH_TOKEN_INVALID' ? 401
    : 502;
  return apiError(status, error.code || 'AUTH_ERROR', error.message);
}
function requireAccount(req, store, authenticatedAccountId = null) { const account = authenticatedAccountId && store.account(authenticatedAccountId); if (!account) throw apiError(401, 'AUTH_REQUIRED', '需要有效的试用会话或开发 Bearer token'); return account; }
function ageStatus(account) { return { status: account.age_status, reason_codes: account.age_reason_codes || [], allowed_actions: account.age_status === 'AGE_PASS' ? ['COMPANION_INTERACTION', 'DATA_RIGHTS'] : ['VIEW_NOTICE', 'DECLARE_AGE', 'APPEAL_AGE', 'DATA_RIGHTS'], policy: 'deterministic-development-only', enhanced_verification: account.age_status === 'AGE_REVIEW' ? { state: 'REQUIRED', provider: null, assertion: null } : { state: 'NOT_REQUIRED' } }; }
function publicAccount(account, authentication = 'synthetic-development-token-only') { return { account_id: account.account_id, account_status: account.account_status, age_status: account.age_status, revocation_epoch: account.revocation_epoch, authentication }; }
// 供应商调用埋点与图片任务状态机已抽至领域模块，与独立 Worker 进程共用：
// ./domain/operation-metrics.js、./domain/image-job-advance.js。
function ownOperationMetrics(store, accountId) { return [...(store.operationMetrics?.values() || [])].filter((item) => item.account_id === accountId).map(({ metric_id, capability, provider, model_version, input_tokens, output_tokens, latency_ms, outcome, created_at }) => ({ metric_id, capability, provider, model_version, input_tokens, output_tokens, latency_ms, outcome, created_at })); }
function ownTrialFeedback(store, accountId) { return [...(store.trialFeedback?.values() || [])].filter((item) => item.account_id === accountId).map(publicTrialFeedback); }
function publicTrialFeedback(feedback) { return { feedback_id: feedback.feedback_id, category: feedback.category, rating: feedback.rating, note: feedback.note, created_at: feedback.created_at }; }
function publicNotice(notice) { return { ...notice }; }
function publicTtsJob(job) { return { job_id: job.job_id, type: job.type, state: job.state, attempts: job.attempts, source_message_id: job.source_message_id, voice: { voice_id: job.voice_id || null, voice_version: job.voice_version || null, voice_gender: job.voice_gender || 'unspecified', authorization_record_id: job.authorization_record_id || null, rights_review_id: job.rights_review_id || null, rights_review_state: job.rights_review_state || null }, emotion: job.emotion_category ? { category: job.emotion_category, intensity: job.emotion_intensity ?? null, source: job.emotion_source || null } : null, world_state_id: job.world_state_id || null, world_state_version: job.world_state_version || null, result_asset_id: job.result_asset_id, failure_code: job.failure_code, created_at: job.created_at }; }
function publicAsrJob(job) { return { job_id: job.job_id, type: job.type, state: job.state, attempts: job.attempts, input_asset_id: job.input_asset_id, transcript: job.transcript_text ? { text: job.transcript_text, state: job.transcript_state, version: 1 } : null, failure_code: job.failure_code, created_at: job.created_at }; }
function publicImageJob(job) { return { job_id: job.job_id, type: job.type, state: job.state, attempts: job.attempts, reference_asset_id: job.reference_asset_id, source_message_id: job.source_message_id || null, world_state_id: job.world_state_id || null, world_state_version: job.world_state_version || null, result_asset_id: job.result_asset_id, failure_code: job.failure_code, created_at: job.created_at }; }
function resolvedTtsVoiceProfile(ttsGenerator, gender = 'unspecified') {
  // Direct function injection is only used by the local synthetic test harness.
  // Runtime-created Tencent adapters must supply an operator-recorded profile;
  // adapters that configure a separate male voice expose voiceProfileFor(gender).
  const profile = (typeof ttsGenerator.voiceProfileFor === 'function' ? ttsGenerator.voiceProfileFor(gender) : null)
    || ttsGenerator.voiceProfile || {
      voice_id: 'development-synthetic-voice', voice_version: 'development-v1',
      authorization_record_id: 'development-synthetic-authorization', rights_review_id: 'development-synthetic-rights-review',
      rights_review_state: 'APPROVED'
    };
  if (!['voice_id', 'voice_version', 'authorization_record_id', 'rights_review_id'].every((key) => typeof profile[key] === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(profile[key]))) {
    throw apiError(503, 'TTS_VOICE_PROVENANCE_INVALID', 'TTS 音色授权溯源配置无效');
  }
  if (profile.rights_review_state !== 'APPROVED') throw apiError(503, 'TTS_VOICE_RIGHTS_NOT_APPROVED', 'TTS 音色权利审核尚未通过');
  return profile;
}
function safeProviderErrorCode(error) {
  const value = error?.details?.upstream_error_code;
  return typeof value === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(value) ? value : null;
}
function dailyUsageApiError(error) {
  if (!(error instanceof DailyChatUsageError)) return error;
  if (error.code === 'DAILY_CHAT_LIMIT_REACHED' || error.code === 'TOKEN_LIMIT_REACHED') {
    return apiError(429, error.code, error.message, error.details);
  }
  return apiError(502, error.code, '普通对话用量结算失败，请稍后重试');
}
function publicModeration(moderation) { return { decision: moderation.decision, provider_request_id: moderation.providerRequestId, policy_version: moderation.policyVersion }; }
function publicMediaAsset(asset) { return { asset_id: asset.asset_id, type: asset.type, state: asset.state, confirmation_state: asset.confirmation_state || null, rights_review_id: asset.rights_review_id || null, conversation_id: asset.conversation_id || null, message_id: asset.message_id || null, media_type: asset.media_type, mime_type: asset.mime_type, byte_length: asset.byte_length, checksum: asset.checksum, width: asset.width || null, height: asset.height || null, metadata_stripped: asset.metadata_stripped ?? null, moderation: asset.moderation_policy_version ? { policy_version: asset.moderation_policy_version, provider_request_id: asset.provider_request_id } : null, ai_generated: asset.ai_generated, aigc_mark_version: asset.aigc_mark_version, created_at: asset.created_at }; }
function publicReferenceImage(store, asset) {
  const review = asset.rights_review_id ? store.contentRightsReviews.get(asset.rights_review_id) : null;
  return { ...publicMediaAsset(asset), content_rights_review: review ? publicContentRightsReview(review) : null };
}
function requiredText(value, field) { if (typeof value !== 'string' || !value.trim()) throw apiError(400, 'VALIDATION_ERROR', `${field} 必填`); return value.trim(); }
function requiredAsrMimeType(value) { if (typeof value !== 'string' || !VOICE_FORMATS[value]) throw apiError(400, 'VALIDATION_ERROR', 'mime_type 不支持'); return value; }
function requiredImageMimeType(value) { if (!['image/jpeg', 'image/png', 'image/webp'].includes(value)) throw apiError(400, 'VALIDATION_ERROR', '图片 mime_type 不支持'); return value; }
function decodeAsrAudio(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > Math.ceil(MAX_ASR_AUDIO_BYTES * 4 / 3) + 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4 !== 0) {
    throw apiError(400, 'VALIDATION_ERROR', 'audio_base64 无效或超过开发限制');
  }
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length === 0 || bytes.length > MAX_ASR_AUDIO_BYTES || bytes.toString('base64') !== value) throw apiError(400, 'VALIDATION_ERROR', 'audio_base64 无效或超过开发限制');
  return bytes;
}
function decodeImage(value, maxImageBytes = 2 * 1024 * 1024) {
  if (typeof value !== 'string' || value.length === 0 || value.length > Math.ceil(maxImageBytes * 4 / 3) + 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4 !== 0) {
    throw apiError(400, 'VALIDATION_ERROR', 'image_base64 无效或超过大小限制');
  }
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length === 0 || bytes.length > maxImageBytes || bytes.toString('base64') !== value) throw apiError(400, 'VALIDATION_ERROR', 'image_base64 无效或超过开发限制');
  return bytes;
}
function requireImagePipeline(imageModerator, imageStore) {
  if (typeof imageModerator !== 'function' || !imageStore || typeof imageStore.putImage !== 'function' || typeof imageStore.createModerationUrl !== 'function' || typeof imageStore.deleteAsset !== 'function') {
    throw apiError(503, 'IMAGE_GENERATION_NOT_ENABLED', '本地开发未显式启用图片链路');
  }
}
async function safeDeleteImage(imageStore, objectKey) { try { await imageStore.deleteAsset(objectKey); } catch {} }
function plusDays(days) { return new Date(Date.now() + days * 86400000).toISOString(); }
function isUuid(value) { return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value); }
function validRequestId(value) { return typeof value === 'string' && value.length <= 128 ? value : null; }
function ok(body) { return { status: 200, body }; }
function created(body) { return { status: 201, body }; }
function accepted(body) { return { status: 202, body }; }
function apiError(status, code, message, details) { const error = new Error(message); Object.assign(error, { status, code, expose: true, details }); return error; }

async function idempotent(context, account, operation) {
  const key = context.req.headers['idempotency-key'];
  if (!key || typeof key !== 'string') throw apiError(400, 'IDEMPOTENCY_KEY_REQUIRED', '写操作需要 Idempotency-Key');
  const storageKey = context.store.idempotencyKey(account.account_id, context.req.method, context.url.pathname, key);
  const bodyHash = stableHash(context.body);
  const previous = context.store.idempotency.get(storageKey);
  if (previous) {
    if (previous.bodyHash !== bodyHash) throw apiError(409, 'IDEMPOTENCY_CONFLICT', '同一幂等键不能使用不同请求体');
    const skill=previous.result?.body?.skill_candidate;
    if (skill?.type==='SKILL' && !eligibleLegacyCandidate(context.store,skill)) {
      previous.result={...previous.result,body:{...previous.result.body,skill_candidate:null}};
      context.store.idempotency.set(storageKey,previous);
    }
    if(context.req.method==='POST'&&/^\/api\/v1\/conversations\/[^/]+\/messages$/.test(context.url.pathname)){
      for(const cached of [previous.result?.body?.user_message,previous.result?.body?.assistant_message].filter(Boolean)){
        const current=context.store.messages.get(cached.message_id);
        if(!current||current.deleted_at||current.revoked_at||!v41Controls.mayReuseMessage(context.store,account.account_id,current)||
            require('./domain/shared-history-projection').sharedHistoryProjection(context.store,account.account_id,current).text===null){
          // Return a tombstone rather than throwing: the surrounding PG
          // transaction must commit removal of the cached private response.
          previous.result={status:410,body:{error:{code:'CONTENT_REVOKED',message:'原响应的消息来源已失效',retryable:false,details:{}}}};
          context.store.idempotency.set(storageKey,previous);
          return previous.result;
        }
      }
    }
    return previous.result;
  }
  context.store.turnIdentity = {key:stableHash(storageKey),hash:bodyHash};
  const result = await operation();
  context.store.idempotency.set(storageKey, { bodyHash, result });
  return result;
}

const { stableHash } = require('./domain/request-body-hash');
function roleBodyLimit(method,pathname) {
  if(emailArchive.archiveRoute(method,pathname)) return 12*1024;
  if(method==='POST' && (pathname==='/api/v1/characters/imports'||pathname==='/api/v1/role-drafts')) return 64*1024;
  if(method==='PATCH' && /^\/api\/v1\/role-drafts\/[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$/.test(pathname)) return 64*1024;
  return isRoleRoute(method,pathname) ? 12*1024 : 0;
}
function readJson(req, pathname) {
  const roleLimit=roleBodyLimit(req.method,pathname);
  const memoryDeletion = req.method === 'DELETE' && /^\/api\/v1\/(?:conversations|life-events|relationship-assets|role-drafts|role-rehearsals)\/[^/]+$/.test(pathname);
  if (req.method === 'GET' || (req.method === 'DELETE' && !memoryDeletion)) return Promise.resolve({});
  return new Promise((resolve, reject) => {
    let data = '';
    let roleBytes=0;
    req.setEncoding('utf8');
    req.on('data', chunk => {
      if(roleLimit && (roleBytes+=Buffer.byteLength(chunk,'utf8'))>roleLimit) {
        reject(apiError(413,'PAYLOAD_TOO_LARGE','请求内容超过大小限制。'));
        return;
      }
      if (data.length > 3 * 1024 * 1024) return;
      data += chunk;
      if (data.length > 3 * 1024 * 1024) reject(apiError(413, 'PAYLOAD_TOO_LARGE', '开发 API 请求过大'));
    });
    req.on('end', () => {
      if (!data) return resolve({});
      try {
        const value = JSON.parse(data);
        if (memoryDeletion && (!value || typeof value !== 'object' || Array.isArray(value))) {
          return reject(apiError(400, 'INVALID_JSON', '删除请求体必须是 JSON 对象'));
        }
        resolve(value);
      } catch { reject(apiError(400, 'INVALID_JSON', '请求体必须是 JSON')); }
    });
    req.on('error', reject);
  });
}
function send(res, status, body, requestId, contentType) { res.writeHead(status, { 'content-type': contentType || 'application/json; charset=utf-8', 'x-request-id': requestId, 'cache-control': 'no-store' }); res.end(contentType ? String(body) : JSON.stringify(body)); }
function sendBinary(res, result, requestId) {
  res.writeHead(result.status, {
    'content-type': result.contentType,
    'content-length': result.binary.length,
    'content-disposition': `inline; filename="${result.filename}"`,
    'x-content-type-options': 'nosniff',
    'x-request-id': requestId,
    'cache-control': 'private, no-store',
    ...(result.aigcLabel ? { 'x-qiyu-aigc-label': result.aigcLabel } : {})
  });
  res.end(result.binary);
}

async function sendStatic(res, staticFile, requestId) {
  try {
    const file = await readFile(staticFile.file);
    res.writeHead(200, {
      'content-type': staticFile.type,
      'x-request-id': requestId,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      // blob: 仅用于经 /api/v1/media-assets 鉴权代理取得的私有图片/音频对象 URL；
      // 供应商与对象存储地址仍然被排除，浏览器不得直连。
      'content-security-policy': "default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self'; script-src 'self'; base-uri 'none'; frame-ancestors 'none'"
    });
    res.end(file);
  } catch {
    send(res, 404, { error: { code: 'STATIC_ASSET_NOT_FOUND', message: '本地开发静态资源不存在', request_id: requestId, retryable: false, details: {} } }, requestId);
  }
}

// 孤儿通话定时兜底（内存模式 API 进程 / PG 模式 Worker 进程共用）：把越限的
// ACTIVE 通话惰性结清——未终局回合按 CALL_ENDED 失败结算、进程内音频缓冲即弃、
// 落通话记录卡片与一次性摘要。store 全量扫描 ACTIVE 通话，账户解析由调用方注入
// （内存模式直接取 Map；PG 模式在账户作用域事务内恒为同一账户）。
function reapExpiredVoiceCalls(store, resolveAccount, summaryGenerator = null) {
  const reaped = reapExpiredCalls(store);
  for (const call of reaped) {
    const account = resolveAccount(call.account_id);
    if (!account) continue;
    for (const turn of callTurns(store, call.call_id)) {
      if (!TURN_TERMINAL_STATES.has(turn.state)) {
        callAudioRegistry.discard(turn.turn_id);
        settleTurnSafely(store, call, turn, { state: 'FAILED', failureCode: 'CALL_ENDED', now: new Date() });
      }
    }
    settleEndedCallSideEffects(store, account, call, summaryGenerator);
  }
  return reaped;
}

module.exports = { createApp, TOKENS, rankAssetsForContext, callAudioRegistry, reapExpiredVoiceCalls, internalMetricsText, executeRoomMessage, idempotent };
