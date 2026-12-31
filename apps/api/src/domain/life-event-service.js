'use strict';

const { enqueueAssetEmbedding, invalidateAssetEmbedding } = require('./asset-embedding-worker');
const { validateLifeEventCandidateOutput, validateLifeEventRevisionFields } = require('./life-event-schema');

// 生活事件投影（六项能力 A1，方案 §4.1）的唯一写者。语义事实源仍是
// relationship_assets 版本链（type='life_event'），life_events 只是已确认事件
// 的可查询投影与生命周期记录——除本模块外任何代码不得写 store.lifeEvents。

const LIFE_EVENT_LIST_DEFAULT = 20;
const LIFE_EVENT_LIST_MAX = 50;

// 与 app.js 的 apiError 同语义（status/code/expose），让路由层 catch-all 直接透出。
function httpError(status, code, message, details) {
  const error = new Error(message);
  Object.assign(error, { status, code, expose: true, details });
  return error;
}

function schemaError(errors) {
  const missingFields = errors.map((item) => item.field);
  return httpError(400, 'VALIDATION_ERROR', `生活事件字段不合法：${errors.map((item) => `${item.field} ${item.reason}`).join('；')}`, { missing_fields: missingFields, field_errors: errors });
}

// 候选 normalized_value.life_event 的受控读取（提取 Worker 写入，此处不信形状）。
function candidateControlledValue(candidate) {
  const raw = candidate?.normalized_value?.life_event;
  const validation = validateLifeEventCandidateOutput(raw ?? {});
  if (!validation.valid) throw schemaError(validation.errors);
  return validation.value;
}

function formatScheduledAt(scheduledAt, timePrecision) {
  if (!scheduledAt) return '';
  const date = new Date(scheduledAt);
  if (timePrecision === 'MINUTE') {
    const packed = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')} ${String(date.getUTCHours()).padStart(2, '0')}:${String(date.getUTCMinutes()).padStart(2, '0')} UTC`;
    return `（${packed}）`;
  }
  return `（${date.toISOString().slice(0, 10)}）`;
}

function lifeEventDisplayText(controlled) {
  const prefix = controlled.domain === 'FICTIONAL_SHARED' ? '共同虚构' : '生活事件';
  return `${prefix}：${controlled.title}${formatScheduledAt(controlled.scheduled_at, controlled.time_precision)}`;
}

// 确认候选时固化受控字段并建资产，事件能力开启时另写投影（version=1）。
// editedFields 为 confirm-edited 提交的完整 body.life_event（缺字段按候选值校验）。
// 由 resolveCandidate 在候选状态机校验后调用，此处不再重复候选状态判断。
function confirmLifeEventFromCandidate({ store, account, candidate, editedFields = null, project = true, now = new Date() } = {}) {
  const base = candidateControlledValue(candidate);
  let controlled = base;
  if (editedFields !== null) {
    // confirm-edited：以候选受控值为底、合并用户修订后整体重校验（不允许只改
    // 展示文本而留旧时间——修订后的字段集必须整体合法）。
    const merged = {
      title: editedFields.title ?? base.title,
      event_kind: editedFields.event_kind ?? base.event_kind,
      domain: editedFields.domain ?? base.domain,
      domain_change_confirmed: editedFields.domain_change_confirmed,
      scheduled_at: editedFields.scheduled_at ?? base.scheduled_at,
      timezone: editedFields.timezone ?? base.timezone,
      status: editedFields.status ?? base.status,
      // 含糊候选的"待补时间"标记只在用户没给出确切日期时预置；给了日期由
      // schema 的"补全即解除"规则处理。
      clarification_required: editedFields.clarification_required ?? (base.needs_time_confirmation && editedFields.scheduled_at === undefined ? true : undefined)
    };
    const revision = validateLifeEventRevisionFields(merged, {
      current: { ...base, clarification_required: base.needs_time_confirmation }
    });
    if (!revision.ok) throw schemaError(revision.errors);
    controlled = { ...base, ...revision.value };
  }
  const displayText = editedFields === null
    ? (candidate.display_text || lifeEventDisplayText(controlled))
    : lifeEventDisplayText(controlled);
  const nowIso = now.toISOString();
  const normalizedValue = {
    text: displayText,
    life_event: {
      domain: controlled.domain, event_kind: controlled.event_kind, title: controlled.title,
      scheduled_at: controlled.scheduled_at ?? null, timezone: controlled.timezone ?? null,
      time_precision: controlled.time_precision, status: controlled.status ?? 'PLANNED',
      // 修订路径以合并后的 clarification_required 为准（补全日期即解除）；
      // 直接确认路径保留候选的"待补时间"判定。
      needs_time_confirmation: editedFields === null
        ? base.needs_time_confirmation === true
        : controlled.clarification_required === true
    }
  };
  const asset = {
    asset_id: store.next('ras'), account_id: account.account_id, character_id: candidate.character_id,
    type: 'life_event', value: normalizedValue, display_text: displayText, state: 'ACTIVE', version: 1,
    index_state: 'PENDING', origin: 'USER_CONFIRMED', source_candidate_id: candidate.candidate_id, created_at: nowIso
  };
  store.assets.set(asset.asset_id, asset);
  enqueueAssetEmbedding({ store, asset });
  if (!project) return { asset, event: null };
  const event = {
    event_id: store.next('levt'), account_id: account.account_id, character_id: candidate.character_id,
    current_asset_id: asset.asset_id, asset_version: asset.version, version: 1,
    domain: normalizedValue.life_event.domain, event_kind: normalizedValue.life_event.event_kind,
    title: normalizedValue.life_event.title, scheduled_at: normalizedValue.life_event.scheduled_at,
    timezone: normalizedValue.life_event.timezone, time_precision: normalizedValue.life_event.time_precision,
    status: normalizedValue.life_event.status,
    clarification_required: normalizedValue.life_event.needs_time_confirmation,
    source_message_id: candidate.source_message_id ?? null,
    created_at: nowIso, updated_at: nowIso, deleted_at: null
  };
  store.lifeEvents.set(event.event_id, event);
  return { asset, event };
}

function publicLifeEvent(event) {
  return {
    event_id: event.event_id, character_id: event.character_id,
    current_asset_id: event.current_asset_id, asset_version: event.asset_version, version: event.version,
    domain: event.domain, event_kind: event.event_kind, title: event.title,
    scheduled_at: event.scheduled_at, timezone: event.timezone, time_precision: event.time_precision,
    status: event.status, clarification_required: event.clarification_required === true,
    source_message_id: event.source_message_id ?? null,
    created_at: event.created_at, updated_at: event.updated_at
  };
}

function findLifeEvent(store, accountId, eventId) {
  const event = store.lifeEvents.get(eventId);
  if (!event || event.account_id !== accountId || event.deleted_at) return null;
  return event;
}

function getLifeEvent({ store, accountId, eventId }) {
  const event = findLifeEvent(store, accountId, eventId);
  if (!event) throw httpError(404, 'RESOURCE_NOT_FOUND', '生活事件不存在');
  return publicLifeEvent(event);
}

// 列表：updated_at 新→旧稳定排序，cursor = 上一页最后一条 event_id，隐藏已删除。
function listLifeEvents({ store, accountId, characterId = null, cursor = null, limit = LIFE_EVENT_LIST_DEFAULT }) {
  const size = Number.isInteger(limit) ? Math.min(Math.max(limit, 1), LIFE_EVENT_LIST_MAX) : LIFE_EVENT_LIST_DEFAULT;
  const items = [...store.lifeEvents.values()]
    .filter((event) => event.account_id === accountId && !event.deleted_at)
    .filter((event) => !characterId || event.character_id === characterId)
    .sort((left, right) => (left.updated_at === right.updated_at ? String(right.event_id).localeCompare(String(left.event_id)) : left.updated_at < right.updated_at ? 1 : -1));
  const startIndex = cursor ? items.findIndex((event) => event.event_id === cursor) + 1 : 0;
  const page = items.slice(startIndex, startIndex + size);
  const nextCursor = startIndex + size < items.length ? page.at(-1).event_id : null;
  return { events: page.map(publicLifeEvent), next_cursor: nextCursor };
}

// 修订（PATCH）：旧资产转 SUPERSEDED、新资产接链（复用 reviseAsset 语义），
// 投影 version+1。日期经过不自动改完成状态——status 只随显式 PATCH 变化。
function reviseLifeEvent({ store, account, event, patch, expectedVersion, now = new Date() } = {}) {
  if (event.deleted_at) throw httpError(409, 'STATE_TRANSITION_INVALID', '生活事件已删除，不能修订');
  if (expectedVersion !== event.version) {
    throw httpError(409, 'VERSION_CONFLICT', '生活事件版本冲突');
  }
  const revision = validateLifeEventRevisionFields(patch, {
    current: {
      title: event.title, event_kind: event.event_kind, domain: event.domain,
      scheduled_at: event.scheduled_at, timezone: event.timezone, time_precision: event.time_precision,
      status: event.status, clarification_required: event.clarification_required
    }
  });
  if (!revision.ok) {
    const error = schemaError(revision.errors);
    if (revision.domain_change_required && patch.domain === 'FICTIONAL_SHARED' && event.domain === 'REAL_LIFE') {
      const { blockFollowupsForDomainChange } = require('./followup-service');
      blockFollowupsForDomainChange({ store, accountId: account.account_id, eventId: event.event_id });
      error.domainChangePending = true;
    }
    throw error;
  }
  const controlled = revision.value;
  const changingDomain = controlled.domain !== event.domain;
  const nowIso = now.toISOString();
  const previousAsset = store.assets.get(event.current_asset_id);
  if (previousAsset && previousAsset.state === 'ACTIVE') {
    previousAsset.state = 'SUPERSEDED';
    previousAsset.superseded_at = nowIso;
    invalidateAssetEmbedding(store, previousAsset.asset_id, 'life event superseded by revision');
  }
  const displayText = lifeEventDisplayText(controlled);
  const replacement = {
    asset_id: store.next('ras'), account_id: event.account_id, character_id: event.character_id,
    type: 'life_event',
    value: { text: displayText, life_event: { domain: controlled.domain, event_kind: controlled.event_kind, title: controlled.title, scheduled_at: controlled.scheduled_at, timezone: controlled.timezone, time_precision: controlled.time_precision, status: controlled.status, needs_time_confirmation: controlled.clarification_required } },
    display_text: displayText, state: 'ACTIVE', version: 1, index_state: 'PENDING',
    source_candidate_id: previousAsset?.source_candidate_id ?? null,
    supersedes_asset_id: event.current_asset_id, superseded_by: null, created_at: nowIso
  };
  if (previousAsset) previousAsset.superseded_by = replacement.asset_id;
  store.assets.set(replacement.asset_id, replacement);
  enqueueAssetEmbedding({ store, asset: replacement });
  Object.assign(event, {
    current_asset_id: replacement.asset_id, asset_version: replacement.version, version: event.version + 1,
    domain: controlled.domain, event_kind: controlled.event_kind, title: controlled.title,
    scheduled_at: controlled.scheduled_at, timezone: controlled.timezone, time_precision: controlled.time_precision,
    status: controlled.status, clarification_required: controlled.clarification_required,
    updated_at: nowIso
  });
  const result = { event: publicLifeEvent(event), asset: replacement };
  if (changingDomain) {
    const { revokeFollowup } = require('./followup-service');
    result.followup_invalidated = revokeFollowup({ store, accountId: account.account_id, eventId: event.event_id, now });
  }
  return result;
}

// 事件、资产和会话删除共用同一事务，先按事件身份撤回跟进和计划。
function disableLifeEvent({ store, event, now }) {
  const followup = require('./followup-service').revokeFollowupsOnDeletion({ store, event, now });
  const cards = new Set(store.artifactCards.keys());
  const plans = require('./plan-service').cleanupPlansOnEventDeletion({ store, event, now });
  for (const id of cards) if (!store.artifactCards.has(id)) store.pendingHardDeletes?.artifactCards?.add(id);
  event.deleted_at ||= now.toISOString();
  event.updated_at = event.deleted_at;
  if (!store.assetEmbeddingWritesDeferred) {
    event.title = '';
    event.scheduled_at = null;
    event.timezone = null;
  }
  return { followup, plans };
}

function deleteLifeEvent({ store, account, event, now = new Date() } = {}) {
  const result = require('./memory-deletion').deleteMemory({ store, account, scope: 'LIFE_EVENT', id: event.event_id, now });
  return { event: { ...publicLifeEvent(event), deleted: true }, ...result };
}

module.exports = {
  LIFE_EVENT_LIST_DEFAULT, LIFE_EVENT_LIST_MAX,
  confirmLifeEventFromCandidate, listLifeEvents, getLifeEvent, reviseLifeEvent, deleteLifeEvent,
  publicLifeEvent, findLifeEvent, lifeEventDisplayText, disableLifeEvent
};
