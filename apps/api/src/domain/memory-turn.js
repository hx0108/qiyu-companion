'use strict';
const { memoryV31Assignment, memoryV31Enabled } = require('./memory-v31-rollout');

// The admission stamp must travel with the source, not with the later worker.
function automaticAllowed(account) {
  return account?.automatic_memory_enabled === true &&
    account.automatic_memory_preference_source === 'USER' &&
    Number.isSafeInteger(Number(account.automatic_memory_preference_version)) &&
    Number(account.automatic_memory_preference_version) >= 1;
}

function admitMemoryTurn(account) {
  return {
    rollout: memoryV31Assignment(account.account_id),
    automatic_version: automaticAllowed(account) ? Number(account.automatic_memory_preference_version) : null,
    revocation_epoch: Number(account.revocation_epoch || 0)
  };
}

function sameAuthorization(account, stamp) {
  return automaticAllowed(account) && stamp?.automatic_version === Number(account.automatic_memory_preference_version) &&
    stamp.revocation_epoch === Number(account.revocation_epoch || 0);
}

function completeMemoryTurn(account, user, assistant, stamp) {
  if (!user || !assistant || user.actor !== 'USER' || assistant.actor !== 'ASSISTANT' ||
      !assistant.ai_generated || !assistant.text?.trim() || !user.text?.trim() ||
      user.conversation_id !== assistant.conversation_id || user.deleted_at || user.memory_revoked_at ||
      (user.retention_expires_at && !(Date.parse(user.retention_expires_at) > Date.now())) ||
      !stamp || stamp.revocation_epoch !== Number(account.revocation_epoch || 0) ||
      assistant.shared_dependencies?.length || user.attachments?.length ||
      user.memory_refused || assistant.memory_refused) return false;
  const version = sameAuthorization(account, stamp) ? stamp.automatic_version : null;
  for (const item of [user,assistant]) {
    item.memory_turn = { ...stamp, automatic_version:version, source_id:user.message_id, completed:true };
  }
  return true;
}

function canExtract(account, message) {
  const stamp = message?.memory_turn;
  // Scoped turns may only be handled by the V4.1 writer. A later rollout
  // change must not turn a temporary/private interval into legacy evidence.
  if (stamp?.v41 && !require('./memory-v41-scope').allowsLegacyWrite(stamp.v41)) return false;
  return stamp?.rollout?.group !== 'control' && memoryV31Enabled(account?.account_id, 'turn') &&
    !message?.memory_refused && !message?.memory_revoked_at && stamp?.completed === true &&
    (message.actor !== 'USER' || stamp.source_id === message.message_id) && sameAuthorization(account,stamp);
}

// A candidate is re-created for every PostgreSQL request. Bind elapsed-time
// evidence to a single refusal, and keep it out of public candidate JSON.
const {createHash, randomUUID} = require('node:crypto');
const {readFileSync, readlinkSync} = require('node:fs');
const refusalClocks = new WeakMap();

function clockDomain() {
  if (process.platform === 'linux') {
    try {
      const boot = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
      const namespace = readlinkSync('/proc/self/ns/time');
      if (/^[0-9a-f-]{36}$/.test(boot) && /^time:\[\d+\]$/.test(namespace)) return boot + ':' + namespace;
    } catch (error) {
      // Without a proven shared clock only the originating process can undo.
      if (!['ENOENT','ENOTDIR','EACCES','EPERM'].includes(error.code)) throw error;
    }
  }
  return randomUUID();
}

const domain = clockDomain();
function clockId(item, tick) {
  return createHash('sha256').update(JSON.stringify([domain, item.account_id, item.candidate_id,
    item.version, Date.parse(item.rejected_at), Date.parse(item.rejection_undo_until), tick])).digest('hex');
}

function rejectionStamp(candidate) {
  if (candidate.state !== 'REJECTED' || !candidate.rejected_at || !candidate.rejection_undo_until) return null;
  return refusalClocks.get(candidate)?.stamp ?? null;
}

function restoreRejectionClock(candidate, stamp) {
  refusalClocks.delete(candidate);
  if (typeof stamp?.tick_ns !== 'string' || !/^\d{1,20}$/.test(stamp.tick_ns) ||
      stamp.clock_id !== clockId(candidate, stamp.tick_ns)) return;
  const tick = BigInt(stamp.tick_ns);
  if (tick > process.hrtime.bigint()) return;
  refusalClocks.set(candidate, { stamp, tick, latest:Date.parse(candidate.rejected_at) });
}

function startRejection(candidate, now, source, conversation, tick = process.hrtime.bigint()) {
  const until = Math.min(Date.parse(candidate.expires_at), now + 30_000,
    source?.retention_expires_at ? Date.parse(source.retention_expires_at) : Infinity,
    conversation?.retention_expires_at ? Date.parse(conversation.retention_expires_at) : Infinity);
  if (!(until > now)) return false;
  candidate.state = 'REJECTED';
  candidate.version += 1;
  candidate.rejected_at = new Date(now).toISOString();
  candidate.rejection_undo_until = new Date(until).toISOString();
  const stamp = { tick_ns:String(tick), clock_id:clockId(candidate,String(tick)) };
  refusalClocks.set(candidate, { stamp, tick, latest:now, local:performance.now() });
  return true;
}

function rejectionElapsed(candidate, source, serverTime) {
  const clock = refusalClocks.get(candidate);
  if (!clock) return true;
  const start = Date.parse(candidate.rejected_at);
  const until = Math.min(start + 30_000, Date.parse(candidate.rejection_undo_until), Date.parse(candidate.expires_at),
    source?.retention_expires_at ? Date.parse(source.retention_expires_at) : Infinity);
  const elapsed = process.hrtime.bigint() - clock.tick;
  clock.latest = Math.max(clock.latest, Date.now(), serverTime);
  // Compare integer elapsed nanoseconds, without adding a fractional duration
  // to the Unix epoch. The final nanosecond before expiry is still valid.
  return !(until > start && clock.latest < until) || elapsed < 0n ||
    elapsed >= BigInt(until - start) * 1000000n ||
    (clock.local !== undefined && performance.now() - clock.local >= until - start);
}

module.exports = { automaticAllowed, admitMemoryTurn, sameAuthorization, completeMemoryTurn, canExtract,
  startRejection, rejectionElapsed, rejectionStamp, restoreRejectionClock };
