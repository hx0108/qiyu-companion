'use strict';
const fault=code=>Object.assign(Error(code),{code,status:409});
// Caller owns a short account-scoped transaction. No input text is persisted.
async function reserveRoomInputModeration(client,{accountId,roomId,requestKey,requestHash,roomEpoch,revocationEpoch,clientActionId}){
 if(typeof clientActionId!=='string'||!clientActionId||clientActionId.length>128)throw fault('ROOM_MODERATION_ACTION_INVALID');
 const inserted=await client.query(`INSERT INTO companion_room_input_moderation(account_id,room_id,request_key,request_hash,room_epoch,revocation_epoch,client_action_id,state)
 VALUES($1,$2,$3,$4,$5,$6,$7,'RESERVED') ON CONFLICT DO NOTHING RETURNING *`,[accountId,roomId,requestKey,requestHash,roomEpoch,revocationEpoch,clientActionId]);
 if(inserted.rowCount===1){await bindAlias(client,{accountId,roomId,requestKey,canonicalKey:requestKey});return {created:true,record:inserted.rows[0]};}
 const rows=(await client.query('SELECT * FROM companion_room_input_moderation WHERE account_id=$1 AND room_id=$2 AND (request_key=$3 OR client_action_id=$4) FOR UPDATE',[accountId,roomId,requestKey,clientActionId])).rows;
 if(!rows.length)throw fault('ROOM_MODERATION_RESERVATION_UNAVAILABLE');
 if(rows.length!==1)throw fault('IDEMPOTENCY_CONFLICT');
 const previous=rows[0];
 if(previous.request_hash!==requestHash||previous.client_action_id!==clientActionId)throw fault('IDEMPOTENCY_CONFLICT');
 await bindAlias(client,{accountId,roomId,requestKey,canonicalKey:previous.request_key});
 return {created:false,record:previous};
}
async function bindAlias(client,{accountId,roomId,requestKey,canonicalKey}){
 await client.query('INSERT INTO companion_room_input_moderation_key_alias(account_id,room_id,request_key,canonical_key) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',[accountId,roomId,requestKey,canonicalKey]);
 const rows=(await client.query('SELECT canonical_key FROM companion_room_input_moderation_key_alias WHERE account_id=$1 AND room_id=$2 AND request_key=$3',[accountId,roomId,requestKey])).rows;
 if(rows.length!==1||rows[0].canonical_key!==canonicalKey)throw fault('IDEMPOTENCY_CONFLICT');
}
async function finishRoomInputModeration(client,{accountId,roomId,requestKey,requestHash,decision,providerRequestId=null,policyVersion=null}){
 if(!['PASS','REVIEW','BLOCK'].includes(decision))throw fault('ROOM_MODERATION_RESULT_INVALID');
 if((providerRequestId!==null&&(typeof providerRequestId!=='string'||providerRequestId.length>256))||(policyVersion!==null&&(typeof policyVersion!=='string'||policyVersion.length>128)))throw fault('ROOM_MODERATION_RESULT_INVALID');
 const state=decision==='BLOCK'?'REJECTED':'APPROVED';
 const result=await client.query(`UPDATE companion_room_input_moderation SET state=$5,decision=$6,provider_request_id=$7,policy_version=$8,updated_at=now()
 WHERE account_id=$1 AND room_id=$2 AND request_key=$3 AND request_hash=$4 AND state='RESERVED' RETURNING *`,[accountId,roomId,requestKey,requestHash,state,decision,providerRequestId,policyVersion]);
 if(result.rowCount!==1)throw fault('ROOM_MODERATION_RESERVATION_STALE');return result.rows[0];
}
async function markRoomInputModerationUnknown(client,{accountId,roomId,requestKey,requestHash}){
 const result=await client.query("UPDATE companion_room_input_moderation SET state='UNKNOWN',updated_at=now() WHERE account_id=$1 AND room_id=$2 AND request_key=$3 AND request_hash=$4 AND state='RESERVED' RETURNING *",[accountId,roomId,requestKey,requestHash]);
 if(result.rowCount!==1)throw fault('ROOM_MODERATION_RESERVATION_STALE');return result.rows[0];
}
// Explicitly invoked inside an account-scoped transaction. Expiry never
// authorizes a provider retry: a late provider result must lose its CAS.
async function expireRoomInputReservations(client,{accountId,cutoff,limit}){
 if(!(cutoff instanceof Date)||!Number.isFinite(cutoff.getTime())||cutoff.getTime()>=Date.now()||!Number.isInteger(limit)||limit<1||limit>100)throw fault('ROOM_MODERATION_RECOVERY_INVALID');
 const result=await client.query(`WITH expired AS (
 SELECT account_id,room_id,request_key FROM companion_room_input_moderation
 WHERE account_id=$1 AND state='RESERVED' AND updated_at < $2 AND updated_at < now()
 ORDER BY updated_at,room_id,request_key LIMIT $3 FOR UPDATE SKIP LOCKED)
 UPDATE companion_room_input_moderation m SET state='UNKNOWN',updated_at=now()
 FROM expired e WHERE (m.account_id,m.room_id,m.request_key)=(e.account_id,e.room_id,e.request_key)
 AND m.state='RESERVED' RETURNING m.room_id,m.request_key`,[accountId,cutoff,limit]);
 return result.rows;
}
module.exports={reserveRoomInputModeration,finishRoomInputModeration,markRoomInputModerationUnknown,expireRoomInputReservations};
