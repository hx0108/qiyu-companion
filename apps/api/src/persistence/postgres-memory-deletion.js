'use strict';

const { completeDeletionTarget, failDeletionTarget } = require('../domain/deletion-orchestration');
const { refreshProgress, RECEIPT, VECTOR } = require('../domain/memory-deletion');

// Only the embedding worker role can mutate index rows (migration 043).
// Recheck revocation under that role; a missing or active asset is not
// evidence that a revoked index has been cleaned.
async function cleanVector(embeddingRepository, accountId, assetId) {
  return embeddingRepository.transaction(async client => {
    const asset = await client.query(`SELECT 1 FROM relationship_assets
      WHERE account_id = $1 AND asset_id = $2 AND state = 'DELETED' AND deleted_at IS NOT NULL FOR SHARE`,
    [accountId, assetId]);
    if (asset.rowCount !== 1) throw new Error('ASSET_REVOCATION_NOT_VERIFIED');
    const cancelled = await client.query(`UPDATE asset_embedding_jobs SET state = 'CANCELLED',
        completed_at = CURRENT_TIMESTAMP, lease_expires_at = NULL, last_error = 'memory revoked'
      WHERE account_id = $1 AND asset_id = $2 AND state IN ('PENDING','PROCESSING')`, [accountId, assetId]);
    const removed = await client.query('DELETE FROM relationship_asset_embeddings WHERE account_id = $1 AND asset_id = $2', [accountId, assetId]);
    const remains = await client.query(`SELECT 1 FROM relationship_asset_embeddings WHERE account_id = $1 AND asset_id = $2
      UNION ALL SELECT 1 FROM asset_embedding_jobs WHERE account_id = $1 AND asset_id = $2 AND state IN ('PENDING','PROCESSING')`,
    [accountId, assetId]);
    if (remains.rowCount !== 0) throw new Error('INDEX_CLEANUP_NOT_VERIFIED');
    return { vector_state: removed.rowCount ? 'REMOVED' : 'VERIFIED_ABSENT',
      checked: 'POSTGRES_EMBEDDINGS_AND_JOBS', cancelled_jobs: cancelled.rowCount };
  });
}

// The account lock is held until the receipt commits. On interruption the
// transaction rolls back; the next attempt verifies absence again, including
// after a successful independent embedding transaction.
async function runMemoryDeletionCleanup({ store, discoverAccounts, embeddingRepository, now = new Date() }) {
  const accounts = await discoverAccounts(`
    SELECT t.account_id FROM deletion_targets t JOIN deletion_jobs d USING (account_id, deletion_job_id)
    WHERE d.scope IN ('RELATIONSHIP_ASSET','LIFE_EVENT','CONVERSATION') AND d.receipt_version = $1
      AND d.online_disabled_at IS NOT NULL AND d.state IN ('IN_PROGRESS','ONLINE_DISABLED','FAILED')
      AND t.target_type = 'RELATIONSHIP_ASSET_EMBEDDINGS' AND t.deleted_at IS NULL AND d.deleted_at IS NULL
      AND (t.state = 'PENDING' OR (t.state = 'FAILED' AND t.attempts < 5 AND t.updated_at <= CURRENT_TIMESTAMP - INTERVAL '1 minute'))
    GROUP BY t.account_id ORDER BY min(t.updated_at) LIMIT 20`, [RECEIPT]);
  let worked = 0;
  for (const accountId of accounts) {
    worked += await store.withAccountTransaction(accountId, async scoped => {
      let count = 0;
      for (const target of scoped.deletionTargets.values()) {
        const job = scoped.deletionJobs.get(target.deletion_job_id);
        if (target.account_id !== accountId || target.target_type !== VECTOR || job?.account_id !== accountId ||
          !job.online_disabled_at || job.receipt_version !== RECEIPT || !['IN_PROGRESS','ONLINE_DISABLED','FAILED'].includes(job.state) ||
          !['RELATIONSHIP_ASSET','LIFE_EVENT','CONVERSATION'].includes(job.scope)) continue;
        if (target.state !== 'PENDING' && !(target.state === 'FAILED' && target.attempts < 5 &&
            Date.parse(target.updated_at) <= now.getTime() - 60000)) continue;
        const timestamp = now.toISOString();
        try {
          const proof = await cleanVector(embeddingRepository, accountId, target.target_ref);
          completeDeletionTarget(scoped, job, VECTOR, target.target_ref, { ...proof, completed_at: timestamp }, timestamp);
        } catch {
          // Never include connection errors or provider contents in user receipts.
          failDeletionTarget(scoped, job, VECTOR, target.target_ref, 'INDEX_CLEANUP_NOT_VERIFIED', timestamp);
        }
        refreshProgress(scoped, job);
        if (++count === 10) break;
      }
      return count;
    }, { lockMemory: true });
  }
  return worked;
}

module.exports = { runMemoryDeletionCleanup };
