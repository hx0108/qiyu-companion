'use strict';
const { withinAssetWindow, callExpiryTime } = require('./memory-validity');

const { createHash } = require('node:crypto');
const { blockedMemorySource } = require('./memory-reference-service');
const { assertPrivateSharedContext } = require('./private-shared-context');

function changed() {
  throw Object.assign(new Error('角色或记忆已更新，请重新接通'), { status: 409, code: 'REALTIME_CONTEXT_CHANGED' });
}

function realtimeMemoryExpired(session, wall = Date.now()) {
  return session.memoryValidUntil != null &&
    !(session.memoryValidUntil > callExpiryTime(session.memoryClock ?? session, wall));
}

// Freeze membership after the native adapter's second budget pass. Display
// strings and positions in the unfiltered conversation are not identities.
function bindRealtimeSources(store, session, selected) {
  const { recent_context: recent, shared_sources: shared = [] } = session.context;
  const messages = new Set();
  const assets = new Set();
  const events = [];
  const expiries = [];
  // The transaction's shallow copy shares only this clock. IDs and absolute
  // deadlines of new messages are still staged separately until commit.
  session.memoryClock = {};
  callExpiryTime(session.memoryClock);
  const retainUntil = (value, asset) => {
    if (value == null) return;
    const time = value instanceof Date ? value.getTime() : Date.parse(value);
    if (!Number.isFinite(time) || time <= callExpiryTime(session.memoryClock, Date.now(), asset)) changed();
    expiries.push(time);
  };
  const bindAsset = (id, version) => {
    const row = store.assets.get(id);
    if (!id || !row || !version || row.version !== version || !withinAssetWindow(row)) changed();
    assets.add(id);
    retainUntil(row.valid_until, row);
  };
  for (const entry of selected.assets) bindAsset(entry.asset_id, entry.version);
  for (const entry of selected.events) {
    const row = store.lifeEvents.get(entry.event_id);
    if (!row || !entry.version || row.version !== entry.version) changed();
    bindAsset(row.current_asset_id, row.asset_version);
    events.push(entry.event_id);
  }
  if (selected.summary) {
    const row = store.conversationSummaries.get(selected.summary.summary_id);
    const ids = session.context.native_summary_message_ids;
    if (!row || !ids?.length || ids[0] !== row.source_from_id || ids.at(-1) !== row.source_to_id || row.text !== selected.summary.text) changed();
    for (const id of ids) messages.add(id);
    retainUntil(row.retention_expires_at);
  }
  for (const entry of selected.bridge) messages.add(entry.source_message_id);
  for (const index of selected.recentIndices) messages.add(recent[index]?.message_id);
  for (const id of messages) {
    const row = store.messages.get(id);
    if (!id || !row || row.conversation_id !== session.conversationId) changed();
    retainUntil(row.retention_expires_at);
  }
  for (const source of shared) {
    const map = { MESSAGE: store.messages, ROOM_MESSAGE: store.companionRoomMessages, RELATIONSHIP_ASSET: store.assets }[source.source_type];
    const row = map?.get(source.source_id);
    if (!row || (source.source_type === 'RELATIONSHIP_ASSET' && !withinAssetWindow(row))) changed();
    retainUntil(row.retention_expires_at);
    retainUntil(row.valid_until, row);
  }
  retainUntil(store.conversations.get(session.conversationId)?.retention_expires_at);
  retainUntil(session.context.world_state?.expires_at);
  session.memoryValidUntil = expiries.length ? Math.min(...expiries) : null;
  if (realtimeMemoryExpired(session)) changed();
  session.sourceIds = { assets: [...assets], events, summary: selected.summary?.summary_id, messages: [...messages] };
}

function bindCompletedPair(session, user, assistant) {
  // Replace the object: a database rollback must not leak staged IDs into the
  // live session. Only committed pairs survive the transaction.
  session.sourceIds = { ...session.sourceIds,
    messages: [...session.sourceIds.messages, user.message_id, assistant.message_id] };
  session.memoryValidUntil = Math.min(session.memoryValidUntil ?? Infinity, Date.parse(user.retention_expires_at));
}

function realtimeSourceRevision(store, session, conversation) {
  const account = store.account(session.accountId);
  const { character_id: characterId } = conversation;
  const ids = session.sourceIds;
  const summary = ids.summary && store.conversationSummaries.get(ids.summary);
  if (realtimeMemoryExpired(session)) changed();
  if (ids.summary && (!session.summaryReadEnabled || !summary ||
      summary.account_id !== session.accountId || summary.conversation_id !== session.conversationId ||
      summary.state !== 'ACTIVE' || summary.invalidated_at || summary.revocation_epoch !== account.revocation_epoch)) changed();
  assertPrivateSharedContext(store, account, conversation, session.context);
  const scoped = row => row && row.account_id === session.accountId && row.character_id === characterId;
  const assets = ids.assets.map(id => {
    const row = store.assets.get(id);
    if (!scoped(row) || row.state !== 'ACTIVE' || row.deleted_at || !withinAssetWindow(row)) changed();
    // Unresolved placeholders contain only id and version, never the disputed fact.
    const placeholder = session.context.unresolved_fact_conflicts?.some(entry => entry.asset_id === id);
    if (!placeholder && blockedMemorySource(store, row)) changed();
    return [id, row.version, row.type, row.display_text, row.fact_conflict, row.valid_from, row.valid_until];
  });
  const events = ids.events.map(id => {
    const row = store.lifeEvents.get(id);
    if (!scoped(row) || blockedMemorySource(store, row) || row.domain === 'FICTIONAL_SHARED') changed();
    return [id, row.version, row.domain, row.event_kind, row.title, row.status, row.scheduled_at, row.time_precision,
      row.current_asset_id, row.asset_version];
  });
  const messages = ids.messages.map(id => {
    const row = store.messages.get(id);
    if (!row || row.conversation_id !== session.conversationId || row.deleted_at || row.memory_revoked_at ||
        row.memory_refused || row.revoked_at || (row.memory_turn && !row.memory_turn.completed)) changed();
    // Project only source fields. PG expands missing optional columns on reload
    // and JSONB may reorder object keys without changing the authorization.
    const turn = row.memory_turn;
    return [id, String(row.source_version ?? row.version ?? 1), row.actor, row.text, row.call_session_id,
      row.retention_expires_at, turn?.source_id, turn?.automatic_version, turn?.revocation_epoch, row.safety_level ?? 'R0'];
  });
  return createHash('sha256').update(JSON.stringify({
    epoch: account.revocation_epoch, revision: account.realtime_context_version,
    character: store.characters.get(characterId), preferences: store.userPreferences?.get(`${session.accountId}:${characterId}`),
    scene: store.worldStates?.get(characterId)?.state_version,
    conversation: [characterId, conversation.status, conversation.retention_expires_at],
    assets, events, messages, summary
  })).digest('hex');
}

module.exports = { bindRealtimeSources, bindCompletedPair, realtimeSourceRevision, realtimeMemoryExpired };
