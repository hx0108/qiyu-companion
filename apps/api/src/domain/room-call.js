'use strict';

const { randomUUID } = require('node:crypto');
const { activeCallForAccount } = require('./call-session');
const PLAYED_RECEIPT_GRACE_MS = 5000;
const MAX_QUEUED_AUDIO_SECONDS = 90;

function fail(code, status = 409) {
  throw Object.assign(new Error(code), { code, status });
}
function snapshot(call) { return structuredClone(call); }
function end(call, reason, now) {
  call.state = 'ENDED';
  call.end_reason = reason;
  call.ended_at = new Date(now).toISOString();
  call.epoch++;
  call.playback_state = 'ENDED';
  call.current = null;
  return snapshot(call);
}
function own(store, { accountId, callId, now = Date.now() }) {
  const call = store.callSessions.get(callId);
  if (!call || call.account_id !== accountId || call.kind !== 'ROOM') fail('CALL_NOT_FOUND', 404);
  if (call.state !== 'ACTIVE') fail('CALL_ALREADY_ENDED');
  if (call.lease_until <= now) { end(call, 'IDLE_TIMEOUT', now); fail('CALL_LEASE_EXPIRED'); }
  const account = store.accounts.get(accountId);
  const room = store.companionRooms.get(call.room_id);
  if (!account || account.account_status !== 'OPEN' || account.revocation_epoch !== call.revocation_epoch
    || !room || room.account_id !== accountId || room.state !== 'ACTIVE'
    || call.members.some(member => {
      const character = store.characters.get(member.speaker_id);
      return !character || character.account_id !== accountId || character.status !== 'ACTIVE' || character.deleted_at;
    })) { end(call, 'ERROR', now); fail('CALL_CONTEXT_REVOKED'); }
  return call;
}
function identity(call, request) {
  const current = call.current;
  if (!current || request.epoch !== call.epoch || request.turnId !== current.turn_id
    || request.speakerId !== current.speaker_id) fail('CALL_SEGMENT_STALE');
  return current;
}

// Must run under the SAME account transaction/lock used by 1:1 createCall.
// The shared callSessions ACTIVE row is the slot; no second room-only slot exists.
function createRoomCall(store, { accountId, roomId, voices, now = Date.now(), leaseMs = 30000 }) {
  if (activeCallForAccount(store, accountId)) fail('CALL_ALREADY_ACTIVE');
  const account = store.accounts.get(accountId), room = store.companionRooms.get(roomId);
  if (!account || account.account_status !== 'OPEN') fail('ACCOUNT_UNAVAILABLE');
  if (!room || room.account_id !== accountId || room.state !== 'ACTIVE') fail('ROOM_NOT_ACTIVE');
  if (!Number.isInteger(leaseMs) || leaseMs < 1000 || leaseMs > 60000) fail('LEASE_INVALID', 400);
  if (!Array.isArray(voices) || voices.length !== room.participant_ids.length) fail('VOICE_SNAPSHOT_INVALID', 400);
  const members = room.participant_ids.map(id => {
    const character = store.characters.get(id), voice = voices.find(item => item.speaker_id === id);
    if (!character || character.account_id !== accountId || character.status !== 'ACTIVE' || character.deleted_at) fail('ROOM_MEMBER_UNAVAILABLE');
    if (!voice || typeof voice.voice_id !== 'string' || !voice.voice_id.trim()) fail('VOICE_SNAPSHOT_INVALID', 400);
    return { speaker_id: id, voice_id: voice.voice_id, character_version: character.version };
  });
  const call = { call_id: randomUUID(), account_id: accountId, kind: 'ROOM', room_id: roomId,
    conversation_id: null, character_id: null, state: 'ACTIVE', playback_state: 'READY',
    epoch: 1, members, revocation_epoch: account.revocation_epoch, current: null,
    turn_count: 0, interrupted_turn_count: 0, asr_seconds_used: 0, tts_seconds_used: 0,
    generated_seconds: 0, played_seconds: 0, lease_until: now + leaseMs,
    started_at: new Date(now).toISOString(), last_activity_at: new Date(now).toISOString(), ended_at: null, end_reason: null };
  store.callSessions.set(call.call_id, call);
  return snapshot(call);
}
function beginRoomSpeaker(store, request) {
  const call = own(store, request);
  if (call.playback_state !== 'READY' || call.current) fail('CALL_SPEAKER_BUSY');
  const member = call.members.find(item => item.speaker_id === request.speakerId);
  if (!member) fail('ROOM_MEMBER_UNAVAILABLE');
  call.current = { turn_id: randomUUID(), speaker_id: member.speaker_id, voice_id: member.voice_id,
    sent_seq: 0, played_seq: 0, sealed: false, ack_deadline: null, pending: [], confirmed: [] };
  call.turn_count++;
  call.playback_state = 'SPEAKING';
  return { call_id: call.call_id, epoch: call.epoch, ...snapshot(call.current) };
}
function queueRoomSegment(store, request) {
  const call = own(store, request), current = identity(call, request);
  if (call.playback_state !== 'SPEAKING' || current.sealed) fail('CALL_SEGMENT_STALE');
  if (current.pending.length >= 3) fail('CALL_AUDIO_BACKPRESSURE');
  if (request.segmentSeq !== current.sent_seq + 1 || typeof request.text !== 'string'
    || !request.text.trim() || !Number.isFinite(request.seconds) || request.seconds <= 0 || request.seconds > MAX_QUEUED_AUDIO_SECONDS) fail('CALL_SEGMENT_INVALID', 400);
  if (current.pending.reduce((sum, item) => sum + item.seconds, 0) + request.seconds > MAX_QUEUED_AUDIO_SECONDS) fail('CALL_AUDIO_BACKPRESSURE');
  // Caller records actual supplier usage separately even when this enqueue is stale/rejected.
  const segment = { call_id: call.call_id, turn_id: current.turn_id, epoch: call.epoch,
    speaker_id: current.speaker_id, voice_id: current.voice_id, segment_seq: request.segmentSeq,
    text: request.text, seconds: request.seconds };
  current.pending.push(segment);
  // Appending later segments must not extend the head segment receipt window.
  current.ack_deadline ??= (request.now ?? Date.now()) + Math.ceil(request.seconds * 1000) + PLAYED_RECEIPT_GRACE_MS;
  current.sent_seq++;
  call.generated_seconds += request.seconds;
  return snapshot(segment);
}
function acknowledgeRoomPlayed(store, request) {
  const call = own(store, request), current = identity(call, request);
  const seq = request.segmentSeq;
  if (!Number.isInteger(seq) || seq < current.played_seq || seq > current.sent_seq) fail('CALL_PLAYED_INVALID', 400);
  const confirmed = current.pending.filter(item => item.segment_seq <= seq);
  current.pending = current.pending.filter(item => item.segment_seq > seq);
  current.confirmed.push(...confirmed);
  call.played_seconds += confirmed.reduce((sum, item) => sum + item.seconds, 0);
  current.played_seq = seq;
  if (confirmed.length) current.ack_deadline = current.pending.length ? (request.now ?? Date.now()) + Math.ceil(current.pending[0].seconds * 1000) + PLAYED_RECEIPT_GRACE_MS : null;
  return { played_seq: seq, confirmed: snapshot(current.confirmed) };
}
function finishRoomSpeaker(store, request) {
  const call = own(store, request), current = identity(call, request);
  current.sealed = true;
  if (!current.sent_seq || current.played_seq !== current.sent_seq) fail('CALL_PLAYBACK_UNCONFIRMED');
  const confirmed = snapshot(current.confirmed);
  call.current = null;
  call.playback_state = 'READY';
  return { confirmed };
}
function interruptRoomCall(store, request) {
  const call = own(store, request);
  const confirmed = snapshot(call.current?.confirmed ?? []);
  call.epoch++;
  call.interrupted_turn_count++;
  call.current = null;
  call.playback_state = 'PAUSED';
  return { call_id: call.call_id, epoch: call.epoch, confirmed, cancel_generation: true, clear_playback: true };
}
function resumeRoomCall(store, request) {
  const call = own(store, request);
  if (call.playback_state !== 'PAUSED' || request.epoch !== call.epoch) fail('CALL_RESUME_INVALID');
  call.playback_state = 'READY';
  return snapshot(call);
}
function pauseUnconfirmedPlayback(store, request) {
  const call = own(store, request);
  if (call.current?.ack_deadline != null && call.current.ack_deadline <= (request.now ?? Date.now())) {
    return interruptRoomCall(store, request);
  }
  return null;
}
function closeRoomCall(store, request) {
  const call = own(store, request);
  return end(call, request.reason === 'DISCONNECTED' ? 'ERROR' : 'USER_HANGUP', request.now ?? Date.now());
}
function renewRoomCallLease(store, request) {
  const call = own(store, request);
  call.lease_until = (request.now ?? Date.now()) + 30000;
  call.last_activity_at = new Date(request.now ?? Date.now()).toISOString();
  return snapshot(call);
}
function expireRoomCalls(store, now = Date.now()) {
  const ended = [];
  for (const call of store.callSessions.values()) {
    if (call.kind === 'ROOM' && call.state === 'ACTIVE' && call.lease_until <= now) ended.push(end(call, 'IDLE_TIMEOUT', now));
  }
  return ended;
}
function revokeCharacterRoomCalls(store, accountId, characterId, now = Date.now()) {
  const ended = [];
  for (const call of store.callSessions?.values() || []) {
    if (call.kind === 'ROOM' && call.account_id === accountId && call.state === 'ACTIVE'
      && call.members.some(member => member.speaker_id === characterId)) ended.push(end(call, 'ERROR', now));
  }
  return ended;
}
module.exports = { createRoomCall, beginRoomSpeaker, queueRoomSegment, acknowledgeRoomPlayed,
  finishRoomSpeaker, interruptRoomCall, resumeRoomCall, closeRoomCall, renewRoomCallLease, expireRoomCalls,
  pauseUnconfirmedPlayback, revokeCharacterRoomCalls };
