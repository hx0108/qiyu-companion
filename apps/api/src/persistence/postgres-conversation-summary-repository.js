'use strict';

const { randomUUID } = require('node:crypto');
const { captureScope, dispatchKey, eligibleInput, planDispatch } = require('../domain/summary-dispatch');
const { generationAllowed, summaryReadAllowed, completedSources, compareMessages } = require('../domain/summary-sources');
const { createSummary, validSummary } = require('../domain/conversation-summary');
const { hasPersistedScope, summaryClaimGuard } = require('./memory-scope-exists');

const DEFAULT_LEASE_SECONDS = 300;

class PostgresConversationSummaryRepository {
  constructor({ pool, leaseSeconds = DEFAULT_LEASE_SECONDS }) {
    if (!pool || typeof pool.connect !== 'function') throw new TypeError('A PostgreSQL pool is required');
    if (!Number.isInteger(leaseSeconds) || leaseSeconds < 60 || leaseSeconds > 3600) throw new TypeError('leaseSeconds must be an integer between 60 and 3600');
    this.pool = pool;
    this.leaseSeconds = leaseSeconds;
  }

  async claimNext(accountId = null) {
    if (!generationAllowed(accountId)) return null;
    return this.withWorkerScope(async client => {
      const guard = await summaryClaimGuard(client);
      if (guard==='blocked') return null;
      const claimed = await client.query(`WITH next_job AS (
        SELECT job_id FROM conversation_summary_jobs
         WHERE ($2::uuid IS NULL OR account_id=$2) AND exhausted_at IS NULL AND
          ${guard==='filter'?'app.v41_legacy_summary_allowed(job_id,account_id) AND':''}
          ((state='PENDING' AND next_attempt_at <= CURRENT_TIMESTAMP)
           OR (state='PROCESSING' AND lease_expires_at <= CURRENT_TIMESTAMP))
         ORDER BY next_attempt_at, created_at, job_id FOR UPDATE SKIP LOCKED LIMIT 1
      ) UPDATE conversation_summary_jobs AS job
           SET state='PROCESSING', attempt_count=job.attempt_count+1,
               last_attempt_at=clock_timestamp(), lease_expires_at=clock_timestamp()+($1 * INTERVAL '1 second'), last_error=NULL
          FROM next_job WHERE job.job_id=next_job.job_id
      RETURNING job.job_id, job.account_id, job.conversation_id, job.source_to_id, job.captured_revocation_epoch,
        job.captured_character_version, job.attempt_count, job.allow_previous_summary, job.summary_scope`,[this.leaseSeconds,accountId]);
      if (!claimed.rows.length) return null;
      const job = claimed.rows[0];
      if (!generationAllowed(job.account_id) || !job.summary_scope || job.captured_character_version == null) {
        await stopJob(client,job,'SUMMARY_MISSING_AUTHORIZATION');
        return null;
      }
      return job;
    });
  }

  async legacyDispatchAllowed(job) {
    return this.withWorkerScope(async client=>!(await hasPersistedScope(client,job.account_id,job.job_id)));
  }

  async prepareDispatch(job,generator) {
    return this.withWorkerScope(async client => {
      const {input,stale} = await lockedInput(client,job,generator);
      if (stale) return {state:'STALE'};
      if (!input) return stopJob(client,job,'SUMMARY_SCOPE_REVOKED');
      const prior = await client.query(`SELECT state, job_id FROM conversation_summary_dispatches
        WHERE input_key=$1 AND state <> 'LOCAL_FAILURE'`,[dispatchKey(job)]);
      const used = await client.query(`SELECT count(*) AS used FROM conversation_summary_dispatches
        WHERE account_id=$1 AND reserved_at >= date_trunc('day',clock_timestamp(),'UTC') AND state <> 'LOCAL_FAILURE'`,[job.account_id]);
      const plan = planDispatch(job,input,prior.rows,Number(used.rows[0].used));
      const call = plan.call;
      if (!call) return stopJob(client,job,plan.state);
      const started = Date.now();
      const reservation = await client.query(`INSERT INTO conversation_summary_dispatches
        (call_id,account_id,job_id,attempt_count,input_key,call_number,provider,model_version)
        SELECT $1,$2,$3,$4,$5,$6,$7,$8 FROM conversation_summary_jobs
          WHERE job_id=$3 AND state='PROCESSING' AND attempt_count=$4 AND lease_expires_at > clock_timestamp()
        RETURNING reserved_at`,[call.call_id,job.account_id,job.job_id,job.attempt_count,call.input_key,call.call_number,call.provider,call.model_version]);
      if (!reservation.rows.length) return {state:'STALE'};
      return {...plan,input,deadline:started + input.expiresAt - Date.parse(value(reservation.rows[0].reserved_at))};
    });
  }

  async complete(job,generated,latencyMs,call,receipt,generator) {
    if (!call || !receipt) throw new Error('SUMMARY_RESERVATION_REQUIRED');
    // A rejected/late candidate and even a failed publication transaction must
    // not erase the provider receipt. Repeated receipts cannot bill twice.
    const recorded = await this.withWorkerScope(async client => {
      const saved = await client.query(`UPDATE conversation_summary_dispatches SET state=$4,
          responded_at=clock_timestamp(),provider_request_id=coalesce(provider_request_id,$5),input_tokens=$6,output_tokens=$7
        WHERE call_id=$1 AND job_id=$2 AND attempt_count=$3 AND state='DISPATCHED'
          AND (provider_request_id IS NULL OR $5::text IS NULL OR provider_request_id=$5) RETURNING call_id`,
      [call.call_id,job.job_id,job.attempt_count,receipt.state,receipt.provider_request_id,receipt.input_tokens,receipt.output_tokens]);
      if (!saved.rows.length) return false;
      // Legacy metrics require integers. The dispatch ledger keeps missing usage nullable.
      const usage = generated?.usage || receipt;
      await client.query(`INSERT INTO operation_metrics (metric_id, account_id, capability, provider, model_version, input_tokens, output_tokens, latency_ms, outcome)
        VALUES ($1,$2,'CONVERSATION_SUMMARY_GENERATION',$3,$4,$5,$6,$7,$8)`,
      [call.call_id,job.account_id,call.provider,call.model_version,usageNumber(usage.input_tokens ?? usage.prompt_tokens),
        usageNumber(usage.output_tokens ?? usage.completion_tokens),
        Math.min(3600000,Math.max(0,Math.floor(latencyMs))),receipt.state === 'RETURNED' ? 'COMPLETED' : 'FAILED']);
      return true;
    });
    if (!recorded) return {state:'STALE'};
    return this.withWorkerScope(async client => {
      const {input,stale} = await lockedInput(client,job,generator);
      if (stale) return {state:'CANCELLED'};
      if (receipt.state === 'UNKNOWN') return stopJob(client,job,'RECONCILIATION_REQUIRED');
      if (!input) return stopJob(client,job,'SUMMARY_SCOPE_REVOKED');
      if (receipt.state === 'LOCAL_FAILURE' || (receipt.state === 'INVALID' && call.call_number === 1))
        return retryJob(client,job,'SUMMARY_'+receipt.state);
      if (receipt.state !== 'RETURNED') return stopJob(client,job,'SUMMARY_'+receipt.state);
      const {included} = input;
      const expiry = included.map((message) => message.retention_expires_at).filter(Boolean).sort()[0];
      const summary = createSummary({ summaryId: randomUUID(), accountId: job.account_id, conversationId: job.conversation_id, messages: included,
        revocationEpoch: Number(job.captured_revocation_epoch), text: generated.text, modelRouteId: generated.modelVersion,
        promptVersion: generated.promptVersion || 'conversation-summary.v2', retentionExpiresAt: expiry, createdAt: new Date().toISOString() });
      await client.query(`UPDATE conversation_summaries SET state = 'SUPERSEDED'
        WHERE account_id = $1 AND conversation_id = $2 AND state = 'ACTIVE'`, [job.account_id, job.conversation_id]);
      await client.query(`INSERT INTO conversation_summaries (summary_id, account_id, conversation_id, source_from_id, source_to_id, summary_ciphertext, model_route_id, prompt_version, source_checksum, revocation_epoch, state, created_at, retention_expires_at)
        VALUES ($1, $2, $3, $4, $5, convert_to($6, 'UTF8'), $7, $8, $9, $10, 'ACTIVE', $11::timestamptz, $12::timestamptz)`, [summary.summary_id, summary.account_id, summary.conversation_id, summary.source_from_id, summary.source_to_id, summary.text, summary.model_route_id, summary.prompt_version, summary.source_checksum, summary.revocation_epoch, summary.created_at, summary.retention_expires_at]);
      const published = await client.query(`UPDATE conversation_summary_jobs SET state='COMPLETED',completed_at=clock_timestamp(),lease_expires_at=NULL
        WHERE job_id=$1 AND attempt_count=$2 AND state='PROCESSING' AND lease_expires_at > clock_timestamp()
         AND $3::timestamptz > clock_timestamp() RETURNING job_id`,[job.job_id,job.attempt_count,expiry]);
      if (!published.rows.length || !generationAllowed(job.account_id) || (input.previous_summary && !summaryReadAllowed(job.account_id)))
        throw new Error('SUMMARY_LEASE_OR_POLICY_EXPIRED');
      await enqueueSuccessor(client,job,input,summary);
      return {state:'COMPLETED',summary_id:summary.summary_id};
    });
  }

  async fail(jobId, _errorMessage, _latencyMs, attempt) {
    return this.withWorkerScope(async client => {
      const task = await client.query(`SELECT job_id,attempt_count,account_id FROM conversation_summary_jobs
        WHERE job_id=$1 AND state='PROCESSING' AND attempt_count=$2 AND lease_expires_at > clock_timestamp()
        FOR UPDATE`,[jobId,attempt]);
      if (!task.rows.length) return {state:'STALE'};
      const sent = await client.query('SELECT state FROM conversation_summary_dispatches WHERE job_id=$1 AND attempt_count=$2',[jobId,attempt]);
      if (sent.rows.length) return stopJob(client,task.rows[0],'RECONCILIATION_REQUIRED');
      const job=task.rows[0];
      if (!generationAllowed(job.account_id) || await hasPersistedScope(client,job.account_id,job.job_id)) return stopJob(client,job,'SUMMARY_SCOPE_REVOKED');
      return retryJob(client,job,'SUMMARY_PREPARATION_FAILED');
    });
  }

  async withWorkerScope(work) { const client = await this.pool.connect(); try { await client.query('BEGIN'); await client.query('SET LOCAL ROLE qiyu_conversation_summary_worker'); const result = await work(client); await client.query('COMMIT'); return result; } catch (error) { try { await client.query('ROLLBACK'); } catch {} throw error; } finally { client.release(); } }
}

async function lockedInput(client,job,generator) {
  await client.query('SELECT app.lock_summary_scope($1)',[job.job_id]);
  if (!generationAllowed(job.account_id) || await hasPersistedScope(client,job.account_id,job.job_id)) return {};
  const guard = await client.query(`SELECT a.account_status,a.revocation_epoch,c.character_id,c.status,
      ch.status AS character_status,ch.deleted_at AS character_deleted_at,ch.version AS character_version
    FROM accounts a JOIN conversations c USING(account_id) JOIN characters ch USING(account_id,character_id)
    WHERE a.account_id=$1 AND c.conversation_id=$2 AND a.deleted_at IS NULL AND c.deleted_at IS NULL
      AND c.retention_expires_at > clock_timestamp()`,[job.account_id,job.conversation_id]);
  const current = guard.rows[0];
  const task = await client.query(`SELECT state,lease_expires_at FROM conversation_summary_jobs
    WHERE job_id=$1 AND attempt_count=$2 AND lease_expires_at > clock_timestamp() AND account_id=$3 AND conversation_id=$4
      AND source_to_id=$5 AND captured_revocation_epoch=$6 AND captured_character_version=$7 AND summary_scope=$8::jsonb
      AND allow_previous_summary=$9 FOR UPDATE`,
    [job.job_id,job.attempt_count,job.account_id,job.conversation_id,job.source_to_id,job.captured_revocation_epoch,
      job.captured_character_version,job.summary_scope,job.allow_previous_summary]);
  if (task.rows[0]?.state !== 'PROCESSING') return {stale:true};
  if (!generationAllowed(job.account_id) || current?.account_status !== 'OPEN' || current.status === 'DELETED' ||
      current.character_status !== 'ACTIVE' || current.character_deleted_at ||
      String(current.character_version) !== String(job.captured_character_version) ||
      String(current.revocation_epoch) !== String(job.captured_revocation_epoch)) return {};
  const all = await sourceMessages(client,job.conversation_id);
  const source = all.slice(0,all.findIndex(message=>message.message_id === job.source_to_id)+1);
  const canRead = Boolean(job.allow_previous_summary && summaryReadAllowed(job.account_id));
  const summaries = await client.query(`SELECT summary_id,account_id,conversation_id,source_from_id,source_to_id,
      CASE WHEN $2::boolean THEN convert_from(summary_ciphertext,'UTF8') END AS text,
      model_route_id,prompt_version,source_checksum,revocation_epoch,state,created_at,invalidated_at,retention_expires_at
    FROM conversation_summaries WHERE conversation_id=$1 AND account_id=$3 AND state='ACTIVE' AND retention_expires_at > clock_timestamp()`,
    [job.conversation_id,canRead,job.account_id]);
  const previous = validSummary(summaries.rows.map(mapSummary),all,job.conversation_id,Number(job.captured_revocation_epoch));
  const input = eligibleInput(job,current.character_id,source,previous,generator);
  if (!input) return {};
  const expiresAt = Date.parse(value(task.rows[0].lease_expires_at));
  return {input:{...input,all,expiresAt}};
}

async function sourceMessages(client,conversationId) {
  const result = await client.query(`SELECT m.message_id,m.conversation_id,m.actor,convert_from(m.content_ciphertext,'UTF8') AS text,
      m.version,m.created_at,m.retention_expires_at,m.memory_turn,m.ai_generated,m.attachments,m.shared_dependencies,m.call_session_id
    FROM messages m WHERE m.conversation_id=$1 AND m.deleted_at IS NULL
     AND NOT m.memory_refused AND m.memory_revoked_at IS NULL
     AND m.retention_expires_at > clock_timestamp()
     AND NOT EXISTS (SELECT 1 FROM conversations c JOIN relationship_assets a USING (account_id,character_id)
       WHERE c.conversation_id=m.conversation_id AND a.state='ACTIVE' AND a.fact_conflict='OPEN')
   ORDER BY m.created_at,m.message_id`,[conversationId]);
  return completedSources(result.rows.map(row => ({...row,created_at:value(row.created_at),
    retention_expires_at:value(row.retention_expires_at)})).sort(compareMessages));
}

async function enqueueSuccessor(client,job,input,summary) {
  const {all,policy} = input;
  const start = all.findIndex(m=>m.message_id === job.source_to_id)+1;
  const pending = all.slice(start);
  if (!pending.length) return;
  const allow = Boolean(job.allow_previous_summary && summaryReadAllowed(job.account_id));
  if (pending.length < 60) {
    const budget = Number(process.env.QIYU_MEMORY_SUMMARY_INPUT_BUDGET);
    if (!Number.isFinite(budget) || budget <= 0) return;
    const used = require('../domain/daily-chat-usage').estimateInputTokens([allow ? summary.text : '',...pending.map(m=>m.text)].join('\n'));
    if (used*5 <= budget*4) return;
  }
  const next = all.slice(0,start+60);
  const scope = captureScope(policy,job.summary_scope.character_id,next,summary,allow);
  await client.query('SELECT app.enqueue_summary_successor($1,$2,$3::jsonb,$4)',[job.job_id,next.at(-1).message_id,scope,allow]);
}

async function stopJob(client,job,reason) {
  const pause = reason === 'RECONCILIATION_REQUIRED';
  const budget = reason === 'BUDGET_EXHAUSTED';
  const updated = await client.query(`UPDATE conversation_summary_jobs SET
      state=CASE WHEN $3 OR $4 THEN 'PENDING' ELSE 'CANCELLED' END,lease_expires_at=NULL,
      completed_at=CASE WHEN $3 OR $4 THEN NULL ELSE clock_timestamp() END,
      next_attempt_at=CASE WHEN $4 THEN date_trunc('day',clock_timestamp(),'UTC')+INTERVAL '24 hours' ELSE next_attempt_at END,
      exhausted_at=CASE WHEN $3 THEN clock_timestamp() ELSE NULL END,last_error=$5
    WHERE job_id=$1 AND attempt_count=$2 AND state='PROCESSING' AND lease_expires_at > clock_timestamp()
    RETURNING job_id`,[job.job_id,job.attempt_count,pause,budget,pause || budget ? 'SUMMARY_'+reason : reason]);
  if (!updated.rows.length) return {state:'STALE'};
  return {state:pause || budget ? reason : 'CANCELLED'};
}

async function retryJob(client,job,code) {
  const updated = await client.query(`UPDATE conversation_summary_jobs SET state='PENDING',lease_expires_at=NULL,
      next_attempt_at=clock_timestamp()+(power(2,LEAST(attempt_count,8))*INTERVAL '1 second'),
      exhausted_at=CASE WHEN attempt_count >= 8 THEN clock_timestamp() ELSE NULL END,last_error=$3
    WHERE job_id=$1 AND attempt_count=$2 AND state='PROCESSING' AND lease_expires_at > clock_timestamp()
    RETURNING job_id,account_id,conversation_id,source_to_id,attempt_count,exhausted_at`,[job.job_id,job.attempt_count,code]);
  const row = updated.rows[0];
  if (!row) return {state:'STALE'};
  if (!row.exhausted_at) return {state:'RETRY_SCHEDULED'};
  await client.query(`INSERT INTO conversation_summary_dead_letters (job_id,account_id,conversation_id,source_to_id,attempt_count,error_code)
    VALUES ($1,$2,$3,$4,$5,'SUMMARY_GENERATION_FAILED') ON CONFLICT (job_id) DO NOTHING`,
  [row.job_id,row.account_id,row.conversation_id,row.source_to_id,row.attempt_count]);
  return {state:'DLQ'};
}
function mapSummary(row) { return { ...row, revocation_epoch: Number(row.revocation_epoch), created_at: value(row.created_at), invalidated_at: row.invalidated_at ? value(row.invalidated_at) : null, retention_expires_at: value(row.retention_expires_at) }; }
function value(input) { return input instanceof Date ? input.toISOString() : String(input); }
function usageNumber(value) { return Number.isSafeInteger(value) && value >= 0 && value <= 2147483647 ? value : 0; }
module.exports = { DEFAULT_LEASE_SECONDS, PostgresConversationSummaryRepository };
