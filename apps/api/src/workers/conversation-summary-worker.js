'use strict';

const { dispatchPolicy, invokeSummary } = require('../domain/summary-dispatch');
const { generationAllowed, summaryReadAllowed } = require('../domain/summary-sources');

// This worker owns the second model call and the derived-data commit. The API
// only enqueues a task; a worker failure must never turn a completed chat into
// a failed user request.
class ConversationSummaryWorker {
  constructor({ repository, summaryGenerator }) {
    if (!repository || typeof repository.claimNext !== 'function' || typeof repository.complete !== 'function' || typeof repository.fail !== 'function') throw new TypeError('A conversation summary repository is required');
    if (typeof summaryGenerator !== 'function') throw new TypeError('A conversation summary generator is required');
    this.repository = repository;
    this.summaryGenerator = summaryGenerator;
  }

  async runOnce(accountId = null) {
    if (!generationAllowed(accountId)) return {state:'DISABLED'};
    const policy = dispatchPolicy(this.summaryGenerator);
    if (!policy) return {state:'DISABLED',reason:'SUMMARY_AUTHORIZATION_REQUIRED'};
    const job = await this.repository.claimNext(accountId);
    if (!job) return { state: 'IDLE' };
    if (this.repository.prepareDispatch) {
      let plan;
      try {
        plan = await this.repository.prepareDispatch(job,this.summaryGenerator);
      } catch (error) {
        // The reservation transaction may have committed even if its reply
        // was lost. fail() checks the ledger first and quarantines ambiguity.
        await this.repository.fail(job.job_id,'SUMMARY_PREPARATION_FAILED',0,job.attempt_count);
        throw error;
      }
      if (!plan.call) return {state:plan.state,job_id:job.job_id};
      const legacyAllowed=!this.repository.legacyDispatchAllowed ||
        await this.repository.legacyDispatchAllowed(job)===true;
      const started = Date.now();
      const { input, call } = plan;
      const current = dispatchPolicy(this.summaryGenerator);
      const allowed = legacyAllowed && generationAllowed(job.account_id) && (!input.previous_summary || summaryReadAllowed(job.account_id)) &&
        JSON.stringify(current) === JSON.stringify(input.policy) && started < plan.deadline;
      const result = allowed ? await invokeSummary(job,input,call,this.summaryGenerator) : {receipt:{state:'REJECTED'}};
      // Never turn a failed or ambiguous database commit into another model call.
      const outcome = await this.repository.complete(job,result.generated,Date.now()-started,call,result.receipt,this.summaryGenerator);
      return {state:outcome.state,job_id:job.job_id,summary_id:outcome.summary_id || null};
    }
    // Legacy in-process test repositories have no supplier or external budget.
    if (policy.provider !== 'local') throw new Error('SUMMARY_DISPATCH_LEDGER_REQUIRED');
    const modelStartedAt = Date.now();
    try {
      if (!generationAllowed(job.account_id) || (job.previous_summary && !summaryReadAllowed(job.account_id))) {
        return {state:'DISABLED', job_id:job.job_id};
      }
      const generated = await this.summaryGenerator({ conversationId: job.conversation_id, previousSummary: job.previous_summary?.text || null, messages: job.pending_messages });
      if (!generationAllowed(job.account_id) || (job.previous_summary && !summaryReadAllowed(job.account_id))) {
        return {state:'CANCELLED',job_id:job.job_id};
      }
      if (!generated || typeof generated.text !== 'string' || !generated.text.trim() || !generated.provider || !generated.modelVersion) throw new TypeError('conversation summary generator returned invalid result');
      const result = await this.repository.complete(job, generated, Date.now() - modelStartedAt);
      return { state: result.state, job_id: job.job_id, summary_id: result.summary_id || null };
    } catch (error) {
      if (!generationAllowed(job.account_id)) return {state:'CANCELLED',job_id:job.job_id};
      const failure = await this.repository.fail(job.job_id, safeErrorMessage(error), Date.now() - modelStartedAt, job.attempt_count);
      if (failure?.state === 'STALE') return {state:'STALE', job_id:job.job_id};
      return { state: 'RETRY_SCHEDULED', job_id: job.job_id };
    }
  }
}

function safeErrorMessage(error) { return String(error?.message || 'conversation summary worker failed').replace(/[\r\n\t]+/g, ' ').slice(0, 1000); }
module.exports = { ConversationSummaryWorker, safeErrorMessage };
