'use strict';
const { PostgresRepository } = require('./postgres-repository');
const { stableHash } = require('../domain/request-body-hash');

function stopped(code = 'MEMORY_CONTEXT_CHANGED') {
  return Object.assign(new Error('本轮状态已变化，请刷新对话'), {code,status:409});
}

// The account is locked on admission and finalization only. A hashed marker
// protects the period between those transactions, including process loss.
async function reserve(client, store, input) {
  const {conversationId, reservation, sourceId} = input;
  const id = store.accountId;
  const operationHash = sourceId ? stableHash(['stream',id,sourceId]) : store.turnIdentity?.key;
  const requestHash = sourceId ? stableHash([conversationId,sourceId]) : store.turnIdentity?.hash;
  if (!operationHash || !requestHash || reservation.account_id !== id) throw stopped();
  const values = [id,operationHash,requestHash,reservation.usage_date,reservation.reservation_tokens];
  const saved = await client.query(`INSERT INTO memory_turn_dispatches
    (account_id,operation_hash,request_hash,usage_date,reserved_tokens)
    VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,values);
  if (!saved.rowCount) {
    const {rows:[old]} = await client.query('SELECT request_hash,state FROM memory_turn_dispatches WHERE account_id=$1 AND operation_hash=$2',values.slice(0,2));
    if (old?.request_hash !== requestHash) throw stopped('IDEMPOTENCY_CONFLICT');
    throw stopped(old.state === 'DISPATCHED' ? 'MEMORY_TURN_IN_PROGRESS' : 'MEMORY_TURN_RECONCILIATION_REQUIRED');
  }
  const conversation = store.conversations.get(conversationId);
  const character = store.characters.get(conversation?.character_id);
  const current = store.account(id);
  const voice = {};
  if (input.callTurnId) {
    const turn = store.callTurns.get(input.callTurnId);
    const call = store.callSessions.get(turn?.call_id);
    if (turn?.account_id !== id || turn.state !== 'THINKING' || !sourceId || turn.user_message_id !== sourceId ||
        call?.account_id !== id || call.conversation_id !== conversationId || call.state !== 'ACTIVE') throw stopped();
    Object.assign(voice,{callTurnId:turn.turn_id,callId:call.call_id,sourceId});
  }
  return {id,operationHash,conversationId,characterId:character.character_id,characterVersion:String(character.version),
    revision:String(current.realtime_context_version),epoch:String(current.revocation_epoch), expiresAt:input.expiresAt,...voice};
}

async function verify(client, ticket) {
  const {id,conversationId,characterId,characterVersion,revision,epoch,expiresAt} = ticket;
  const result = await client.query(`SELECT 1 FROM accounts a
    JOIN account_interaction_controls ctl USING(account_id)
    JOIN conversations c USING(account_id)
    JOIN characters ch ON ch.account_id=a.account_id AND c.character_id=ch.character_id
    LEFT JOIN memory_context_versions v ON v.account_id=a.account_id
    WHERE a.account_id=$1 AND c.conversation_id=$2 AND ch.character_id=$3
      AND ch.version=$4 AND ch.status='ACTIVE' AND ch.deleted_at IS NULL
      AND a.account_status='OPEN' AND a.deleted_at IS NULL AND a.age_status='AGE_PASS'
      AND ctl.deleted_at IS NULL AND ctl.user_pause_state='ACTIVE' AND ctl.safety_mode='R0_NORMAL' AND ctl.service_mode='FULL'
      AND (SELECT displayed_at FROM required_notices n WHERE n.account_id=a.account_id AND n.deleted_at IS NULL ORDER BY n.due_at LIMIT 1) IS NOT NULL
      AND c.status='ACTIVE' AND c.deleted_at IS NULL AND c.retention_expires_at>clock_timestamp()
      AND COALESCE(v.revision,0)=$5 AND a.revocation_epoch=$6`,
    [id,conversationId,characterId,characterVersion,revision,epoch]);
  if (result.rowCount !== 1 || (expiresAt != null && !(expiresAt > Date.now()))) throw stopped();
  if (ticket.callTurnId) {
    const live = await client.query(`SELECT 1 FROM call_sessions s
      JOIN call_turns t ON t.account_id=s.account_id AND t.call_session_id=s.call_id
      JOIN messages m ON m.call_session_id=s.call_id AND m.message_id=t.user_message_id
      WHERE s.account_id=$1 AND s.call_id=$2 AND s.conversation_id=$3 AND s.character_id=$4 AND s.state='ACTIVE'
        AND t.turn_id=$5 AND t.state='THINKING' AND t.user_message_id=$6
        AND m.conversation_id=s.conversation_id AND m.actor='USER' AND m.deleted_at IS NULL AND m.memory_revoked_at IS NULL
        AND m.retention_expires_at>clock_timestamp()`,
      [id,ticket.callId,conversationId,characterId,ticket.callTurnId,ticket.sourceId]);
    if (live.rowCount !== 1) throw stopped();
  }
}

async function scoped(pool, id, run, {batchRole = false} = {}) {
  const client = await pool.connect();
  const repo = new PostgresRepository(client);
  try {
    await repo.beginAccountScope(id,'off',{batchRole});
    await run(client);
    await repo.commit();
  } catch (err) {
    await repo.rollback().catch(() => {});
    throw err;
  } finally { client.release(); }
}

async function settle(client, ticket, state) {
  const result = await client.query(`UPDATE memory_turn_dispatches SET state=$3,finished_at=clock_timestamp()
    WHERE account_id=$1 AND operation_hash=$2 AND state='DISPATCHED'
    RETURNING usage_date::text,reserved_tokens`,[ticket.id,ticket.operationHash,state]);
  if (!result.rowCount) throw stopped('MEMORY_TURN_RECONCILIATION_REQUIRED');
  return result.rows[0];
}

// On rejection the chat is not billable to the user. Provider cost remains
// explicitly unknown. Never resend the call to discover its outcome.
async function abandon(pool, ticket) {
  return scoped(pool,ticket.id,async client => {
    await client.query('SELECT account_id FROM accounts WHERE account_id=$1 FOR UPDATE',[ticket.id]);
    const usage = await settle(client,ticket,'UNKNOWN');
    const reverted = await client.query(`UPDATE daily_chat_usage SET reserved_input_tokens=reserved_input_tokens-$3,
      chat_rounds=chat_rounds-1,updated_at=clock_timestamp() WHERE account_id=$1 AND usage_date=$2
      AND reserved_input_tokens >= $3 AND chat_rounds>0`,[ticket.id,usage.usage_date,usage.reserved_tokens]);
    if (reverted.rowCount !== 1) throw stopped('MEMORY_TURN_RECONCILIATION_REQUIRED');
    // A concurrent hang-up may have terminalized this turn already.
    if (ticket.callTurnId) await client.query(`UPDATE call_turns SET state='FAILED',
      failure_code='MEMORY_CONTEXT_CHANGED',ended_at=clock_timestamp()
      WHERE account_id=$1 AND call_session_id=$2 AND turn_id=$3 AND user_message_id=$4 AND state='THINKING'`,
      [ticket.id,ticket.callId,ticket.callTurnId,ticket.sourceId]);
  });
}

module.exports = {reserve,verify,settle,abandon,scoped,stopped};
