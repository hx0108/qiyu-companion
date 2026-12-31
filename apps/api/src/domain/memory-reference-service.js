'use strict';
const { assetExpired, withinAssetWindow, retentionExpired } = require('./memory-validity');
const v41Scope = require('./memory-v41-scope');
const { validRanking } = require('./memory-v41-feedback');

// 本轮记忆引用（六项能力 A1，方案 §4.3）：助手消息发出时把它实际注入上下文
// 的资产/事件固化为一份快照（UNIQUE message_id）。读取时对来源当前状态逐项
// 重验——旧版本、已删除、跨账户的来源只返回不可用标记，不回正文。引用是弱
// 引用：消息保留期物理删除后由 clearExpiredMessageMemoryLinks 清理联动。

const MEMORY_REFS_VERSION = 'memory-refs.v1';
const MEMORY_REFS_CAP = 20;
// Only trusted adapters can attach this receipt. Provider JSON, public API
// projections and object spreads of model-supplied fields cannot forge it.
const SENT_MEMORY_REFS = Symbol('sentMemoryRefs');
const VERIFY_OUTBOUND = Symbol('verifyOutbound');
const VERIFY_LOCAL = Symbol('verifyLocal');

// Capture identities before awaiting retrieval. The symbol survives local
// object spreads (including schema repair) but never enters JSON or a prompt.
function createOutboundMemoryGuard(store, account, conversation, currentId) {
  const accountId = account.account_id;
  const epoch = account.revocation_epoch;
  const scope = v41Scope.snapshot(store,account,conversation);
  const { character_id: characterId, conversation_id: conversationId } = conversation;
  const characterVersion = store.characters.get(characterId)?.version;
  const changed = () => {
    throw Object.assign(new Error('记忆或对话已变化，请重新发送'), { status: 409, code: 'MEMORY_CONTEXT_CHANGED', retryable: false });
  };
  return (pack, ranked = [], history = []) => {
    // Scope verification is independent of the public references switch.
    const refs = pack.memory_refs || [
      ...ranked.map(a => ({ kind: 'ASSET', id: a.asset_id, version: a.version })),
      ...(pack.active_life_events || []).map(e => ({ kind: 'LIFE_EVENT', id: e.event_id, version: e.version }))
    ];
    const ids = new Set(pack.unsummarized_context.map(item => item.source_message_id));
    for (const item of history.slice(history.length - pack.recent_context.length)) ids.add(item.message_id);
    const summary = pack.conversation_summary;
    if (summary) {
      const row = store.conversationSummaries.get(summary.summary_id);
      const first = history.findIndex(m => m.message_id === row?.source_from_id);
      const last = history.findIndex(m => m.message_id === summary.source_to_id);
      if (first < 0 || last < first) changed();
      for (const item of history.slice(first, last + 1)) ids.add(item.message_id);
    }
    const messages = [...ids].map(id => [id, store.messages.get(id)?.version]);
    const check = () => {
      const owner = store.accounts.get(accountId);
      const active = store.conversations.get(conversationId);
      const character = store.characters.get(characterId);
      if (!owner || owner.account_status !== 'OPEN' || owner.revocation_epoch !== epoch ||
          active?.account_id !== accountId || active.character_id !== characterId || active.status !== 'OPEN' || active.deleted_at ||
          retentionExpired(active) || character?.account_id !== accountId || character.status !== 'ACTIVE' ||
          character.deleted_at || character.version !== characterVersion) changed();
      if (scope && !v41Scope.sameScope(scope,v41Scope.snapshot(store,owner,active))) changed();
      if (currentId) {
        const source = store.messages.get(currentId);
        if (source?.conversation_id !== conversationId || source.deleted_at || source.memory_revoked_at || retentionExpired(source)) changed();
      }
      for (const [id, version] of messages) {
        const message = store.messages.get(id);
        if (message?.conversation_id !== conversationId || message.version !== version || message.deleted_at ||
            message.memory_revoked_at || message.memory_refused || message.revoked_at || retentionExpired(message)) changed();
      }
      if (summary) {
        const current = store.conversationSummaries.get(summary.summary_id);
        if (current?.account_id !== accountId || current.conversation_id !== conversationId || current.state !== 'ACTIVE' ||
            current.revocation_epoch !== epoch || current.text !== summary.text || retentionExpired(current) ||
            !require('./memory-v31-rollout').memoryV31Enabled(accountId, 'summaryRead')) changed();
      }
      if (refs.some(ref => !resolveMemoryRef(store, accountId, ref, characterId).available)) changed();
      if (scope && !validRanking(store,pack)) changed();
      require('./private-shared-context').assertPrivateSharedContext(store, owner, active, pack);
    };
    pack[VERIFY_OUTBOUND] = () => store.verifyTurnContext ? Promise.resolve(store.verifyTurnContext()).then(check) : check();
    if (scope) pack[VERIFY_LOCAL] = check;
    return pack;
  };
}

// Allocate slots before serialization. Keep the original ranking across the
// confirmed/automatic split, with room for the top match and active events.
function budgetMemoryRefs(pack, rankedAssets) {
  const required = rankedAssets.filter(asset => ['boundary', 'commitment'].includes(asset.type));
  const keep = new Set(required.map(asset => asset.asset_id));
  if (keep.size > MEMORY_REFS_CAP) {
    throw Object.assign(new Error('必要边界和约定已超出本轮上下文上限，无法安全生成回复。'),
      { status: 503, code: 'SERVICE_LIMITED', retryable: false });
  }
  const ranked = rankedAssets.filter(asset => !keep.has(asset.asset_id));
  if (keep.size < MEMORY_REFS_CAP && ranked.length) keep.add(ranked[0].asset_id);
  if (pack.active_life_events) pack.active_life_events = pack.active_life_events.slice(0, MEMORY_REFS_CAP - keep.size);
  const assetLimit = MEMORY_REFS_CAP - (pack.active_life_events?.length ?? 0);
  for (const asset of ranked) {
    if (keep.size >= assetLimit) break;
    keep.add(asset.asset_id);
  }
  pack.confirmed_assets = pack.confirmed_assets.filter(asset => keep.delete(asset.asset_id));
  pack.automatic_assets = pack.automatic_assets.filter(asset => keep.delete(asset.asset_id));
  return buildMemoryRefs(pack);
}

function replyMemoryRefs(pack, reply) {
  if (reply?.ai_generated === false || !pack?.memory_refs?.length) return [];
  const sent = reply?.[SENT_MEMORY_REFS];
  if (!Array.isArray(sent)) return [];
  return pack.memory_refs.filter(ref => sent.some(item =>
    item.kind === ref.kind && item.id === ref.id && item.version === ref.version));
}

// V4.1 only. Count the final text dispatch, after the common selection
// budget. The exact kind/id/version intersection used for public references
// is also the numerator here. A trusted empty receipt proves full clipping,
// whereas a missing receipt or fixed fallback cannot establish the counts.
function recordRecallDelivery(message, pack, reply, refs, stage) {
  if (!pack?.memory_decision || !Array.isArray(pack.memory_refs)) return;
  const selected = pack.memory_refs.length;
  const outcome = message.ai_generated !== true ? 'FALLBACK' :
    Array.isArray(reply?.[SENT_MEMORY_REFS]) && Array.isArray(refs) ? 'VERIFIED' : 'NO_RECEIPT';
  const sent = outcome === 'VERIFIED' ? refs.length : null;
  // Persist with the assistant's existing retention-bound turn. Do not
  // mutate the shared admission stamp or create a synthetic reference row.
  message.memory_turn = { ...message.memory_turn, recall_delivery: {
    v: 1, stage, outcome, selected, sent, clipped: sent === null ? null : selected - sent
  } };
}

// 从本轮 contextPack 构建引用集（P1.7 起 confirmed_assets 携带 asset_id、
// 新增 active_life_events）。上限 20 项，超出按数组序截断（调用方已按召回
// 权重排序，排最后的先丢）。
function buildMemoryRefs(contextPack) {
  const refs = [];
  const assets = [...(Array.isArray(contextPack?.confirmed_assets) ? contextPack.confirmed_assets : []), ...(Array.isArray(contextPack?.automatic_assets) ? contextPack.automatic_assets : [])];
  for (const asset of assets) {
    if (refs.length >= MEMORY_REFS_CAP) break;
    if (!asset?.asset_id) continue;
    refs.push({ kind: 'ASSET', id: asset.asset_id, version: asset.version ?? 1 });
  }
  const events = Array.isArray(contextPack?.active_life_events) ? contextPack.active_life_events : [];
  for (const event of events) {
    if (refs.length >= MEMORY_REFS_CAP) break;
    if (!event?.event_id) continue;
    refs.push({ kind: 'LIFE_EVENT', id: event.event_id, version: event.version ?? 1 });
  }
  return refs;
}

// 落库一条助手消息的引用快照。空引用不落行（读取侧无记录=空列表）。
// 同一消息重复写入按 message_id 覆盖（内存实现为删旧插新，PG 侧 ON CONFLICT）。
function recordMessageMemoryRefs({ store, account, conversation, message, refs, contextBundleVersion = MEMORY_REFS_VERSION, now = new Date() } = {}) {
  if (!message?.message_id || !Array.isArray(refs) || refs.length === 0) return null;
  if (v41Scope.enabled(account.account_id)) {
    const p=v41Scope.state(store,account.account_id);
    for (const ref of refs) {
      const usage=p.attempts.get(ref.id);
      if (ref.kind==='ASSET' && usage?.kind==='FEEDBACK' && usage.version===ref.version &&
          usage.conversation_id===conversation.conversation_id && usage.outcome==='UNKNOWN') {
        usage.outcome='SENT';
        usage.sent_reply_id=message.message_id;
      }
    }
  }
  for (const [refId, record] of [...store.messageMemoryRefs]) {
    if (record.message_id === message.message_id) store.messageMemoryRefs.delete(refId);
  }
  const record = {
    ref_id: store.next('mmref'), message_id: message.message_id,
    account_id: account.account_id, character_id: conversation?.character_id ?? message.character_id ?? null,
    conversation_id: conversation?.conversation_id ?? message.conversation_id ?? null,
    refs_json: { refs: refs.slice(0, MEMORY_REFS_CAP) },
    context_bundle_version: contextBundleVersion,
    created_at: now.toISOString()
  };
  store.messageMemoryRefs.set(record.ref_id, record);
  return record;
}

// 逐项对来源当前状态解析。available:false 的项绝不回正文（display_text/title），
// 只带 reason 与（若存在）当前版本线索，前端引导用户去看当前值。
function blockedMemorySource(store, item) {
  if (!item || item.deleted_at || item.revoked_at || item.memory_revoked_at || item.memory_refused ||
      ['OPEN', 'RESOLVED_NEW'].includes(item.fact_conflict)) return true;
  const candidate = item.source_candidate_id && store.candidates?.get(item.source_candidate_id);
  const sources = [item.source_message_id, item.automatic_source_message_id, candidate?.source_message_id,
    candidate?.normalized_value?.context_message_id, item.value?.context_message_id];
  return sources.some(id => {
    const message = id && store.messages?.get(id);
    // Independent confirmed records can outlive raw chat retention.
    if (!message) return false;
    const conversation = store.conversations?.get(message.conversation_id);
    return message.deleted_at || message.memory_revoked_at || message.memory_refused || message.revoked_at ||
      (conversation && (conversation.deleted_at || conversation.status === 'DELETED' || conversation.account_id !== item.account_id ||
        conversation.character_id !== item.character_id));
  });
}

function resolveMemoryRef(store, accountId, ref, characterId = null) {
  const unavailable = { kind: ref?.kind, id: ref?.id, version: ref?.version ?? null, available: false, reason: 'MISSING' };
  if (ref?.kind === 'LIFE_EVENT') {
    const event = store.lifeEvents?.get(ref.id);
    if (!event || event.account_id !== accountId || (characterId && event.character_id !== characterId)) return unavailable;
    if (event.deleted_at) return { kind: 'LIFE_EVENT', id: ref.id, version: ref.version ?? null, available: false, reason: 'DELETED' };
    if (ref.version !== undefined && ref.version !== null && ref.version !== event.version) {
      return { kind: 'LIFE_EVENT', id: ref.id, version: ref.version, available: false, reason: 'SUPERSEDED', current_version: event.version };
    }
    const asset = store.assets.get(event.current_asset_id);
    if (event.domain === 'FICTIONAL_SHARED' || blockedMemorySource(store, event) || blockedMemorySource(store, asset) || !v41Scope.readableAsset(store,asset) ||
        asset.account_id !== accountId || asset.character_id !== event.character_id || asset.state !== 'ACTIVE' ||
        asset.version !== event.asset_version || !withinAssetWindow(asset)) return unavailable;
    return { kind: 'LIFE_EVENT', id: event.event_id, version: event.version, available: true, reason: null, title: event.title, status: event.status, scheduled_at: event.scheduled_at ?? null, time_precision: event.time_precision };
  }
  if (ref?.kind === 'ASSET') {
    const asset = store.assets.get(ref.id);
    if (!asset || asset.account_id !== accountId || (characterId && asset.character_id !== characterId)) return unavailable;
    if (asset.state === 'DELETED') return { kind: 'ASSET', id: ref.id, version: ref.version ?? null, available: false, reason: 'DELETED' };
    if (assetExpired(asset)) return { kind: 'ASSET', id: ref.id, version: ref.version ?? null, available: false, reason: 'EXPIRED' };
    if (asset.state === 'SUPERSEDED') return { kind: 'ASSET', id: ref.id, version: ref.version ?? null, available: false, reason: 'SUPERSEDED', current_asset_id: asset.superseded_by ?? null };
    if (ref.version !== undefined && ref.version !== null && ref.version !== asset.version) {
      return { kind: 'ASSET', id: ref.id, version: ref.version, available: false, reason: 'SUPERSEDED', current_version: asset.version };
    }
    if (asset.state !== 'ACTIVE' || blockedMemorySource(store, asset) || !withinAssetWindow(asset) || !v41Scope.readableAsset(store,asset)) return unavailable;
    return { kind: 'ASSET', id: asset.asset_id, version: asset.version, available: true, reason: null, display_text: asset.display_text, type: asset.type, origin: asset.origin || 'USER_CONFIRMED' };
  }
  return { kind: ref?.kind ?? 'UNKNOWN', id: ref?.id ?? null, version: ref?.version ?? null, available: false, reason: 'UNSUPPORTED' };
}

// GET /messages/{messageId}/memory-references。跨账户/不存在统一 null，
// 由路由层转 404 RESOURCE_NOT_FOUND。
function messageMemoryReferences({ store, accountId, messageId }) {
  const record = [...store.messageMemoryRefs.values()].find((item) => item.message_id === messageId && item.account_id === accountId);
  if (!record) return null;
  const character = store.characters?.get(record.character_id);
  const reply = store.messages?.get(messageId);
  const conversation = store.conversations?.get(record.conversation_id);
  if (!record.character_id || (character && (character.account_id !== accountId || character.deleted_at || character.status !== 'ACTIVE')) ||
      reply?.deleted_at || (reply && reply.conversation_id !== record.conversation_id) ||
      (reply && (!conversation || !character)) ||
      (conversation && (conversation.account_id !== accountId || conversation.character_id !== record.character_id || conversation.deleted_at ||
        conversation.status === 'DELETED'))) return null;
  const refs = Array.isArray(record.refs_json?.refs) ? record.refs_json.refs : [];
  return {
    message_id: record.message_id,
    context_bundle_version: record.context_bundle_version,
    created_at: record.created_at,
    references: refs.map(ref => {
      const result = resolveMemoryRef(store, accountId, ref, record.character_id);
      if (!result.available || (!reply?.memory_revoked_at && !reply?.memory_refused)) return result;
      return { kind: ref.kind, id: ref.id, version: ref.version, available: false, reason: 'MISSING' };
    })
  };
}

// 消息保留期到期联动（retention sweep 调用）：
// 1) 引用快照删除；2) 事件 source_message_id 置空（事件本体保留）；
// 3) 挂在这些消息上的候选 → EXPIRED；4) 未跑的提取任务 → CANCELLED。
function clearExpiredMessageMemoryLinks({ store, expiredMessageIds, now = new Date() } = {}) {
  const ids = new Set(expiredMessageIds ?? []);
  if (ids.size === 0) return { refs_removed: 0, sources_cleared: 0, candidates_expired: 0, jobs_cancelled: 0 };
  const nowIso = now.toISOString();
  let refsRemoved = 0;
  for (const [refId, record] of [...store.messageMemoryRefs]) {
    if (ids.has(record.message_id)) { store.messageMemoryRefs.delete(refId); refsRemoved += 1; }
  }
  let sourcesCleared = 0;
  for (const event of store.lifeEvents?.values() ?? []) {
    if (event.source_message_id && ids.has(event.source_message_id)) {
      event.source_message_id = null;
      event.updated_at = nowIso;
      sourcesCleared += 1;
    }
  }
  let candidatesExpired = 0;
  for (const candidate of store.candidates.values()) {
    if (candidate.source_message_id && ids.has(candidate.source_message_id) && candidate.state === 'CANDIDATE') {
      candidate.state = 'EXPIRED';
      candidatesExpired += 1;
    }
  }
  let jobsCancelled = 0;
  for (const job of store.lifeEventExtractionJobs?.values() ?? []) {
    if (ids.has(job.message_id) && ['PENDING', 'PROCESSING'].includes(job.state)) {
      job.state = 'CANCELLED';
      job.completed_at = nowIso;
      job.last_error = 'source message retention expired';
      jobsCancelled += 1;
    }
  }
  return { refs_removed: refsRemoved, sources_cleared: sourcesCleared, candidates_expired: candidatesExpired, jobs_cancelled: jobsCancelled };
}

module.exports = { MEMORY_REFS_VERSION, MEMORY_REFS_CAP, SENT_MEMORY_REFS, VERIFY_OUTBOUND, VERIFY_LOCAL, createOutboundMemoryGuard, budgetMemoryRefs, replyMemoryRefs, recordRecallDelivery, buildMemoryRefs, recordMessageMemoryRefs, messageMemoryReferences, resolveMemoryRef, blockedMemorySource, clearExpiredMessageMemoryLinks };
