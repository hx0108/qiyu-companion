'use strict';

const { invalidateAssetEmbedding } = require('./asset-embedding-worker');
// 数据删除编排（P0，PRD 7.0/9.3 AC-15）：注销不再只是"在线停用"，而是
//   1) 请求时登记逐数据域删除账本（deletion_targets，含对象级回执）；
//   2) 独立清理 Worker 把账户推进到 COMPLETED：消息/摘要/候选/关系资产/
//      向量/媒体对象/OC 原文全部清理，写回执与备份截止期；
//   3) 回执对用户可见（GET /deletion-jobs/:id 含 targets 与 receipt）；
//   4) 恢复演练按删除账本重放（scripts/run-deletion-ledger-replay.js）。
// 若清理半途失败：目标账本保留 FAILED 项与 attempts，Worker 下一轮重试；
// 绝不把失败目标报告为已完成（与 content-rights 清理同一原则）。

// 硬删除登记：删内存 Map 并记录 id（PG 模式 flush 据此发 DELETE；内存
// 模式忽略登记）。不得改用 syncRows 全局 remove 回调——部分加载表会把
// DB 终态行误删。
function hardDelete(store, collection, key) {
  store[collection].delete(key);
  store.pendingHardDeletes?.[collection]?.add(key);
}

const RECEIPT_VERSION = 'qiyu-deletion-receipt-v1';
const BACKUP_RETENTION_DAYS = 30;

const ACCOUNT_DOMAIN_TARGETS = Object.freeze([
  'COMPANION_SHARE_GRANTS',
  'COMPANION_ROOM_SUMMARIES', 'MESSAGES', 'CONVERSATION_SUMMARIES', 'MEMORY_CANDIDATES',
  'RELATIONSHIP_ASSETS', 'RELATIONSHIP_ASSET_EMBEDDINGS', 'OC_IMPORTS',
  // 六项能力 A1（迁移 063/064）：事件投影/提取任务/引用快照随注销清理。
  'LIFE_EVENTS', 'LIFE_EVENT_EXTRACTION_JOBS', 'MESSAGE_MEMORY_REFS',
  // 六项能力 A2 补欠账（迁移 065）：跟进许可/任务/每日槽位随注销清理。
  'FOLLOWUP_GRANTS', 'FOLLOWUP_JOBS', 'PROACTIVE_DAILY_SLOTS',
  // 六项能力 A3（迁移 066/067）：计划/步骤/卡片身份/审批记录随注销清理。
  'COMPANION_PLANS', 'COMPANION_PLAN_STEPS', 'ARTIFACT_CARDS', 'ACTION_REQUESTS',
  'COMPANION_ACTIVITIES', 'COMPANION_ACTIVITY_ACTIONS', 'COMPANION_ACTIVITY_MESSAGES',
  'COMPANION_JOURNAL_ENTRIES', 'COMPANION_JOURNAL_SOURCES', 'COMPANION_JOBS',
  'COMPANION_ROOMS', 'COMPANION_ROOM_TURNS', 'COMPANION_ROOM_MESSAGES', 'COMPANION_ROOM_ACTIONS', 'COMPANION_ROOM_EVENTS'
]);

function registerDeletionTargets(store, deletionJob, targets, now = new Date().toISOString()) {
  const created = [];
  for (const target of targets) {
    const entry = {
      deletion_target_id: store.next('dlt'), deletion_job_id: deletionJob.deletion_job_id,
      account_id: deletionJob.account_id, target_type: target.target_type, target_ref: target.target_ref || 'ALL',
      state: 'PENDING', attempts: 0, provider_receipt: null, last_error_code: null,
      created_at: now, updated_at: now
    };
    store.deletionTargets.set(entry.deletion_target_id, entry);
    created.push(entry);
  }
  return created;
}

function findDeletionTarget(store, deletionJob, targetType, targetRef = 'ALL') {
  return [...store.deletionTargets.values()].find((target) => target.deletion_job_id === deletionJob.deletion_job_id && target.target_type === targetType && target.target_ref === targetRef);
}

function completeDeletionTarget(store, deletionJob, targetType, targetRef, receipt = null, now = new Date().toISOString()) {
  const target = findDeletionTarget(store, deletionJob, targetType, targetRef);
  if (!target) return null;
  target.state = 'COMPLETED';
  target.attempts += 1;
  target.last_error_code = null;
  target.provider_receipt = typeof receipt === 'string' ? receipt : receipt ? JSON.stringify(receipt) : target.provider_receipt;
  target.updated_at = now;
  return target;
}

function failDeletionTarget(store, deletionJob, targetType, targetRef, errorCode, now = new Date().toISOString()) {
  const target = findDeletionTarget(store, deletionJob, targetType, targetRef);
  if (!target) return null;
  target.state = 'FAILED';
  target.attempts += 1;
  target.last_error_code = String(errorCode || 'CLEANUP_FAILED').slice(0, 128);
  target.updated_at = now;
  return target;
}

// 账户注销生产清理：在账户作用域 store 内执行（内存模式由进程内 Worker、
// PG 模式由独立 Worker 的 withAccountTransaction 调用）。幂等——重放安全。
async function runAccountDeletionCleanup(store, account, deletionJob, { mediaStore = null, imageStore = null, now = new Date() } = {}) {
  if (deletionJob.scope !== 'ACCOUNT') throw new Error('runAccountDeletionCleanup requires an ACCOUNT-scope deletion job');
  if (deletionJob.state === 'COMPLETED') return deletionJob;
  if (account.account_status !== 'CLOSING' && account.account_status !== 'CLOSED') return deletionJob;
  const accountId = account.account_id;
  const nowIso = now.toISOString();
  const memory=store.memoryV41State?.get(accountId);
  if (store.memoryV41GuardedId===accountId && !memory) throw Error('MEMORY_SCOPE_UNAVAILABLE');
  // Voice authorization records are read-only to qiyu_app. Never sign account
  // deletion complete while a binding remains; do this before external deletes.
  if(store.client){
    const moderationTable=await store.client.query("SELECT to_regclass('public.companion_room_input_moderation') AS name");
    if(moderationTable.rows[0]?.name){const records=await store.client.query('SELECT count(*)::int n FROM companion_room_input_moderation WHERE account_id=$1',[accountId]);if(records.rows[0].n)throw Object.assign(Error('ACCOUNT_CLEANUP_ROOM_MODERATION_REQUIRED'),{code:'ACCOUNT_CLEANUP_ROOM_MODERATION_REQUIRED'});}
    const table=await store.client.query("SELECT to_regclass('public.character_voice_bindings') AS name");
    if(table.rows[0]?.name){const bindings=await store.client.query('SELECT count(*)::int n FROM character_voice_bindings WHERE account_id=$1',[accountId]);if(bindings.rows[0].n)throw Object.assign(Error('ACCOUNT_CLEANUP_VOICE_BINDING_REQUIRED'),{code:'ACCOUNT_CLEANUP_VOICE_BINDING_REQUIRED'});}
  }

  // These collections are loaded by exact id on normal requests. PG must delete
  // the entire account scope, including rows absent from this request snapshot.
  const interactionCollections = {
    companionRoomSummaries: 'COMPANION_ROOM_SUMMARIES',
    companionShareGrants: 'COMPANION_SHARE_GRANTS',
    companionActivities: 'COMPANION_ACTIVITIES',
    companionActivityActions: 'COMPANION_ACTIVITY_ACTIONS',
    companionActivityMessages: 'COMPANION_ACTIVITY_MESSAGES',
    companionJournalEntries: 'COMPANION_JOURNAL_ENTRIES',
    companionJournalSources: 'COMPANION_JOURNAL_SOURCES',
    companionJobs: 'COMPANION_JOBS',
    companionRooms: 'COMPANION_ROOMS', companionRoomTurns: 'COMPANION_ROOM_TURNS',
    companionRoomMessages: 'COMPANION_ROOM_MESSAGES', companionRoomActions: 'COMPANION_ROOM_ACTIONS',
    companionRoomEvents: 'COMPANION_ROOM_EVENTS'
  };
  for (const [collection, target] of Object.entries(interactionCollections)) {
    for (const [key, item] of store[collection] ?? []) {
      if (item.account_id === accountId) store[collection].delete(key);
    }
    completeDeletionTarget(store, deletionJob, target, undefined, { deleted_domain: target.toLowerCase(), completed_at: nowIso }, nowIso);
  }
  store.pendingInteractionAccountDeletion = accountId;

  // Keep a closed scope as the rollback barrier. No former permissions,
  // notices, controls, structured evidence or tasks survive account cleanup.
  if (memory && (!store.client || store.memoryV41Lock!=null)) {
    for (const key of ['modes','evidence','controls','continuations','attempts','relations']) memory[key].clear();
    memory.grant++;
    memory.categories=[];
    memory.categoryGrants={};
    memory.paused=true;
    memory.revision++;
    memory.boundary++;
    delete memory.notice;
    delete memory.clearPreview;
  }

  // 1) 原始消息：物理删除（30/90 天保留期在注销面前即刻失效）。
  for (const [messageId, message] of [...store.messages]) {
    const conversation = store.conversations.get(message.conversation_id);
    if (conversation && conversation.account_id === accountId) store.messages.delete(messageId);
  }
  completeDeletionTarget(store, deletionJob, 'MESSAGES', undefined, { deleted_domain: 'messages', completed_at: nowIso }, nowIso);

  // 2) 派生摘要：请求时已 INVALIDATED（在线召回已停）；此处物理移除。
  for (const [summaryId, summary] of [...store.conversationSummaries]) {
    if (summary.account_id === accountId) store.conversationSummaries.delete(summaryId);
  }
  completeDeletionTarget(store, deletionJob, 'CONVERSATION_SUMMARIES', undefined, { deleted_domain: 'conversation_summaries', completed_at: nowIso }, nowIso);

  // 3) 候选记忆：标记删除（保留审计轨迹的状态字段）。
  for (const candidate of store.candidates.values()) {
    if (candidate.account_id === accountId && candidate.state !== 'DELETED') { candidate.state = 'DELETED'; candidate.deleted_at = nowIso; }
  }
  completeDeletionTarget(store, deletionJob, 'MEMORY_CANDIDATES', undefined, { deleted_domain: 'memory_candidates', completed_at: nowIso }, nowIso);

  // 4) 关系资产 + 向量：资产置 DELETED；向量下线（PG 模式转交 Embedding Worker）。
  let deferredVectors = 0;
  for (const asset of store.assets.values()) {
    if (asset.account_id !== accountId || asset.state === 'DELETED') continue;
    asset.state = 'DELETED';
    asset.deleted_at = nowIso;
    const cleanup = invalidateAssetEmbedding(store, asset.asset_id, 'account deleted');
    if (cleanup.deferred_to_worker) deferredVectors += 1;
  }
  completeDeletionTarget(store, deletionJob, 'RELATIONSHIP_ASSETS', undefined, { deleted_domain: 'relationship_assets', completed_at: nowIso }, nowIso);
  completeDeletionTarget(store, deletionJob, 'RELATIONSHIP_ASSET_EMBEDDINGS', undefined, { vector_cleanup: deferredVectors > 0 ? 'DEFERRED_TO_EMBEDDING_WORKER' : 'REMOVED_INLINE', deferred_vectors: deferredVectors, completed_at: nowIso }, nowIso);

  // 5) OC 导入原文：删除（导入原文不属于可保留的关系资产）。
  for (const [importId, ocImport] of [...store.ocImports]) {
    if (ocImport.account_id === accountId) store.ocImports.delete(importId);
  }
  completeDeletionTarget(store, deletionJob, 'OC_IMPORTS', undefined, { deleted_domain: 'oc_imports', completed_at: nowIso }, nowIso);

  // 5b) 六项能力 A1：事件投影物理删除、提取任务清空、引用快照清空。资产侧
  // （life_event 类型 relationship_assets）已由第 4 步统一软删。
  for (const [eventId, event] of [...(store.lifeEvents ?? new Map())]) {
    if (event.account_id === accountId) hardDelete(store, 'lifeEvents', eventId);
  }
  completeDeletionTarget(store, deletionJob, 'LIFE_EVENTS', undefined, { deleted_domain: 'life_events', completed_at: nowIso }, nowIso);
  for (const [jobId, job] of [...(store.lifeEventExtractionJobs ?? new Map())]) {
    if (job.account_id === accountId) hardDelete(store, 'lifeEventExtractionJobs', jobId);
  }
  completeDeletionTarget(store, deletionJob, 'LIFE_EVENT_EXTRACTION_JOBS', undefined, { deleted_domain: 'life_event_extraction_jobs', completed_at: nowIso }, nowIso);
  for (const [refId, ref] of [...(store.messageMemoryRefs ?? new Map())]) {
    if (ref.account_id === accountId) hardDelete(store, 'messageMemoryRefs', refId);
  }
  completeDeletionTarget(store, deletionJob, 'MESSAGE_MEMORY_REFS', undefined, { deleted_domain: 'message_memory_refs', completed_at: nowIso }, nowIso);

  // 5c) 六项能力 A2 补欠账：跟进许可/任务/每日槽位物理删除（事件删除联动
  // 不覆盖注销——注销必须清全部历史行，含已终态审计行）。
  for (const [grantId, grant] of [...(store.followupGrants ?? new Map())]) {
    if (grant.account_id === accountId) hardDelete(store, 'followupGrants', grantId);
  }
  completeDeletionTarget(store, deletionJob, 'FOLLOWUP_GRANTS', undefined, { deleted_domain: 'followup_grants', completed_at: nowIso }, nowIso);
  for (const [jobId, job] of [...(store.followupJobs ?? new Map())]) {
    if (job.account_id === accountId) hardDelete(store, 'followupJobs', jobId);
  }
  completeDeletionTarget(store, deletionJob, 'FOLLOWUP_JOBS', undefined, { deleted_domain: 'followup_jobs', completed_at: nowIso }, nowIso);
  for (const slotKey of [...(store.proactiveDailySlots ?? new Map()).keys()]) {
    if (slotKey.startsWith(`${accountId}:`)) hardDelete(store, 'proactiveDailySlots', slotKey);
  }
  completeDeletionTarget(store, deletionJob, 'PROACTIVE_DAILY_SLOTS', undefined, { deleted_domain: 'proactive_daily_slots', completed_at: nowIso }, nowIso);

  // 5d) 六项能力 A3：计划/步骤/卡片身份/审批记录物理删除（卡片是视图无正文；
  // 审批只留状态行，参数正文本就不落库）。
  for (const [planId, plan] of [...(store.companionPlans ?? new Map())]) {
    if (plan.account_id === accountId) hardDelete(store, 'companionPlans', planId);
  }
  completeDeletionTarget(store, deletionJob, 'COMPANION_PLANS', undefined, { deleted_domain: 'companion_plans', completed_at: nowIso }, nowIso);
  for (const [stepId, step] of [...(store.companionPlanSteps ?? new Map())]) {
    if (step.account_id === accountId) hardDelete(store, 'companionPlanSteps', stepId);
  }
  completeDeletionTarget(store, deletionJob, 'COMPANION_PLAN_STEPS', undefined, { deleted_domain: 'companion_plan_steps', completed_at: nowIso }, nowIso);
  for (const [artifactId, card] of [...(store.artifactCards ?? new Map())]) {
    if (card.account_id === accountId) hardDelete(store, 'artifactCards', artifactId);
  }
  completeDeletionTarget(store, deletionJob, 'ARTIFACT_CARDS', undefined, { deleted_domain: 'artifact_cards', completed_at: nowIso }, nowIso);
  for (const [actionId, action] of [...(store.actionRequests ?? new Map())]) {
    if (action.account_id === accountId) hardDelete(store, 'actionRequests', actionId);
  }
  completeDeletionTarget(store, deletionJob, 'ACTION_REQUESTS', undefined, { deleted_domain: 'action_requests', completed_at: nowIso }, nowIso);

  // 6) 媒体对象：逐对象删除并写对象级回执；任一失败保留 FAILED 供重试。
  // LEDGER_REPLAY 模式（备份恢复重放）只对齐数据库行状态——对象存储与生产
  // 共用同一桶，主库删除时对象已删，重放不得再次外呼。
  const replayOnly = deletionJob.__replay_only === true;
  let objectFailures = 0;
  for (const asset of store.mediaAssets.values()) {
    if (asset.account_id !== accountId || !asset.object_key) continue;
    // 行状态先行对齐（在线即刻不可见）；但失败目标必须允许重试——上一轮
    // 对象删除失败时行已是 DELETED，不能因此跳过。
    const priorTarget = findDeletionTarget(store, deletionJob, 'MEDIA_OBJECT', asset.asset_id);
    if (asset.state === 'DELETED' && priorTarget?.state !== 'FAILED') continue;
    const privateStore = replayOnly ? null : (asset.media_type === 'IMAGE' ? imageStore : mediaStore);
    asset.state = 'DELETED';
    asset.deleted_at = nowIso;
    if (replayOnly) {
      completeDeletionTarget(store, deletionJob, 'MEDIA_OBJECT', asset.asset_id, { replay: 'row-only', object_deletion: 'already-executed-in-primary' }, nowIso);
      continue;
    }
    try {
      if (!privateStore || typeof privateStore.deleteAsset !== 'function') throw new Error('PRIVATE_STORE_UNAVAILABLE');
      await privateStore.deleteAsset(asset.object_key);
      completeDeletionTarget(store, deletionJob, 'MEDIA_OBJECT', asset.asset_id, { object_key: asset.object_key, deleted_at: nowIso }, nowIso);
    } catch (error) {
      objectFailures += 1;
      failDeletionTarget(store, deletionJob, 'MEDIA_OBJECT', asset.asset_id, error.message, nowIso);
    }
  }

  const targets = [...store.deletionTargets.values()].filter((target) => target.deletion_job_id === deletionJob.deletion_job_id);
  const failed = targets.filter((target) => target.state === 'FAILED');
  deletionJob.physical_cleanup_state = failed.length === 0 ? 'PRODUCTION_CLEANUP_COMPLETED' : 'PARTIAL_CLEANUP_OBJECTS_PENDING_RETRY';
  deletionJob.note = failed.length === 0
    ? `账户数据已按删除账本清理（消息、摘要、候选、关系资产、向量、OC 原文、媒体对象、生活事件、提取任务、引用快照、跟进许可/任务/槽位、计划与步骤、卡片身份、审批记录）。备份最长保留至截止期后自动清除；供应商侧留存按合同删除条款执行。`
    : `${failed.length} 个删除目标失败（保留重试）；其余目标已清理。未把失败目标报告为完成。`;
  deletionJob.backup_deadline = new Date(now.getTime() + BACKUP_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  deletionJob.receipt_version = RECEIPT_VERSION;
  if (failed.length === 0) {
    deletionJob.state = 'COMPLETED';
    account.account_status = 'CLOSED';
  }
  return deletionJob;
}

// 注销请求时登记的完整账本：数据域目标 + 已存在的媒体对象逐个登记。
function registerAccountDeletionTargets(store, account, deletionJob, now = new Date().toISOString()) {
  const targets = ACCOUNT_DOMAIN_TARGETS.map((targetType) => ({ target_type: targetType, target_ref: 'ALL' }));
  for (const asset of store.mediaAssets.values()) {
    if (asset.account_id === account.account_id && asset.state !== 'DELETED' && asset.object_key) targets.push({ target_type: 'MEDIA_OBJECT', target_ref: asset.asset_id });
  }
  return registerDeletionTargets(store, deletionJob, targets, now);
}

function deletionReceipt(store, deletionJob) {
  const memory = ['CONVERSATION', 'RELATIONSHIP_ASSET', 'LIFE_EVENT'].includes(deletionJob.scope);
  let inconsistent = false;
  const targets = [...store.deletionTargets.values()]
    .filter(target => target.deletion_job_id === deletionJob.deletion_job_id && target.account_id === deletionJob.account_id)
    .map(({ target_type, target_ref, state, attempts, provider_receipt, last_error_code, updated_at }) => {
      if (memory && state === 'COMPLETED') {
        let proof;
        try { proof = JSON.parse(provider_receipt); } catch { proof = null; }
        if (!Number.isFinite(Date.parse(proof?.completed_at)) || proof.vector_state === 'PENDING_WORKER_CLEANUP' || proof.soft_deleted ||
            (target_type === 'RELATIONSHIP_ASSET_EMBEDDINGS' && (!proof.checked || !['VERIFIED_ABSENT', 'REMOVED', 'NOT_INDEXED'].includes(proof.vector_state))) ||
            (proof.cleaned_inline && ['RELATIONSHIP_ASSET','RELATIONSHIP_ASSETS','LIFE_EVENT','MEMORY_CANDIDATES'].includes(target_type))) {
          state = 'PENDING';
          inconsistent = true;
        }
      }
      // Suppression tags belong to the internal ledger, never to a public
      // proof or to a cached client response. Leave the stored record intact.
      if (memory && target_type==='RELATIONSHIP_ASSET' && provider_receipt) {
        try {
          const proof=JSON.parse(provider_receipt);
          if (proof && (Object.hasOwn(proof,'control_v1') || Object.hasOwn(proof,'control_check'))) {
            delete proof.control_v1;
            delete proof.control_check;
            provider_receipt=JSON.stringify(proof);
          }
        } catch { provider_receipt=null; }
      }
      return { target_type, target_ref, state, attempts, provider_receipt, last_error_code, updated_at };
    });
  const completed = targets.filter(target => target.state === 'COMPLETED').length;
  const failed = targets.filter(target => target.state === 'FAILED').length;
  if (memory) {
    const pairs = new Set(targets.map(t => t.target_type + '/' + t.target_ref));
    const required = deletionJob.scope === 'CONVERSATION'
      ? ['MESSAGES', 'MESSAGE_MEMORY_REFS', 'CONVERSATION_SUMMARIES'].map(type => type + '/' + deletionJob.conversation_id)
      : ['RELATIONSHIP_ASSET/' + deletionJob.asset_id];
    if (deletionJob.scope === 'LIFE_EVENT') required.push('LIFE_EVENT/' + deletionJob.event_id);
    for (const target of targets) {
      if (target.target_type === 'RELATIONSHIP_ASSET') required.push('RELATIONSHIP_ASSET_EMBEDDINGS/' + target.target_ref);
    }
    if (required.some(key => !pairs.has(key)) || !Number.isFinite(Date.parse(deletionJob.online_disabled_at)) ||
        (deletionJob.state === 'COMPLETED') !== (completed === targets.length) ||
        (deletionJob.state === 'FAILED') !== (failed > 0)) inconsistent = true;
  }
  return {
    receipt_version: deletionJob.receipt_version || null,
    state: inconsistent ? (failed ? 'FAILED' : 'IN_PROGRESS') : deletionJob.state,
    physical_cleanup_state: inconsistent ? 'NEEDS_REVIEW' : deletionJob.physical_cleanup_state,
    online_disabled_at: deletionJob.online_disabled_at || null,
    backup_deadline: deletionJob.backup_deadline || null,
    progress_verified: !inconsistent, completed_targets: completed, failed_targets: failed,
    pending_targets: targets.length - completed - failed, targets
  };
}

// Compatibility for callers that register the legacy conversation domains.
// New requests register evidence per actual object in memory-deletion.
function registerConversationDeletionTargets(store, account, deletionJob, conversationId, now = new Date().toISOString()) {
  const targets = registerDeletionTargets(store, deletionJob,
    ['MESSAGES','CONVERSATION_SUMMARIES','MEMORY_CANDIDATES','RELATIONSHIP_ASSETS','MESSAGE_MEMORY_REFS','LIFE_EVENT_EXTRACTION_JOBS']
      .map(target_type => ({ target_type, target_ref: conversationId })), now);
  if (deletionJob.state === 'COMPLETED' && !store.assetEmbeddingWritesDeferred) {
    for (const target of targets) completeDeletionTarget(store, deletionJob, target.target_type, conversationId, { cleaned_inline: true, completed_at: now }, now);
  }
  return targets;
}

function replayConversationDeletion(store, account, conversationId, now = new Date().toISOString()) {
  const conversation = store.conversations.get(conversationId);
  if (!conversation || conversation.account_id !== account.account_id) return { applied: false, reason: 'NOT_FOUND' };
  const already = conversation.status === 'DELETED';
  require('./memory-deletion').deleteMemory({ store, account, scope: 'CONVERSATION', id: conversationId, now: new Date(now) });
  return { applied: true, already };
}

// Worker 驱动（内存模式进程内定时器 / PG 模式独立进程共用）：
// 找到本 store 内首个待清理的注销账本并执行，幂等可重入。
async function runNextAccountDeletionCleanup(store, { mediaStore = null, imageStore = null, now = new Date() } = {}) {
  for (const account of store.accounts.values()) {
    if (account.account_status !== 'CLOSING') continue;
    const job = [...store.deletionJobs.values()]
      .filter((item) => item.account_id === account.account_id && item.scope === 'ACCOUNT' && item.state !== 'COMPLETED' && item.state !== 'CANCELLED')
      .sort((left, right) => String(left.created_at).localeCompare(String(right.created_at)))[0];
    if (!job) continue;
    await runAccountDeletionCleanup(store, account, job, { mediaStore, imageStore, now });
    return { state: job.state, deletion_job_id: job.deletion_job_id };
  }
  return { state: 'IDLE' };
}

function startAccountDeletionCleanupWorker(store, deps = {}, { intervalMs = 60_000 } = {}) {
  const timer = setInterval(() => {
    runNextAccountDeletionCleanup(store, deps).catch(() => { /* 本地开发失败不中断服务；生产由 Worker 日志与告警接管。 */ });
  }, intervalMs);
  timer.unref();
  return { stop: () => clearInterval(timer) };
}

module.exports = {
  RECEIPT_VERSION, BACKUP_RETENTION_DAYS, ACCOUNT_DOMAIN_TARGETS,
  registerDeletionTargets, findDeletionTarget, completeDeletionTarget, failDeletionTarget,
  registerAccountDeletionTargets, runAccountDeletionCleanup, deletionReceipt,
  registerConversationDeletionTargets, replayConversationDeletion,
  runNextAccountDeletionCleanup, startAccountDeletionCleanupWorker
};
