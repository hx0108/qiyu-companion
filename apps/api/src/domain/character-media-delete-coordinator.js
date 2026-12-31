'use strict';

// The repository owns durable compare-and-set transitions. DISPATCHED must
// never be claimed twice, including after a process dies during the call.
async function dispatchCharacterMediaDelete({repository, provider, attemptId}) {
  const attempt = await repository.claimPending(attemptId);
  if (!attempt) return { status: 'NOT_CLAIMED' };
  if (attempt.state !== 'DISPATCHED' || attempt.attempt_id !== attemptId || !attempt.object_identity || !attempt.object_version) {
    throw new Error('CHARACTER_MEDIA_CLAIM_INVALID');
  }
  let receipt;
  try {
    receipt = await provider.deleteVersion(attempt.object_identity, attempt.object_version);
    if (typeof receipt !== 'string' || !receipt.trim()) throw new Error('CHARACTER_MEDIA_RECEIPT_MISSING');
  } catch (error) {
    await repository.markUnknown(attemptId);
    return { status: 'NEEDS_RECONCILIATION' };
  }
  // If the database write fails, DISPATCHED remains durable and must be
  // reconciled; callers must never automatically repeat the provider call.
  const settled = await repository.markCompleted(attemptId, receipt);
  if (!settled) throw new Error('CHARACTER_MEDIA_SETTLEMENT_CONFLICT');
  return { status: 'COMPLETED' };
}
module.exports = { dispatchCharacterMediaDelete };
