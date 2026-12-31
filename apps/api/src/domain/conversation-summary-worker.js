'use strict';
const { retentionExpired } = require('./memory-validity');
const legacy = require('./legacy-memory-worker-scope');

const { createSummary, supersedeActiveSummaries, validSummary } = require('./conversation-summary');

const { completedSources, compareMessages, generationAllowed, summaryReadAllowed } = require('./summary-sources');
const { captureScope, dispatchKey, dispatchPolicy, eligibleInput, invokeSummary, planDispatch, PROMPT:SUMMARY_PROMPT_VERSION } = require('./summary-dispatch');
const COMPLETED_TURN_MESSAGE_THRESHOLD = 60;
const MAX_SUMMARY_JOB_ATTEMPTS = 8;

function enqueueConversationSummary({ store, account, conversation, summaryGenerator, now = new Date(), allowPrevious = true, estimatedTokens, budgetTokens = Number(process.env.QIYU_MEMORY_SUMMARY_INPUT_BUDGET) }) {
  const policy = dispatchPolicy(summaryGenerator);
  if (!policy || account?.account_status !== 'OPEN' || account.deleted_at || legacy.blocked(store,account.account_id) || !generationAllowed(account.account_id)) return null;
  if (!validCharacter(store, conversation, account.account_id)) return null;
  const messages = messagesForConversation(store, conversation.conversation_id, now);
  const canReadPrevious = allowPrevious && summaryReadAllowed(account.account_id);
  // The source boundary remains usable without permission to read its derived text.
  const previous = validSummary([...store.conversationSummaries.values()], messages, conversation.conversation_id, account.revocation_epoch, now.toISOString());
  const pending = previous ? messagesAfter(messages, previous.source_to_id) : messages;
  if (!pending.length) return null;
  const budgeted = Number.isFinite(budgetTokens) && budgetTokens > 0;
  const used = estimatedTokens ?? (budgeted ? require('./daily-chat-usage').estimateInputTokens(
    [canReadPrevious ? previous?.text || '' : '', ...pending.map(item => item.text)].join('\n')) : 0);
  const rebuild = !previous && [...store.conversationSummaries.values()].some(s =>
    s.conversation_id === conversation.conversation_id && s.state === 'INVALIDATED');
  if (pending.length < COMPLETED_TURN_MESSAGE_THRESHOLD && !rebuild && !(budgeted && used * 5 > budgetTokens * 4)) return null;
  const sourceToId = pending[Math.min(pending.length, COMPLETED_TURN_MESSAGE_THRESHOLD) - 1].message_id;
  // SSE completes an already persisted user message in this transaction. Its
  // UPDATE will increment the PG row version after the queue record is flushed.
  const sources = messages.slice(0,messages.findIndex(m=>m.message_id === sourceToId)+1).map(message=>{
    const before = store.baseline?.messages.get(message.message_id);
    if (!before?.source_version || JSON.stringify(before) === JSON.stringify(message)) return message;
    return {...message,source_version:String(BigInt(before.source_version)+1n)};
  });
  const scope = captureScope(policy, conversation.character_id, sources, previous, canReadPrevious);
  const existing = [...store.conversationSummaryJobs.values()].find(job =>
    job.conversation_id === conversation.conversation_id && job.captured_revocation_epoch === account.revocation_epoch &&
    job.captured_character_version === store.characters.get(conversation.character_id).version &&
    (['PENDING','PROCESSING'].includes(job.state) ||
      (!canReadPrevious && job.state === 'COMPLETED' && job.source_to_id === sourceToId)));
  if (existing) return existing;
  const job = Object.freeze({ summary_scope:scope, allow_previous_summary:canReadPrevious, job_id: store.next('sumjob'), account_id: account.account_id, conversation_id: conversation.conversation_id, source_to_id: sourceToId, captured_revocation_epoch: account.revocation_epoch, captured_character_version: store.characters.get(conversation.character_id).version, state: 'PENDING', attempt_count: 0, next_attempt_at: now.toISOString(), last_error: null, created_at: now.toISOString(), completed_at: null });
  store.conversationSummaryJobs.set(job.job_id, job);
  if (store.outboxEvents) {
    const event = Object.freeze({ event_id: store.next('evt'), account_id: account.account_id, character_id: conversation.character_id || null, aggregate_type: 'CONVERSATION_SUMMARY_JOB', aggregate_id: job.job_id, event_type: 'conversation.summary_requested.v1', payload: { conversation_id: conversation.conversation_id, source_to_id: sourceToId, captured_revocation_epoch: account.revocation_epoch }, occurred_at: now.toISOString() });
    store.outboxEvents.set(event.event_id, event);
  }
  return job;
}

async function runNextConversationSummaryJob({ store, summaryGenerator, now, clock = () => now || new Date() }) {
  if (!generationAllowed() || typeof summaryGenerator !== 'function') return { state:'DISABLED' };
  if (store.client) throw new Error('USE_PERSISTENT_SUMMARY_REPOSITORY');
  const started = clock();
  const due = started.toISOString();
  const next = [...store.conversationSummaryJobs.values()].filter(item => !item.exhausted_at &&
    ((item.state === 'PENDING' && item.next_attempt_at <= due) ||
     (item.state === 'PROCESSING' && item.lease_expires_at <= due)))
    .sort((a,b) => a.created_at.localeCompare(b.created_at))[0];
  if (!next) return { state:'IDLE' };
  const job = Object.freeze({ ...next, state:'PROCESSING', attempt_count:next.attempt_count+1,
    lease_expires_at:new Date(+started+300000).toISOString(), last_error:null });
  store.conversationSummaryJobs.set(job.job_id, job);
  return createSummaryForJob({store,job,summaryGenerator,now:started,clock});
}

function updateJob(store, job, fields, state = fields.state) {
  store.conversationSummaryJobs.set(job.job_id, Object.freeze({...job,lease_expires_at:null,...fields}));
  return {state,job_id:job.job_id};
}

function retryJob(store,job,now,code) {
  if (job.attempt_count >= MAX_SUMMARY_JOB_ATTEMPTS) {
    const exhaustedAt = now.toISOString();
    recordSummaryDeadLetter(store, job, exhaustedAt);
    return updateJob(store,job,{state:'PENDING',exhausted_at:exhaustedAt,next_attempt_at:exhaustedAt,last_error:code},'DLQ');
  }
  const nextAttempt = new Date(+now + (2 ** job.attempt_count)*1000);
  return updateJob(store,job,{state:'PENDING',next_attempt_at:nextAttempt.toISOString(),last_error:code},'RETRY_SCHEDULED');
}

function stopJob(store,job,now,reason) {
  if (reason === 'RECONCILIATION_REQUIRED') return updateJob(store,job,{state:'PENDING',exhausted_at:now.toISOString(),
    last_error:'SUMMARY_RECONCILIATION_REQUIRED'},reason);
  if (reason === 'BUDGET_EXHAUSTED') {
    const tomorrow = new Date(now);
    tomorrow.setUTCHours(24,0,0,0);
    return updateJob(store,job,{state:'PENDING',next_attempt_at:tomorrow.toISOString(),last_error:'SUMMARY_BUDGET_EXHAUSTED'},reason);
  }
  return updateJob(store,job,{state:'CANCELLED',completed_at:now.toISOString(),last_error:reason});
}

function recordSummaryDeadLetter(store, job, occurredAt) {
  const existing = [...store.conversationSummaryDeadLetters.values()].find((item) => item.job_id === job.job_id);
  const deadLetter = Object.freeze({
    dead_letter_id: existing?.dead_letter_id || store.next('sumdlq'),
    job_id: job.job_id, account_id: job.account_id, conversation_id: job.conversation_id, source_to_id: job.source_to_id,
    attempt_count: job.attempt_count, error_code: 'SUMMARY_GENERATION_FAILED', occurred_at: existing?.occurred_at || occurredAt,
    state: 'OPEN', replay_count: existing?.replay_count || 0, last_replayed_at: existing?.last_replayed_at || null,
    last_replayed_by: existing?.last_replayed_by || null, last_replay_reason_sha256: existing?.last_replay_reason_sha256 || null
  });
  store.conversationSummaryDeadLetters.set(deadLetter.dead_letter_id, deadLetter);
  return deadLetter;
}

function replayConversationSummaryDeadLetter({ store, jobId, reviewerId, reasonHash, summaryGenerator, now = new Date() }) {
  const deadLetter = [...store.conversationSummaryDeadLetters.values()].find((item) => item.job_id === jobId);
  if (!deadLetter) return { state: 'NOT_FOUND' };
  if (deadLetter.replay_count >= 1) return { state: 'REPLAY_LIMIT_REACHED', dead_letter: deadLetter };
  const job = store.conversationSummaryJobs.get(jobId);
  if (!job || !job.exhausted_at) return { state: 'NOT_EXHAUSTED', dead_letter: deadLetter };
  if (!currentInput(store, job, summaryGenerator, now) || job.last_error === 'SUMMARY_RECONCILIATION_REQUIRED') return { state: 'SOURCE_REVOKED', dead_letter: deadLetter };
  const replayedAt = now.toISOString();
  const replayed = Object.freeze({ ...job, state: 'PENDING', exhausted_at: null, completed_at: null, next_attempt_at: replayedAt, last_error: 'manual summary DLQ replay requested' });
  const updatedDeadLetter = Object.freeze({
    ...deadLetter, state: 'REPLAYED', replay_count: deadLetter.replay_count + 1, last_replayed_at: replayedAt,
    last_replayed_by: reviewerId, last_replay_reason_sha256: reasonHash
  });
  store.conversationSummaryJobs.set(jobId, replayed);
  store.conversationSummaryDeadLetters.set(updatedDeadLetter.dead_letter_id, updatedDeadLetter);
  if (store.outboxEvents) {
    const event = Object.freeze({
      event_id: store.next('evt'), account_id: replayed.account_id, character_id: store.conversations.get(replayed.conversation_id)?.character_id || null,
      aggregate_type: 'CONVERSATION_SUMMARY_JOB', aggregate_id: replayed.job_id, event_type: 'conversation.summary_dlq_replayed.v1',
      payload: { conversation_id: replayed.conversation_id, source_to_id: replayed.source_to_id, replay_count: updatedDeadLetter.replay_count },
      occurred_at: replayedAt
    });
    store.outboxEvents.set(event.event_id, event);
  }
  return { state: 'REPLAY_SCHEDULED', summary_job: replayed, dead_letter: updatedDeadLetter };
}

function currentInput(store, job, summaryGenerator, now) {
  if (legacy.blocked(store,job.account_id)) return null;
  const account = store.accounts.get(job.account_id);
  const conversation = store.conversations.get(job.conversation_id);
  if (account?.account_status !== 'OPEN' || account.deleted_at || account.revocation_epoch !== job.captured_revocation_epoch ||
      !validCharacter(store, conversation, job.account_id, job.captured_character_version)) return null;
  const all = messagesForConversation(store, job.conversation_id, now);
  const source = all.slice(0, all.findIndex(m=>m.message_id === job.source_to_id)+1);
  const previous = validSummary([...store.conversationSummaries.values()], all, job.conversation_id, account.revocation_epoch, now.toISOString());
  return eligibleInput(job,conversation.character_id,source,previous,summaryGenerator);
}

async function createSummaryForJob({ store, job, summaryGenerator, now, clock = () => now || new Date() }) {
  const ownsLease = time => {
    const current = store.conversationSummaryJobs.get(job.job_id);
    return current === job && current.state === 'PROCESSING' && current.lease_expires_at > time.toISOString();
  };
  const stale = {state:'CANCELLED',job_id:job.job_id};
  if (!ownsLease(now)) return stale;
  const input = currentInput(store,job,summaryGenerator,now);
  if (!input) return stopJob(store,job,now,'SUMMARY_SCOPE_REVOKED');
  const ledger = store.conversationSummaryDispatches ??= new Map();
  const key = dispatchKey(job);
  const rows = [...ledger.values()].filter(row => row.account_id === job.account_id && row.state !== 'LOCAL_FAILURE');
  const used = rows.filter(row => row.reserved_at.slice(0,10) === now.toISOString().slice(0,10)).length;
  const plan = planDispatch(job,input,rows.filter(row=>row.input_key===key),used);
  if (!plan.call) return stopJob(store,job,now,plan.state);
  const call = Object.freeze({...plan.call,reserved_at:now.toISOString()});
  ledger.set(call.call_id,call);
  const {receipt,generated} = await invokeSummary(job,input,call,summaryGenerator);
  const finished = clock();
  const createdAt = finished.toISOString();
  ledger.set(call.call_id,Object.freeze({...call,...receipt,responded_at:createdAt}));
  if (!ownsLease(finished)) return stale;
  if (receipt.state === 'UNKNOWN') return stopJob(store,job,finished,'RECONCILIATION_REQUIRED');
  const refreshed = currentInput(store,job,summaryGenerator,finished);
  if (!refreshed) return stopJob(store,job,finished,'SUMMARY_SCOPE_REVOKED');
  if (receipt.state === 'LOCAL_FAILURE' || (receipt.state === 'INVALID' && call.call_number < 2))
    return retryJob(store,job,finished,'SUMMARY_'+receipt.state);
  if (receipt.state !== 'RETURNED') return stopJob(store,job,finished,'SUMMARY_'+receipt.state);
  const account = store.accounts.get(job.account_id);
  const summary = createSummary({
    summaryId:store.next('sum'), accountId:job.account_id, conversationId:job.conversation_id,
    messages:refreshed.included, revocationEpoch:job.captured_revocation_epoch, text:generated.text,
    modelRouteId:generated.modelVersion, promptVersion:generated.promptVersion || SUMMARY_PROMPT_VERSION,
    retentionExpiresAt:earliestRetentionExpiry(refreshed.included,account.raw_interaction_retention_days,finished), createdAt
  });
  for (const superseded of supersedeActiveSummaries([...store.conversationSummaries.values()], job.conversation_id, createdAt)) {
    store.conversationSummaries.set(superseded.summary_id,superseded);
  }
  store.conversationSummaries.set(summary.summary_id,summary);
  const completed = updateJob(store,job,{state:'COMPLETED',completed_at:createdAt});
  enqueueConversationSummary({store,account,conversation:store.conversations.get(job.conversation_id),
    summaryGenerator,allowPrevious:job.allow_previous_summary,now:finished});
  const metadata = {provider:generated.provider,modelVersion:generated.modelVersion,usage:generated.usage || null};
  return {...completed,...metadata,summary:{summary,...metadata}};
}

function validCharacter(store, conversation, accountId, version) {
  const character = store.characters?.get(conversation?.character_id);
  return Boolean(privateSummarySource(conversation) && !conversation.deleted_at && conversation.status !== 'DELETED' &&
    character && character.account_id === accountId && conversation.account_id === accountId && character.status === 'ACTIVE' &&
    !character.deleted_at && Number.isSafeInteger(character.version) && (version === undefined || character.version === version));
}

function privateSummarySource(item) {
  return Boolean(item && (item.domain === undefined || item.domain === 'PRIVATE_REAL') &&
    (item.surface === undefined || item.surface === 'PRIVATE') && !item.room_id && !item.activity_id);
}

function messagesForConversation(store, conversationId, now) {
  const conversation = store.conversations.get(conversationId);
  const policy = require('./memory-fact-controls').factRecallFilter(store,conversation.account_id,conversation.character_id,'');
  return completedSources([...store.messages.values()].filter(message =>
    message.conversation_id === conversationId && privateSummarySource(message) && !legacy.scopedSource(message) &&
    !retentionExpired(message, now.getTime()) &&
    policy.allowMessage(message)).sort(compareMessages));
}
function messagesAfter(messages, messageId) {
  const index = messages.findIndex((message) => message.message_id === messageId);
  return index < 0 ? [] : messages.slice(index + 1);
}
function earliestRetentionExpiry(messages, days, now) {
  const expiries = messages.map((message) => message.retention_expires_at).filter(Boolean).sort();
  return expiries[0] || new Date(now.getTime() + (Number.isInteger(days) ? days : 90) * 86400000).toISOString();
}
function cancelConversationSummaryJobs(store, conversationId, now = new Date().toISOString()) {
  for (const job of store.conversationSummaryJobs.values()) {
    if (job.conversation_id !== conversationId || !['PENDING', 'PROCESSING'].includes(job.state)) continue;
    store.conversationSummaryJobs.set(job.job_id, Object.freeze({ ...job, state: 'CANCELLED', completed_at: now, last_error: 'source messages were revoked before summary generation' }));
  }
}
function startConversationSummaryWorker(store, summaryGenerator, { intervalMs = 5_000, clock = () => new Date() } = {}) {
  if (typeof summaryGenerator !== 'function') return { stop() {} };
  const run = () => runNextConversationSummaryJob({ store, summaryGenerator, clock }).catch(() => {
    console.error('SUMMARY_WORKER_FAILED');
    return {state:'FAILED'};
  });
  const timer = setInterval(run, intervalMs);
  timer.unref();
  return { stop: () => clearInterval(timer), runOnce: run };
}

module.exports = { COMPLETED_TURN_MESSAGE_THRESHOLD, MAX_SUMMARY_JOB_ATTEMPTS, SUMMARY_PROMPT_VERSION, cancelConversationSummaryJobs, createSummaryForJob, enqueueConversationSummary, replayConversationSummaryDeadLetter, runNextConversationSummaryJob, startConversationSummaryWorker };
