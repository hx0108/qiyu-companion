'use strict';

const { normalizeFact, validFactSource } = require('./memory-fact-controls');
const { retentionExpired, withinAssetWindow } = require('./memory-validity');
const scope = require('./memory-v41-scope');
const { directFacts } = require('./memory-v41-write');
const { stableHash } = require('./request-body-hash');

// The PG account lock already serializes commits. In a shared development
// store a second POST can arrive before the first durable receipt is cached.
const inflight = new WeakMap();
async function confirmOnce(store, accountId, path, key, body, operation) {
  if (store.client || !key || typeof key !== 'string') return operation();
  let pending = inflight.get(store);
  if (!pending) inflight.set(store, pending = new Map());
  const id = store.idempotencyKey(accountId, 'POST', path, key);
  const hash = stableHash(body);
  const other = pending.get(id);
  if (other) {
    if (other.hash !== hash) throw scope.error(409, 'IDEMPOTENCY_CONFLICT', '同一幂等键不能使用不同请求体');
    return other.result;
  }
  const result = operation();
  pending.set(id, { hash, result });
  try { return await result; } finally { pending.delete(id); }
}

// Listing, edit previews and both commits must use the same server-side
// identity. Neither client-supplied normalized_value nor a current target ID
// can extend the authority carried by an older source.
function eligibleLegacyCandidate(store, candidate, edit = null) {
  const { account_id: accountId, character_id: characterId } = candidate;
  const source = store.messages.get(candidate.source_message_id);
  if (candidate.type === 'SKILL') return require('./memory-v41-controls').skillSourceAllowed(store, accountId, source, characterId);
  const original = candidate.normalized_value ?? {};
  if (candidate.source_message_id && (!validFactSource(store, candidate) ||
      source.revoked_at || source.memory_turn?.context_blocked || !scope.allowsLegacyWrite(source.memory_turn?.v41))) return false;
  const binding = candidate.v3_revision;
  if (binding) {
    const target = store.assets.get(binding.asset_id);
    if (!source || String(source.source_version ?? source.version ?? 1) !== binding.message_version ||
        !target || target.account_id !== accountId || target.character_id !== characterId ||
        target.state !== 'ACTIVE' || target.deleted_at || !withinAssetWindow(target) ||
        String(target.version) !== binding.asset_version || target.automatic_policy_version === 'v4.1') return false;
  }
  if (original.extraction_policy === 'v2' && (!source || original.source_id !== source.message_id ||
      original.source_version !== String(source.source_version ?? source.version ?? 1) ||
      (original.valid_until && !(Date.parse(original.valid_until) > Date.now())))) return false;
  if (original.context_message_id) {
    const context = store.messages.get(original.context_message_id);
    if (!context || context.conversation_id !== source?.conversation_id || context.deleted_at || context.revoked_at ||
        context.memory_revoked_at || context.memory_refused || context.memory_turn?.context_blocked || retentionExpired(context)) return false;
  }
  if (scope.dormant(store, accountId)) return false;
  const p = scope.state(store, accountId);
  if (p && [...p.controls.values()].some(c => c.active && c.character_id === characterId && c.kind === 'SUPPRESS' &&
      c.source_id && (c.source_id === candidate.source_message_id || c.source_id === original.context_message_id))) return false;
  const keys = new Set();
  for (const item of edit ? [candidate, edit] : [candidate]) {
    const data = item.normalized_value || {};
    const key = normalizeFact(item)?.key ?? data.fact_key;
    if (key) keys.add(key);
    if (p && scope.suppressed(store, { account_id: accountId, character_id: characterId, type: candidate.type,
      display_text: item.display_text, value: { ...data, fact_key: key } })) return false;
    if (p?.grant && data.life_event?.domain !== 'FICTIONAL_SHARED') {
      for (const fact of directFacts(item.display_text || '')) keys.add(fact.key);
    }
  }
  if (!keys.size) return true;
  const millis = value => value instanceof Date ? value.getTime() : Date.parse(value);
  const sourceTime = millis(source?.created_at);
  for (const row of store.assets.values()) {
    if (row.account_id !== accountId || row.character_id !== characterId) continue;
    if (!keys.has(row.value?.fact_key) && !keys.has(normalizeFact(row)?.key)) continue;
    // Expanded-scope records, including tombstones, can never be targets of
    // a legacy confirmation. The old API carries no proof of their grant.
    if (row.automatic_policy_version === 'v4.1') return false;
    if (millis(row.created_at) > sourceTime || millis(row.deleted_at) > sourceTime) return false;
    if (p && row.state === 'ACTIVE' && scope.suppressed(store, row)) return false;
  }
  return true;
}

module.exports = { eligibleLegacyCandidate, confirmOnce };
