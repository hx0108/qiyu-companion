'use strict';

// 独立后台 Worker 进程（技术设计 12.4 的隔离 Worker 部署形态，本地开发版）：
// API 进程以 QIYU_PERSISTENCE=postgres 运行时不内嵌任何 Worker（请求作用域存储
// 不适合后台轮询）；本进程补齐该空白，消费四类队列：
//   1) 会话摘要（账户 RLS 作用域消费；需要 Qwen，未配置时跳过）；
//      以及生活事件提取（六项能力 A1，同一账户事务内 drain；未配置模型跳过）；
//   2) 资产 Embedding（确定性开发嵌入；由 BYPASSRLS 专用角色领取）；
//   3) 图片生成任务状态推进（P0 后台任务化：不再依赖前端手动刷新；
//      需要 QIYU_IMAGE_PROVIDER=tencent-hunyuan 全套图片管线环境）；
//   4) 保留期清理（30/90 天原始消息 + ASR 原始音频 24h 下线，PG 版）；
//   5) 内容权利清理（可选：配置 QIYU_CONTENT_RIGHTS_CLEANUP_DATABASE_URL
//      专用角色连接后，COS 物理删除随本进程持续消费，无需人工定时脚本）。
//
// 摘要另需 QIYU_MEMORY_SUMMARY_POLICY_VERSION 和 QIYU_MEMORY_SUMMARY_DAILY_CALL_LIMIT。
// 未配置用途或预算时不外呼。两种摘要入口均要求数据库可切换至摘要专用角色。
//
// 用法：DATABASE_URL=... node scripts/run-workers.js [--once] [--interval-ms 5000]

const { createPersistenceFromEnvironment } = require('../src/persistence/composition');
const { createQwenConversationSummaryGenerator, createQwenEmbeddingProvider, createQwenFollowupComposer, createQwenLifeEventExtractor } = require('../src/providers/qwen-adapter');
const { runMemoryDeletionCleanup } = require('../src/persistence/postgres-memory-deletion');
const { ConversationSummaryWorker } = require('../src/workers/conversation-summary-worker');
const { PostgresConversationSummaryRepository } = require('../src/persistence/postgres-conversation-summary-repository');
const { runNextLifeEventExtractionJob } = require('../src/domain/life-event-extraction-worker');
const { runAutomaticMemoryBatch } = require('../src/domain/automatic-memory-v2');
const { createQwenAutomaticMemoryExtractor, createQwenMemoryConsolidator } = require('../src/providers/qwen-adapter');
const { runNextMemoryConsolidation } = require('../src/domain/memory-v3-consolidation');
const { PostgresFollowupRepository } = require('../src/persistence/postgres-followup-repository');
const { deterministicEmbedding, DEVELOPMENT_EMBEDDING_MODEL_VERSION } = require('../src/domain/asset-embedding-worker');
const { advanceImageJob } = require('../src/domain/image-job-advance');
const { runRetentionSweep } = require('../src/domain/retention-worker');
const { runAccountDeletionCleanup } = require('../src/domain/deletion-orchestration');
const { ContentRightsCleanupWorker } = require('../src/workers/content-rights-cleanup-worker');
const { PostgresContentRightsCleanupRepository } = require('../src/persistence/postgres-content-rights-cleanup-repository');
const { PostgresAssetEmbeddingRepository } = require('../src/persistence/postgres-asset-embedding-repository');
const { createTencentHunyuanImageGeneratorFromEnvironment } = require('../src/providers/tencent-hunyuan-image-adapter');
const { createTencentImageModeratorFromEnvironment } = require('../src/providers/tencent-moderation-adapter');
const { createTencentCosPrivateImageStoreFromEnvironment } = require('../src/media/tencent-cos-private-image-store');
const { createTencentCosPrivateMediaStoreFromEnvironment } = require('../src/media/tencent-cos-private-media-store');
const { LocalPrivateMediaStore } = require('../src/media/local-private-media-store');
const { fetchTencentGeneratedImage } = require('../src/media/tencent-image-result-fetcher');
const { scheduleAccountNotifications } = require('../src/domain/notification-scheduler');
const { reapExpiredVoiceCalls } = require('../src/app');
const pg = require('pg');
const trialBehaviorPurgeSql = require('node:fs').readFileSync(
  require('node:path').join(__dirname, 'purge-expired-trial-behavior.sql'), 'utf8'
);

function parseArgs(argv) {
  return {
    once: argv.includes('--once'),
    intervalMs: Number(argv.find((arg) => arg.startsWith('--interval-ms='))?.split('=')[1]) || 5000
  };
}

// 图片管线依赖：任一环节未配置就整体跳过（与 API 进程 server.js 的装配同一批
// 工厂），保证 Worker 推进与 HTTP 手动刷新走同一适配器实现。
function buildImageDepsFromEnvironment(environment) {
  try {
    const imageGenerator = createTencentHunyuanImageGeneratorFromEnvironment(environment);
    const imageModerator = createTencentImageModeratorFromEnvironment(environment);
    const imageStore = createTencentCosPrivateImageStoreFromEnvironment(environment);
    if (!imageGenerator || typeof imageGenerator.query !== 'function' || !imageModerator || !imageStore) return null;
    return { imageGenerator, imageModerator, imageStore };
  } catch {
    return null;
  }
}

async function main() {
  const { once, intervalMs } = parseArgs(process.argv.slice(2));
  const store = createPersistenceFromEnvironment(process.env);
  if (typeof store.withAccountTransaction !== 'function') {
    throw new Error('run-workers 需要 QIYU_PERSISTENCE=postgres；内存模式的 Worker 由 API 进程内嵌运行');
  }
  const summaryGenerator = createQwenConversationSummaryGenerator(process.env) || null;
  // 生活事件提取器（六项能力 A1）：未配置模型时跳过提取段（与摘要同语义，
  // 任务保留在队列等待模型可用或保留期清理取消）。
  const lifeEventExtractor = createQwenLifeEventExtractor(process.env) || null;
  const automaticMemoryMode = process.env.QIYU_AUTOMATIC_MEMORY_V2;
  const automaticMemoryExtractor = ['shadow', 'active'].includes(automaticMemoryMode) ? createQwenAutomaticMemoryExtractor() : null;
  if (['shadow', 'active'].includes(automaticMemoryMode) && !automaticMemoryExtractor) {
    throw new Error('自动记忆 V2 需要配置现有 Qwen 对话模型');
  }
  const consolidate = process.env.QIYU_MEMORY_V3_WRITE !== 'off' && ['shadow', 'active'].includes(process.env.QIYU_MEMORY_V3_MODE)
    ? createQwenMemoryConsolidator() : null;
  // 语义向量（P1-4）：Qwen 配置时用供应商语义向量建索引；否则确定性开发嵌入。
  const embeddingProvider = createQwenEmbeddingProvider(process.env) || null;
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  const summaryPool = summaryGenerator && process.env.QIYU_CONVERSATION_SUMMARY_DATABASE_URL
    ? new pg.Pool({ connectionString: process.env.QIYU_CONVERSATION_SUMMARY_DATABASE_URL, max: 1 }) : null;
  const summaryWorker = summaryGenerator ? new ConversationSummaryWorker({
    repository: new PostgresConversationSummaryRepository({ pool: summaryPool || pool }), summaryGenerator
  }) : null;
  const embeddingRepository = new PostgresAssetEmbeddingRepository({ pool });
  // 跟进调度（六项能力 A2）：BYPASSRLS 专用角色跨账户领取，无需账户发现；
  // composer 未配置时模板回退（投递决策仍在域层 evaluateFollowupPublish）。
  const followupComposer = createQwenFollowupComposer(process.env) || null;
  // workerId/租约可经环境覆盖（A4 双进程竞争验收需要：双进程各持独立 workerId
  // 与 2s 短租约验证恰一胜与租约重领；默认值与既有行为一致）。
  const followupLeaseSeconds = Number(process.env.QIYU_FOLLOWUP_LEASE_SECONDS) || 300;
  const followupRepository = new PostgresFollowupRepository({ pool, leaseSeconds: followupLeaseSeconds });
  const imageDeps = buildImageDepsFromEnvironment(process.env);
  // 注销清理用的私有媒体存储：优先 COS，未配置时退回本地开发库（与 API
  // 进程 createApp 的默认 LocalPrivateMediaStore 同一根目录）。
  let mediaStore = null;
  try { mediaStore = createTencentCosPrivateMediaStoreFromEnvironment(process.env) || new LocalPrivateMediaStore(); }
  catch { mediaStore = new LocalPrivateMediaStore(); }
  const cleanupPool = process.env.QIYU_CONTENT_RIGHTS_CLEANUP_DATABASE_URL
    ? new pg.Pool({ connectionString: process.env.QIYU_CONTENT_RIGHTS_CLEANUP_DATABASE_URL, max: 1 })
    : null;
  const cleanupWorker = cleanupPool && imageDeps
    ? new ContentRightsCleanupWorker({ repository: new PostgresContentRightsCleanupRepository({ pool: cleanupPool }), imageStore: imageDeps.imageStore })
    : null;

  async function discoverAccounts(sql, params = []) {
    const result = await pool.query(sql, params);
    return result.rows.map((row) => row.account_id);
  }

  async function drainExtractions(accountId) {
    let extractions = 0;
    for (let round = 0; round < 20; round += 1) {
      const outcome = await store.withAccountTransaction(accountId, async (scoped) => {
        const extractionResult = lifeEventExtractor ? await runNextLifeEventExtractionJob({ store: scoped, extractionGenerator: lifeEventExtractor, now: new Date() }) : { state: 'SKIPPED_NO_MODEL' };
        if (extractionResult.state === 'COMPLETED') extractions += 1;
        if (extractionResult.state === 'FAILED') console.warn(`[worker] 账户 ${accountId} 提取任务 ${extractionResult.job_id} 已重试耗尽（FAILED 留表待人工处理）`);
        return extractionResult.state === 'IDLE' || extractionResult.state === 'SKIPPED_NO_MODEL';
      });
      if (outcome) break;
    }
    return { extractions };
  }

  // 图片任务推进：与 HTTP refresh 共用 ./domain/image-job-advance 状态机。
  // 权益服务由请求作用域 store 挂载（同 API 进程），提交/回滚语义一致。
  async function advanceImageJobs(accountId) {
    let advanced = 0;
    await store.withAccountTransaction(accountId, async (scoped) => {
      const account = [...scoped.accounts.values()][0];
      if (!account) return;
      const pending = [...scoped.mediaJobs.values()]
        .filter((job) => job.type === 'IMAGE_GENERATION' && ['PENDING', 'RUNNING'].includes(job.state))
        .sort((left, right) => String(left.created_at).localeCompare(String(right.created_at)));
      for (const job of pending) {
        await advanceImageJob(scoped, account, job, { ...imageDeps, imageResultFetcher: fetchTencentGeneratedImage, imageEntitlementService: scoped.mediaEntitlementService || null });
        advanced += 1;
        if (['COMPLETED', 'FAILED', 'BLOCKED'].includes(job.state)) console.log(`[worker] 图片任务 ${job.job_id} → ${job.state}`);
      }
    });
    return advanced;
  }

  // 保留期清理（PG 版，与内存模式 runRetentionSweep 同一领域函数）。
  async function sweepRetention(accountId) {
    let swept = 0;
    await store.withAccountTransaction(accountId, async (scoped) => {
      const result = runRetentionSweep(scoped, new Date());
      swept += result.accounts.reduce((total, item) => total + item.expired_message_count, 0) + result.expired_asr_input_assets.length;
    });
    return swept;
  }

  async function automaticMemoryPass() {
    const accounts = await discoverAccounts(`
      SELECT account_id FROM (
        SELECT DISTINCT ON (j.account_id) j.account_id, j.available_at
        FROM automatic_memory_jobs j JOIN messages m USING (message_id)
        WHERE j.state IN ('PENDING','PROCESSING')
        ORDER BY j.account_id, m.created_at, j.message_id
      ) head WHERE available_at <= NOW() ORDER BY available_at, account_id LIMIT 4`);
    const outcomes = await Promise.all(accounts.map(async (accountId) => {
      try {
        return (await runAutomaticMemoryBatch({ store, accountId, extract: automaticMemoryExtractor, mode: automaticMemoryMode })).length > 0;
      } catch (error) {
        console.error('[worker] 自动记忆任务处理失败', error.code || error.name);
        return false;
      }
    }));
    return outcomes.some(Boolean);
  }

  let nextTrialBehaviorPurge = 0;
  async function tick() {
    let worked = 0;
    worked += await runMemoryDeletionCleanup({ store, discoverAccounts, embeddingRepository });
    if (Date.now() >= nextTrialBehaviorPurge) {
      try {
        const result = await pool.query(trialBehaviorPurgeSql);
        nextTrialBehaviorPurge = result.rowCount >= 2000 ? 0 : Date.now() + 60 * 60 * 1000;
        worked += result.rowCount;
        if (result.rowCount) console.log(`[worker] 封测浏览明细清理 ${result.rowCount} 项`);
      } catch (error) {
        nextTrialBehaviorPurge = Date.now() + 5 * 60 * 1000;
        console.error('[worker] 封测浏览明细清理失败', error.code || error.name);
      }
    }
    const extractionAccounts = await discoverAccounts(`
      SELECT DISTINCT account_id FROM life_event_extraction_jobs WHERE state = 'PENDING' AND next_attempt_at <= CURRENT_TIMESTAMP`);
    for (const accountId of extractionAccounts) {
      const done = await drainExtractions(accountId).catch((error) => {
        console.error('[worker] 生活事件提取失败',error.code || error.name);
        return { extractions: 0 };
      });
      if (done.extractions > 0) {
        console.log(`[worker] 账户 ${accountId}：生活事件提取 +${done.extractions}`);
        worked += done.extractions;
      }
    }

    let embeddings = 0;
    for (let round = 0; round < 20; round += 1) {
      const outcome = await embeddingRepository.runOnce({
        embeddingProvider: embeddingProvider ? embeddingProvider.embed : deterministicEmbedding,
        modelVersion: embeddingProvider ? embeddingProvider.modelVersion : DEVELOPMENT_EMBEDDING_MODEL_VERSION,
        expectedDimensions: embeddingProvider ? embeddingProvider.dimensions : undefined
      });
      if (outcome.state !== 'COMPLETED') break;
      embeddings += 1;
    }
    if (embeddings > 0) console.log(`[worker] 向量 +${embeddings}`);
    worked += embeddings;

    // 跟进调度（六项能力 A2）：到期任务领取→事务外措辞→短事务发布；每日
    // 一条/静默/竞态防线在 repository 内部（与内存 Worker 同语义）。
    let followups = 0;
    for (let round = 0; round < 20; round += 1) {
      const outcome = await followupRepository.runNext({ composer: followupComposer, workerId: process.env.QIYU_WORKER_ID || 'run-workers' }).catch((error) => {
        console.error('[worker] 跟进调度失败：', error.message);
        return { state: 'FAILED' };
      });
      if (outcome.state !== 'PUBLISHED') break;
      followups += 1;
    }
    if (followups > 0) console.log(`[worker] 跟进调度 +${followups}`);
    worked += followups;

    if (imageDeps) {
      const imageAccounts = await discoverAccounts(`
        SELECT DISTINCT account_id FROM media_jobs
        WHERE type = 'IMAGE_GENERATION' AND state IN ('PENDING', 'RUNNING') AND deleted_at IS NULL`);
      for (const accountId of imageAccounts) {
        const advanced = await advanceImageJobs(accountId).catch((error) => {
          console.error(`[worker] 账户 ${accountId} 图片任务推进失败：`, error.message);
          return 0;
        });
        worked += advanced;
      }
    }

    // Expiring creation sessions remain subject to erasure even when new
    // creations are disabled. The worker needs EXECUTE on the bounded sweep.
    if (process.env.QIYU_ROLE_CREATION_CLEANUP === 'enabled') {
      worked += await require('../src/persistence/postgres-role-creation').sweepRoleCreation(pool);
    }
    const retentionAccounts = await discoverAccounts(`
      SELECT DISTINCT account_id FROM (
        SELECT c.account_id FROM messages m JOIN conversations c ON c.conversation_id = m.conversation_id
        WHERE m.deleted_at IS NULL AND m.retention_expires_at IS NOT NULL AND m.retention_expires_at <= CURRENT_TIMESTAMP
        UNION
        SELECT account_id FROM media_assets
        WHERE deleted_at IS NULL AND type = 'ASR_INPUT_AUDIO' AND state = 'AVAILABLE'
          AND created_at <= CURRENT_TIMESTAMP - INTERVAL '24 hours'
      ) due`);
    for (const accountId of retentionAccounts) {
      const swept = await sweepRetention(accountId).catch((error) => {
        console.error(`[worker] 账户 ${accountId} 保留期清理失败：`, error.message);
        return 0;
      });
      if (swept > 0) console.log(`[worker] 账户 ${accountId}：保留期清理 ${swept} 项`);
      worked += swept;
    }

    // 账户注销生产清理（P0 删除编排）：CLOSING 账户逐个推进到 COMPLETED/CLOSED。
    const closingAccounts = await discoverAccounts(`
      SELECT DISTINCT a.account_id FROM accounts a
      JOIN deletion_jobs d ON d.account_id = a.account_id AND d.scope = 'ACCOUNT'
        AND d.state NOT IN ('COMPLETED', 'CANCELLED') AND d.deleted_at IS NULL
      WHERE a.account_status = 'CLOSING'`);
    for (const accountId of closingAccounts) {
      await store.withAccountTransaction(accountId, async (scoped) => {
        const account = [...scoped.accounts.values()][0];
        if (!account) return;
        const job = [...scoped.deletionJobs.values()]
          .filter((item) => item.scope === 'ACCOUNT' && item.state !== 'COMPLETED' && item.state !== 'CANCELLED')
          .sort((left, right) => String(left.created_at).localeCompare(String(right.created_at)))[0];
        if (!job) return;
        await runAccountDeletionCleanup(scoped, account, job, { mediaStore, imageStore: imageDeps?.imageStore || null });
        console.log(`[worker] 账户注销清理 ${job.deletion_job_id} → ${job.state}（${job.physical_cleanup_state}）`);
      }, {lockMemory:true,memoryDeletionScope:true}).catch((error) => console.error(`[worker] 账户 ${accountId} 注销清理失败：`, error.message));
    }

    const notificationAccounts = await discoverAccounts(`
      SELECT account_id FROM accounts
      WHERE account_status IN ('OPEN', 'CLOSING')
         OR EXISTS (SELECT 1 FROM deletion_jobs d WHERE d.account_id = accounts.account_id AND d.scope = 'ACCOUNT' AND d.state = 'COMPLETED')`);
    for (const accountId of notificationAccounts) {
      const scheduled = await store.withAccountTransaction(accountId, async (scoped) => {
        const account = [...scoped.accounts.values()][0];
        return account ? scheduleAccountNotifications(scoped, account, new Date(), { closedTrial: process.env.QIYU_TRIAL_AUTH === 'invite' }).length : 0;
      }).catch((error) => {
        console.error(`[worker] 账户 ${accountId} 通知调度失败：`, error.message);
        return 0;
      });
      if (scheduled > 0) console.log(`[worker] 账户 ${accountId}：通知 +${scheduled}`);
      worked += scheduled;
    }

    // 孤儿通话兜底结清（客户端崩溃/进程重启后越限的 ACTIVE 通话）：越限回合
    // 按 CALL_ENDED 失败结算、落通话记录卡片与一次性摘要（卡片判重，幂等）。
    const activeCallAccounts = await discoverAccounts(`
      SELECT DISTINCT account_id FROM call_sessions WHERE state = 'ACTIVE'`);
    for (const accountId of activeCallAccounts) {
      const reaped = await store.withAccountTransaction(accountId, async (scoped) => {
        const account = [...scoped.accounts.values()][0];
        if (!account) return [];
        return reapExpiredVoiceCalls(scoped, () => account, summaryGenerator);
      }).catch((error) => {
        console.error(`[worker] 账户 ${accountId} 通话兜底结清失败：`, error.message);
        return [];
      });
      if (reaped.length > 0) {
        console.log(`[worker] 账户 ${accountId}：通话兜底结清 ${reaped.length} 场`);
        worked += reaped.length;
      }
    }

    if (cleanupWorker) {
      for (let round = 0; round < 10; round += 1) {
        const outcome = await cleanupWorker.runOnce().catch((error) => {
          console.error('[worker] 内容权利清理失败：', error.message);
          return { state: 'FAILED' };
        });
        if (outcome.state !== 'COMPLETED') break;
        console.log(`[worker] 内容权利清理：${JSON.stringify(outcome)}`);
        worked += 1;
      }
    }

    return worked;
  }

  console.log(`[worker] 独立 Worker 已启动（间隔 ${intervalMs}ms；摘要模型：${summaryGenerator ? 'qwen' : '未配置——跳过摘要队列'}；生活事件提取：${lifeEventExtractor ? `qwen（${lifeEventExtractor.promptVersion}）` : '未配置——跳过提取队列'}；资产向量：${embeddingProvider ? `qwen ${embeddingProvider.modelVersion}（${embeddingProvider.dimensions} 维）` : '确定性开发嵌入'}；图片推进：${imageDeps ? '启用' : '未配置——跳过'}；权利清理：${cleanupWorker ? '启用' : '未配置——跳过'}；跟进调度：${followupComposer ? `qwen（${followupComposer.promptVersion}）` : '模板回退（未配置模型）'}）。`);
  let running = true;
  process.on('SIGINT', () => { running = false; });
  process.on('SIGTERM', () => { running = false; });

  async function runAutomaticMemoryLoop() {
    if (!automaticMemoryExtractor) return;
    while (running) {
      const worked = await automaticMemoryPass().catch((error) => {
        console.error('[worker] 自动记忆队列发现失败', error.code || error.name);
        return false;
      });
      if (once || !running) break;
      await new Promise((resolve) => setTimeout(resolve, worked ? 25 : Math.min(intervalMs, 1000)));
    }
  }
  const memoryLoop = runAutomaticMemoryLoop();
  // Discover work under the summary role. A slow provider or an unavailable
  // summary pool cannot hold the account transaction or block the other queues.
  async function runSummaryLoop() {
    if (!summaryWorker) return;
    while (running) {
      try {
        for (let round=0; running && round<20; round++) {
          const outcome = await summaryWorker.runOnce();
          if (outcome.state === 'IDLE') break;
          if (outcome.state === 'DISABLED') {
            if (outcome.reason) console.warn('[worker] 摘要暂停',outcome.reason);
            return;
          }
          if (outcome.state !== 'COMPLETED') console.warn('[worker] 摘要任务',outcome.state);
        }
      } catch (error) {
        console.error('[worker] 摘要队列失败',error.code || error.name);
      }
      if (once || !running) break;
      await new Promise(resolve=>setTimeout(resolve,intervalMs));
    }
  }
  const summaryLoop = runSummaryLoop();
  async function runMemoryConsolidationLoop() {
    if (!consolidate) return;
    while (running) {
      try {
        await runNextMemoryConsolidation({ pool, store, consolidate });
      } catch (error) {
        console.error('[worker] 记忆整理失败', error.code || error.name);
      }
      if (once || !running) break;
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  }
  const consolidationLoop = runMemoryConsolidationLoop();
  while (running) {
    const pending = await tick().catch((error) => { console.error('[worker] 队列发现失败：', error.message); return 0; });
    if (once) break;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
    if (pending === 0) continue;
  }

  await Promise.all([memoryLoop, consolidationLoop, summaryLoop]);
  await Promise.all([pool.end(), store.pool.end(), ...(summaryPool ? [summaryPool.end()] : []), ...(cleanupPool ? [cleanupPool.end()] : [])]);
  console.log('[worker] 已退出。');
}

main().catch((error) => { console.error('[worker] 启动失败：', error.message); process.exit(1); });
