'use strict';

// PostgreSQL decides the lower bound in the same statement that reads the row.
// Keep this evidence local to this snapshot: callers cannot supply it via JSON,
// and it must not change the public asset, the diff or any idempotency hash.
const observed = new WeakMap();
// One numeric epoch offset for a pool, or for a local object. This holds no
// account or asset data and cannot advance a scheduled activation.
const expiryClocks = new WeakMap();
const retentionOwners = new WeakMap();

function expiryTime(owner, wall, tick) {
  const offset = Math.max(expiryClocks.get(owner) ?? -Infinity, wall - tick);
  expiryClocks.set(owner, offset);
  return Math.max(wall, offset + tick);
}

// Retained rows are reconstructed on every PostgreSQL request. Only the
// database observation is shared across reads. Application time stays local.
function bindRetentionClock(store, owner, observedAt) {
  if (observedAt == null) return;
  const wall = new Date(observedAt).getTime();
  if (!Number.isFinite(wall)) throw new Error('Invalid retention time evidence');
  expiryTime(owner, wall, performance.now());
  // Worker projections may only contain messages and their conversation.
  for (const rows of [store.conversations, store.messages, store.conversationSummaries, store.candidates]) {
    if (!rows) continue;
    for (const row of rows.values()) {
      if (row.retention_expires_at != null || row.expires_at != null) retentionOwners.set(row, owner);
    }
  }
}

function retentionExpired(row, now = Date.now()) {
  const end = row?.retention_expires_at;
  if (end == null) return false;
  return deadlinePassed(row, end, now);
}

function candidateExpired(candidate, now = Date.now()) {
  // A pending candidate must have an explicit deadline.
  return deadlinePassed(candidate, candidate?.expires_at, now);
}

function deadlinePassed(row, end, now) {
  if (end == null || !Number.isFinite(now)) return true;
  const until = end instanceof Date ? end.getTime() : Date.parse(end);
  const tick = performance.now();
  const floor = expiryClocks.get(retentionOwners.get(row));
  return !(until > expiryTime(row, floor == null ? now : Math.max(now, floor + tick), tick));
}

// A native call keeps the authorized context after its original rows are
// gone. Carry forward the observed lower bound, never the rows or their IDs.
function callExpiryTime(clock, wall = Date.now(), asset) {
  if (!Number.isFinite(wall)) return Infinity;
  const tick = performance.now();
  const floor = asset && expiryClocks.get(asset);
  return expiryTime(clock, floor == null ? wall : Math.max(wall, floor + tick), tick);
}

function bindAssetClock(asset, row, clockOwner = asset) {
  if (row.observed_at == null) return;
  const at = new Date(row.observed_at).getTime();
  if (!Number.isFinite(at) || typeof row.started !== 'boolean') throw new Error('Invalid asset time evidence');
  const tick = performance.now();
  if (asset.valid_until) expiryTime(clockOwner, at, tick);
  observed.set(asset, { at, tick, clockOwner, from:asset.valid_from, started:row.started, immediate:row.immediate === true });
}

function assetExpired(asset, now = Date.now()) {
  if (!asset.valid_until) return false;
  const stamp = observed.get(asset);
  // A clock step must never extend a grant or a retention deadline.
  if (!Number.isFinite(now)) return true;
  const tick = performance.now();
  // Only SQL observations update the pool. A fast application clock must
  // not change the deadline of unrelated records in another request.
  const database = stamp ? (expiryClocks.get(stamp.clockOwner) ?? stamp.at - stamp.tick) + tick : -Infinity;
  const cutoff = expiryTime(asset, Math.max(now, database), tick);
  const until = asset.valid_until instanceof Date ? asset.valid_until.getTime() : Date.parse(asset.valid_until);
  return !(until > cutoff);
}

function withinAssetWindow(asset, now = Date.now()) {
  if (!asset || assetExpired(asset, now)) return false;
  const stamp = observed.get(asset);
  if (stamp) return stamp.from === asset.valid_from && stamp.started;
  return !asset.valid_from || Date.parse(asset.valid_from) <= now;
}

// If the database itself rolled back across a committed immediate activation,
// do not answer from older evidence. Scheduled activations are never advanced.
function activationDelay(store, characterId) {
  let wait = 0;
  for (const asset of store.assets.values()) {
    if ((characterId && asset.character_id !== characterId) || asset.state !== 'ACTIVE' || asset.deleted_at) continue;
    const stamp = observed.get(asset);
    if (stamp?.immediate && !stamp.started) wait = Math.max(wait, Date.parse(stamp.from) - stamp.at, 1);
  }
  return wait;
}

// The worker and recent-context selector both order by message timestamp.
// Break ties within a conversation, never using another role's timestamps.
function nextTurnTime(store, conversationId, wall = new Date().getTime()) {
  let next = wall;
  for (const message of store.messages.values()) {
    if (message.conversation_id !== conversationId || message.deleted_at) continue;
    // pg returns Date instances. Date.parse(Date) drops the milliseconds.
    const previous = message.created_at instanceof Date
      ? message.created_at.getTime() : Date.parse(message.created_at);
    if (previous >= next) next = previous + 1;
  }
  if (next - wall > 2000) {
    throw Object.assign(new Error('对话时间暂时无法核实，请稍后重试。'),
      {status:409,code:'MEMORY_CONTEXT_CHANGED',expose:true});
  }
  return new Date(next).toISOString();
}

module.exports = { bindAssetClock, assetExpired, withinAssetWindow, activationDelay, nextTurnTime, callExpiryTime,
  bindRetentionClock, retentionExpired, candidateExpired };
