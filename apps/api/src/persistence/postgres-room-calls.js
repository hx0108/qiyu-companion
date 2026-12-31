'use strict';

// Caller opens the RLS account transaction and holds accounts FOR UPDATE before
// reading either SINGLE or ROOM sessions. No provider work occurs in that transaction.
async function persistRoomCall(client, call, previous = null) {
  if (call.kind !== 'ROOM') throw new TypeError('persistRoomCall requires ROOM');
  const version = (previous?.room_version ?? 0) + 1;
  const payload = { ...call, room_version: version };
  let result;
  try {
    if (!previous) {
      result = await client.query(`INSERT INTO call_sessions
        (call_id,account_id,kind,room_id,room_payload_json,room_version,state,end_reason,started_at,ended_at,last_activity_at,
         turn_count,interrupted_turn_count,asr_seconds_used,tts_seconds_used)
        VALUES($1,$2,'ROOM',$3,$4::jsonb,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [call.call_id,call.account_id,call.room_id,JSON.stringify(payload),version,call.state,call.end_reason,call.started_at,
        call.ended_at,call.last_activity_at,call.turn_count,call.interrupted_turn_count,call.asr_seconds_used,call.tts_seconds_used]);
    } else {
      result = await client.query(`UPDATE call_sessions SET room_payload_json=$3::jsonb,room_version=$4,state=$5,end_reason=$6,
        ended_at=$7,last_activity_at=$8,turn_count=$9,interrupted_turn_count=$10,asr_seconds_used=$11,tts_seconds_used=$12
        WHERE call_id=$1 AND account_id=$2 AND kind='ROOM' AND room_version=$13 RETURNING call_id`,
      [call.call_id,call.account_id,JSON.stringify(payload),version,call.state,call.end_reason,call.ended_at,call.last_activity_at,
        call.turn_count,call.interrupted_turn_count,call.asr_seconds_used,call.tts_seconds_used,previous.room_version ?? 1]);
      if (result.rowCount !== 1) throw Object.assign(new Error('VERSION_CONFLICT'), { code:'VERSION_CONFLICT',status:409 });
    }
  } catch (error) {
    if (error.code === '23505' && error.constraint === 'call_sessions_one_active_per_account_idx') {
      throw Object.assign(new Error('CALL_ALREADY_ACTIVE'), { code:'CALL_ALREADY_ACTIVE',status:409 });
    }
    throw error;
  }
  call.room_version = version;
  return result;
}
function decodeRoomCall(row) {
  if (row.kind !== 'ROOM' || !row.room_payload_json) throw new TypeError('ROOM payload missing');
  return { ...row.room_payload_json, call_id:row.call_id,account_id:row.account_id,room_id:row.room_id,kind:'ROOM',
    state:row.state,end_reason:row.end_reason,ended_at:row.ended_at?new Date(row.ended_at).toISOString():null,
    room_version:Number(row.room_version) };
}
module.exports = { persistRoomCall, decodeRoomCall };
