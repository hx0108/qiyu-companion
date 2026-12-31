'use strict';

const { randomUUID } = require('node:crypto');
const jobs = require('./interaction-journal-jobs');
const { journalSourceResolver } = require('./interaction-journal-sources');
const { reserveJobUsage, settleJobUsage, reconcileJobUsage } = require('./companion-job-usage');

function transact(store, accountId, jobId, operation) {
  return typeof store.withAccountTransaction === 'function'
    ? store.withAccountTransaction(accountId, operation, { lockMemory: true, lockDailyUsage: true, companionJobScope: { jobId } })
    : operation(store);
}

async function reconcileJournalJob({ store, accountId, jobId, now = Date.now() }) {
  return transact(store, accountId, jobId, scoped => {
    const job = scoped.companionJobs.get(jobId);
    if (!job || job.account_id !== accountId) {
      throw Object.assign(new Error('RESOURCE_NOT_FOUND'), { code: 'RESOURCE_NOT_FOUND', status: 404 });
    }
    reconcileJobUsage(scoped,job,now);
    if (job.state === 'RUNNING' && Date.parse(job.lease_until) <= now) {
      job.state = 'FAILED';
      job.error_code = 'JOURNAL_LEASE_EXPIRED';
      job.epoch++;
      job.version++;
      job.lease_token = null;
      job.lease_until = null;
      job.updated_at = new Date(now).toISOString();
    }
    return jobs.getJournalJob(scoped, { accountId, jobId });
  });
}

async function executeJournalJob({ store, accountId, jobId, generator, moderator, leaseMs = 30000 }) {
  const lease = await transact(store, accountId, jobId, scoped =>
    jobs.claimJournalJob(scoped, { accountId, jobId, workerId: randomUUID(), leaseMs }));
  const token = { accountId, jobId, leaseToken: lease.lease_token, epoch: lease.epoch };
  let failureCode = 'JOURNAL_GENERATION_FAILED';
  let providerOutput;
  const settle = () => transact(store,accountId,jobId,scoped => {
    const job=scoped.companionJobs.get(jobId);
    return job?.account_id===accountId ? settleJobUsage(scoped,job,lease.lease_token,providerOutput?.usage) : null;
  });
  try {
    if (typeof generator !== 'function' || typeof moderator !== 'function') {
      failureCode = 'JOURNAL_PROVIDER_UNAVAILABLE';
      throw Object.assign(new Error(failureCode), { code: failureCode, status: 503 });
    }
    const input = await transact(store, accountId, jobId, async scoped => {
      const current=scoped.companionJobs.get(jobId);
      if(current?.state!=='RUNNING'||current.lease_token!==lease.lease_token||current.epoch!==lease.epoch)throw Object.assign(new Error('JOB_LEASE_LOST'),{code:'JOB_LEASE_LOST'});
      const input=await jobs.prepareJournalJob(lease, {
        generator: value => value,
        sourceResolver: journalSourceResolver(scoped, {
          accountId, characterId: lease.character_id, roomId: lease.room_id, domain: lease.domain
        })
      });
      reserveJobUsage(scoped,scoped.companionJobs.get(jobId),lease.lease_token,input,lease.lease_until);
      return input;
    });
    // Provider calls happen after the read transaction has committed.
    providerOutput = await generator(input);
    const paragraphs = Array.isArray(providerOutput) ? providerOutput : providerOutput?.paragraphs;
    if (await settle()) {
      failureCode='JOURNAL_USAGE_EXCEEDS_RESERVATION';
      throw Object.assign(new Error(failureCode),{code:failureCode});
    }
    failureCode = 'JOURNAL_GROUNDING_REJECTED';
    const evidence = new Map(input.sources.map(source => [`${source.source_type}:${source.source_id}`, source.text]));
    if (!Array.isArray(paragraphs) || paragraphs.some(paragraph => {
      if (paragraph.kind === 'FACT') {
        return typeof paragraph.text !== 'string' || !paragraph.text.trim()
          || !paragraph.source_keys?.some(key => evidence.get(key)?.includes(paragraph.text))
          || (lease.domain==='ROOM_REAL' && paragraph.source_keys.some(key=>input.sources.find(source=>`${source.source_type}:${source.source_id}`===key)?.actor!=='USER'));
      }
      // Generated reflections must be visibly labelled; user-authored text is never generated.
      return paragraph.kind !== 'REFLECTION' || typeof paragraph.text !== 'string'
        || !paragraph.text.startsWith('感受：');
    })) {
      throw Object.assign(new Error(failureCode), { code: failureCode, status: 422 });
    }
    failureCode = 'JOURNAL_GENERATION_FAILED';
    const review = await moderator({ paragraphs, sources: input.sources, domain: lease.domain }, { accountId, direction: 'OUTPUT' });
    if (review?.allowed !== true) {
      failureCode = 'JOURNAL_CONTENT_REJECTED';
      throw Object.assign(new Error(failureCode), { code: failureCode, status: 422 });
    }
    failureCode = 'JOURNAL_CONTEXT_CHANGED';
    return await transact(store, accountId, jobId, scoped => jobs.commitJournalJob(scoped, {
      ...token, paragraphs,
      sourceResolver: journalSourceResolver(scoped, {
        accountId, characterId: lease.character_id, roomId: lease.room_id, domain: lease.domain
      })
    }));
  } catch (error) {
    await settle();
    // Persist only fixed internal codes; provider messages may contain user text.
    try {
      await transact(store, accountId, jobId, scoped =>
        jobs.failJournalJob(scoped, { ...token, errorCode: failureCode }));
    } catch (failure) {
      if (failure.code !== 'JOB_LEASE_LOST') throw failure;
      await reconcileJournalJob({ store, accountId, jobId });
    }
    throw error;
  }
}

module.exports = { executeJournalJob, reconcileJournalJob };
