'use strict';
// Maxima are whole fen and must be verified conservative per-request ceilings.
function createRoomVoiceBudget(env) {
 if (env.NODE_ENV === 'production') {
  return {
   async reserve(store, {requestId, kind}) {
    await store.client.query('SELECT app.reserve_room_voice_cost($1,$2)', [requestId, kind]);
   },
   async settle(store, {requestId}) {
    await store.client.query('SELECT app.settle_room_voice_cost($1)', [requestId]);
   }
  };
 }
 const maxima = Object.fromEntries(['ASR','LLM','TTS','REVIEW'].map(k => [k, Number(env[`QIYU_ROOM_VOICE_MAX_${k}_FEN`])]));
 async function reserve(store, {accountId, requestId, kind}) {
  if (!store.client || !Object.values(maxima).every(n => Number.isSafeInteger(n) && n > 0)) throw Error('ROOM_VOICE_BUDGET_CONFIGURATION_REQUIRED');
  const client=store.client;
  // One global lock covers all accounts and both calendar windows.
  await client.query("SELECT pg_advisory_xact_lock(hashtext('qiyu_room_voice_budget'))");
  const result=await client.query(`SELECT COALESCE(sum(CASE WHEN state='CONFIRMED' THEN actual_fen ELSE reserved_fen END) FILTER (WHERE state IN ('RESERVED','UNVERIFIED') OR created_at >= date_trunc('day', now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai'),0)::bigint AS day_total, COALESCE(sum(CASE WHEN state='CONFIRMED' THEN actual_fen ELSE reserved_fen END) FILTER (WHERE state IN ('RESERVED','UNVERIFIED') OR created_at >= date_trunc('month', now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai'),0)::bigint AS month_total FROM room_voice_cost_reservations WHERE state <> 'RELEASED'`);
  const amount=maxima[kind];
  if (!amount || Number(result.rows[0].day_total)+amount>1000 || Number(result.rows[0].month_total)+amount>10000) throw Error('ROOM_VOICE_BUDGET_EXCEEDED');
  await client.query('INSERT INTO room_voice_cost_reservations(request_id,account_id,kind,reserved_fen,state) VALUES ($1,$2,$3,$4,\'RESERVED\')',[requestId,accountId,kind,amount]);
 }
 async function settle(store,{accountId,requestId,notStarted}) {
  if (!store.client) throw Error('ROOM_VOICE_BUDGET_STORE_REQUIRED');
  const result=await store.client.query("UPDATE room_voice_cost_reservations SET state=$3 WHERE request_id=$1 AND account_id=$2 AND state='RESERVED'",[requestId,accountId,notStarted?'RELEASED':'UNVERIFIED']);
  if(result.rowCount!==1)throw Error('ROOM_VOICE_BUDGET_SETTLEMENT_CONFLICT');
 }
 return {reserve,settle};
}
module.exports={createRoomVoiceBudget};
