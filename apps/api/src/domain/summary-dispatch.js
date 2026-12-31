'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { MAX_SUMMARY_CHARACTERS } = require('./conversation-summary');
const { generationAllowed, summaryReadAllowed } = require('./summary-sources');
const { scopedSource } = require('./legacy-memory-worker-scope');

const PURPOSE = 'CONVERSATION_SUMMARY_GENERATION';
const PROMPT = 'conversation-summary.v2';
function digest(data) {
  return createHash('sha256').update(JSON.stringify(data)).digest('hex');
}

// Unlabelled callbacks are in-process development generators. All supplier
// routes require their own purpose revision and a positive per-account cap.
function dispatchPolicy(generator, env = process.env) {
  if (env.NODE_ENV === 'production') {
    const { assertRuntimeConfiguration, StartupConfigurationError } = require('../production/startup');
    try {
      const config = assertRuntimeConfiguration(env);
      if (!config.featureFlags.CONVERSATION_SUMMARY_WRITE || config.providerBindings.LLM !== generator?.provider) return null;
    } catch (error) {
      if (error instanceof StartupConfigurationError) return null;
      throw error;
    }
  }
  if (!generator?.provider) return { provider:'local', model:'local', route:'local', version:'local', limit:Infinity, prompt:PROMPT };
  const version = env.QIYU_MEMORY_SUMMARY_POLICY_VERSION?.trim();
  const limit = Number(env.QIYU_MEMORY_SUMMARY_DAILY_CALL_LIMIT);
  if (!version || !/^[a-zA-Z0-9._-]{1,80}$/.test(version) || version === 'off' ||
      !Number.isSafeInteger(limit) || limit < 1 || !generator.modelVersion || !generator.routeId) return null;
  return { provider:generator.provider, model:generator.modelVersion, route:generator.routeId, version, limit,
    prompt:generator.promptVersion || PROMPT };
}

function captureScope(policy, characterId, sources, previous, allowPrevious) {
  return Object.freeze({
    purpose:PURPOSE, character_id:characterId,
    policy_version:policy.version, route:digest([policy.provider,policy.model,policy.route,policy.prompt]),
    previous_id:previous?.summary_id || null,
    previous_digest:allowPrevious && previous ? digest(previous.text) : null,
    source_digest:digest(sources.map(m=>[m.message_id, String(m.source_version ?? m.version ?? 1), m.actor, m.text, m.memory_turn?.source_id || null]))
  });
}

function eligibleInput(job, characterId, sources, previous, generator) {
  const scope = job.summary_scope;
  const policy = dispatchPolicy(generator);
  if (!policy || !generationAllowed(job.account_id) || !scope || !characterId || job.captured_character_version == null ||
      !Number.isSafeInteger(Number(job.captured_character_version)) || job.captured_revocation_epoch == null ||
      !sources.length || sources.some(scopedSource) || sources.at(-1).message_id !== job.source_to_id) return null;
  const canRead = Boolean(job.allow_previous_summary && summaryReadAllowed(job.account_id));
  const check = captureScope(policy, characterId, sources, previous, canRead);
  if (Object.keys(check).some(key => check[key] !== scope[key])) return null;
  const start = previous ? sources.findIndex(m => m.message_id === previous.source_to_id) + 1 : 0;
  const pending = sources.slice(start);
  if ((previous && !start) || !pending.length || pending.length > 60 || pending.length % 2) return null;
  return { policy, previous_summary:canRead ? previous : null, included:canRead && previous ? sources : pending,
    pending_messages:pending.map(({message_id,actor,text})=>({message_id,actor,text})) };
}

function dispatchKey(job) {
  return digest([job.account_id,job.conversation_id,job.source_to_id,Number(job.captured_revocation_epoch),
    job.summary_scope.character_id,Number(job.captured_character_version),job.summary_scope.source_digest]);
}

function planDispatch(job, input, prior, used) {
  if (prior.some(row=>['DISPATCHED','UNKNOWN'].includes(row.state))) return {state:'RECONCILIATION_REQUIRED'};
  if (prior.length >= 2 || prior.some(row=>row.state!=='INVALID' || row.job_id!==job.job_id)) return {state:'CANCELLED'};
  if (used >= input.policy.limit) return {state:'BUDGET_EXHAUSTED'};
  const call = { call_id:randomUUID(), account_id:job.account_id, job_id:job.job_id, attempt_count:job.attempt_count,
    input_key:dispatchKey(job), call_number:prior.length+1, provider:input.policy.provider, model_version:input.policy.model,
    state:'DISPATCHED', charged_micros:null, refunded_micros:null };
  return {state:'DISPATCHED', call};
}

function tokenCount(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= 2147483647 ? value : null;
}

function receipt(state, generated) {
  const usage = generated?.usage;
  const requestId = generated?.providerRequestId;
  return {state, provider_request_id:typeof requestId==='string' && /^[\w.:/-]{1,200}$/.test(requestId) ? requestId : null,
    input_tokens:tokenCount(usage?.input_tokens ?? usage?.prompt_tokens),
    output_tokens:tokenCount(usage?.output_tokens ?? usage?.completion_tokens)};
}

async function invokeSummary(job, input, call, generator) {
  let generated;
  try {
    generated = await generator({callId:call.call_id, conversationId:job.conversation_id,
      previousSummary:input.previous_summary?.text || null, messages:input.pending_messages});
  } catch (error) {
    if (error?.code === 'SUMMARY_EVIDENCE_INVALID' && error.receipt) return {receipt:receipt('INVALID',error.receipt)};
    if (error?.code === 'QWEN_UPSTREAM_REJECTED' && error.details?.upstream_status >= 400 &&
        error.details.upstream_status < 500 && error.details.upstream_status !== 408) return {receipt:receipt('REJECTED')};
    if (call.provider==='local' && !error?.code) return {receipt:receipt('LOCAL_FAILURE')};
    return {receipt:receipt('UNKNOWN')};
  }
  if (call.provider !== 'local' && (generated?.provider !== call.provider || generated?.modelVersion !== call.model_version ||
      (generated.promptVersion && generated.promptVersion !== input.policy.prompt))) return {receipt:receipt('REJECTED',generated)};
  const valid = typeof generated?.text === 'string' && generated.text.trim().length > 0 &&
    generated.text.trim().length <= MAX_SUMMARY_CHARACTERS && generated.provider && generated.modelVersion;
  return {generated, receipt:receipt(valid ? 'RETURNED' : 'INVALID',generated)};
}

module.exports = { captureScope, dispatchKey, dispatchPolicy, eligibleInput, invokeSummary, planDispatch, PROMPT, PURPOSE };
