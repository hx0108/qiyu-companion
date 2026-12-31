'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');
const { randomUUID } = require('node:crypto');

// These events are independent of the user quota and rollback of a chat transaction.
// A receipt is a new local event ID. It cannot be joined to a user or supplier request.
const active = new AsyncLocalStorage();
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
const elapsed = start => Math.max(0, Math.round(performance.now() - start));
function emit(event) {
  try { console.info(JSON.stringify({v:1, receipt_id:randomUUID(), ...event})); }
  catch { console.warn('CHAT_USAGE_LOG_UNAVAILABLE'); }
}

// Keep only the two documented counters, never the raw usage object. The last
// stream usage snapshot replaces the previous one rather than adding it again.
function modelUsage(usage) {
  const call = active.getStore()?.current;
  if (!call) return;
  call.received = true;
  call.input = count(usage?.prompt_tokens ?? usage?.input_tokens);
  call.output = count(usage?.completion_tokens ?? usage?.output_tokens);
}
function modelStopped() {
  const call = active.getStore()?.current;
  if (call) call.elapsed = elapsed(call.start);
}
function finish(scope, outcome) {
  const call = scope.current;
  if (!call) return;
  scope.current = null;
  const available = Number(call.input !== null) + Number(call.output !== null);
  emit({event:'qiyu.provider.usage', scope:'formal', channel:'model', stage:scope.stage,
    provider:call.provider, outcome, evidence:['unknown','partial','provider'][available],
    input_tokens:call.input, output_tokens:call.output, latency_ms:call.elapsed ?? elapsed(call.start)});
}

// Wrap the innermost email transport. Local admission and persona checks can
// fail before fetch. Conversely the legacy adapter can fetch twice in one turn.
function modelTransport(fetchImpl, provider) {
  function send(...args) {
    const scope = active.getStore();
    if (scope && !args[1]?.signal?.aborted) {
      finish(scope, scope.current?.received ? 'FALLBACK' : 'FAILED');
      scope.current = {provider, start:performance.now(), input:null, output:null};
    }
    return fetchImpl(...args);
  }
  send.currentSentenceOnly = fetchImpl.currentSentenceOnly;
  return send;
}
async function observeReply(stage, run) {
  const scope = {stage};
  try {
    const result = await active.run(scope, run);
    finish(scope, result?.ai_generated === false ? 'FALLBACK' : 'COMPLETED');
    return result;
  } catch (error) {
    finish(scope, error?.code === 'QWEN_STREAM_INTERCEPTED' ? 'BLOCKED' : 'FAILED');
    throw error;
  }
}
const reviews = new AsyncLocalStorage();
function reviewTransport(fetchImpl) {
  return (...args)=>{
    const review = reviews.getStore();
    if (review && !args[1]?.signal?.aborted) review.sent = true;
    return fetchImpl(...args);
  };
}
function runReview(review, invoke) {
  return reviews.run(review,invoke);
}
function textReview(moderator, scope, stage, outcome, latencyMs, timeout) {
  emit({event:'qiyu.provider.usage', scope, channel:'moderation', stage,
    provider:moderator.provider === 'tencent-tms' ? 'tencent-tms' : 'unknown',
    outcome, timeout, evidence:'request', input_tokens:null, output_tokens:null, latency_ms:latencyMs});
}

const voiceFields = ['input_text_tokens','input_audio_tokens','cached_text_tokens','cached_audio_tokens',
  'output_text_tokens','output_audio_tokens'];
// Only publish known reasons. Upstream exceptions can supply arbitrary codes.
const closeReasons = new Set([
  'USER_HANGUP','DURATION_CAP','INTERRUPTED','DAILY_CHAT_LIMIT_REACHED','TENCENT_TIMEOUT','TENCENT_ABORTED',
  'CHARACTER_ARCHIVED','CHARACTER_DELETED','CHARACTER_NOT_ACTIVE','CHARACTER_SCOPE_CHANGED',
  ...('ABORTED ACCESS_REVOKED AUDIO_INVALID AUDIO_LIMIT AUDIO_SEQUENCE_INVALID AUDIO_UNBOUND BACKPRESSURE '+
    'BUFFER_LIMIT CLOSED COMPLETION_UNBOUND CONNECTION_CLOSED CONNECTION_FAILED CONTEXT_CHANGED CONTEXT_LIMIT '+
    'EVENT_HANDLER_FAILED FRAME_TOO_LARGE MODERATION_BLOCKED MODERATION_REQUIRED NOT_READY OUTPUT_BLOCKED '+
    'OUTPUT_LIMIT PENDING_TTS_LIMIT PENDING_TTS_TIMEOUT PROCESSING_FAILED PROTOCOL_INVALID PROTOCOL_ORDER '+
    'PROVIDER_CLOSED PROVIDER_FAILED PROVIDER_REJECTED PROVIDER_UNAVAILABLE RESPONSE_LIMIT SAFETY_BLOCKED '+
    'SEGMENT_UNBOUND SENTENCE_UNBOUND SESSION_CLOSED SESSION_CONFIG_INVALID SESSION_LIMIT SESSION_MISMATCH '+
    'SESSION_NOT_CONNECTABLE SETTLEMENT_FAILED START_TIMEOUT TEXT_INVALID TEXT_UNBOUND TOKEN_RESERVATION_EXCEEDED '+
    'TRANSCRIPT_CHANGED TRANSCRIPT_INVALID TRANSCRIPT_UNBOUND TTS_TYPE_REJECTED UPLOAD_BUSY USAGE_INVALID '+
    'VOICE_GENDER_INVALID').split(' ').map(code=>'REALTIME_'+code)
]);
function voiceUsage(item, usage) {
  item.usageReports = (item.usageReports || 0) + 1;
  // Event 154 has no unique round ID. Multiple reports cannot safely be
  // interpreted as deltas or cumulative totals. Never price an ambiguous sum.
  item.voiceUsage = item.usageReports === 1 && voiceFields.every(k=>count(usage?.[k]) !== null)
    ? Object.fromEntries(voiceFields.map(k=>[k,usage[k]])) : null;
}
function voiceClosed(item, reason) {
  if (!closeReasons.has(reason)) reason = 'REALTIME_PROCESSING_FAILED';
  emit({event:'realtime.call.closed', reason, duration_ms:Math.floor(performance.now()-item.startedTick),
    completed_rounds:item.completedRounds, input_bytes:item.inputBytes, output_bytes:item.outputBytes,
    ...(item.providerDiagnostic ? {provider_diagnostic:item.providerDiagnostic} : {}),
    usage_reports:item.usageReports || 0, usage:item.voiceUsage ?? null,
    usage_evidence:item.voiceUsage ? 'provider' : item.usageReports > 1 ? 'multiple' : 'unknown'});
}

module.exports = { modelTransport, modelUsage, modelStopped, observeReply, textReview, reviewTransport, runReview, voiceUsage, voiceClosed };
