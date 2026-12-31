'use strict';

// Administrative import boundary for a reviewed provider statement. The caller
// supplies a separately authorised pool. No API or worker role can set amounts.
// Amounts are cumulative CNY millionths, never token-price estimates or deltas.
async function reconcileSummaryCharge({pool,callId,provider,providerRequestId,chargedMicros,refundedMicros=0}) {
  if (typeof provider !== 'string' || !/^[\w.-]{1,80}$/.test(provider) ||
      typeof providerRequestId !== 'string' || !/^[\w.:/-]{1,200}$/.test(providerRequestId) ||
      !Number.isSafeInteger(chargedMicros) || !Number.isSafeInteger(refundedMicros) ||
      refundedMicros < 0 || chargedMicros < refundedMicros)
    throw new TypeError('SUMMARY_INVALID_STATEMENT');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,139))',[provider+':'+providerRequestId]);
    const {rows:[row]} = await client.query(`SELECT provider,provider_request_id,charged_micros,refunded_micros
      FROM conversation_summary_dispatches WHERE call_id=$1 FOR UPDATE`,[callId]);
    if (!row || row.provider !== provider || (row.provider_request_id && row.provider_request_id !== providerRequestId) ||
        (row.charged_micros != null && Number(row.charged_micros) !== chargedMicros) || Number(row.refunded_micros) > refundedMicros)
      throw new Error('SUMMARY_STATEMENT_CONFLICT');
    const duplicate = await client.query(`SELECT 1 FROM conversation_summary_dispatches
      WHERE provider=$1 AND provider_request_id=$2 AND charged_micros IS NOT NULL AND call_id <> $3 LIMIT 1`,
    [provider,providerRequestId,callId]);
    if (duplicate.rows.length) throw new Error('SUMMARY_RECEIPT_REUSED');
    const updated = await client.query(`UPDATE conversation_summary_dispatches
      SET provider_request_id=$2,charged_micros=$3,refunded_micros=$4
      WHERE call_id=$1 AND (charged_micros IS NULL OR refunded_micros IS DISTINCT FROM $4)`,
    [callId,providerRequestId,chargedMicros,refundedMicros]);
    await client.query('COMMIT');
    return {state:updated.rowCount ? 'RECONCILED' : 'UNCHANGED',netMicros:chargedMicros-refundedMicros};
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}
module.exports = {reconcileSummaryCharge};
