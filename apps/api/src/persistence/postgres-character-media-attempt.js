'use strict';

// Separate restricted worker identity; no privileges are granted here.
function createCharacterMediaAttemptRepository(pool, accountId) {
  if (!accountId) throw new Error('ACCOUNT_REQUIRED');
  async function update(id, from, to, receipt = null) {
    const result = await pool.query(
      `UPDATE character_media_delete_attempt SET state=$3, receipt=$4, updated_at=now()
       WHERE attempt_id=$1 AND state=$2 AND account_id=$5 RETURNING attempt_id, object_identity, object_version, state`,
      [id, from, to, receipt, accountId],
    );
    return result.rows[0] || null;
  }
  return {
    async findVersion(objectIdentity, objectVersion) {
      const result = await pool.query(
        `SELECT attempt_id, object_identity, object_version, state
         FROM character_media_delete_attempt
         WHERE account_id=$1 AND object_identity=$2 AND object_version=$3`,
        [accountId, objectIdentity, objectVersion],
      );
      return result.rows[0] || null;
    },
    async createPending({ attemptId, objectIdentity, objectVersion }) {
      if (![attemptId, objectIdentity, objectVersion].every(value => typeof value === 'string' && value.trim())) throw new Error('MEDIA_ATTEMPT_IDENTITY_REQUIRED');
      const result = await pool.query(
        `INSERT INTO character_media_delete_attempt (attempt_id, account_id, object_identity, object_version, state)
         VALUES ($1, $2, $3, $4, 'PENDING') ON CONFLICT (account_id, object_identity, object_version) DO NOTHING
         RETURNING attempt_id, object_identity, object_version, state`,
        [attemptId, accountId, objectIdentity, objectVersion],
      );
      return result.rows[0] || null;
    },
    claimPending: id => update(id, 'PENDING', 'DISPATCHED'),
    markUnknown: id => update(id, 'DISPATCHED', 'NEEDS_RECONCILIATION'),
    markCompleted: (id, receipt) => update(id, 'DISPATCHED', 'COMPLETED', receipt),
  };
}
module.exports = { createCharacterMediaAttemptRepository };
