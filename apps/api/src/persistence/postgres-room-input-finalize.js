'use strict';
const {finishRoomInputModeration}=require('./postgres-room-input-moderation');
const {isDeepStrictEqual}=require('node:util');
const {stableHash}=require('../domain/request-body-hash');
const conflict=code=>Object.assign(new Error(code),{code,status:409});
const terminalAccessCodes=new Set(['AUTH_REQUIRED','ACCOUNT_NOT_OPEN','AGE_NOT_PASSED','USER_PAUSED','SAFETY_RESTRICTED','SERVICE_LIMITED','REQUIRED_NOTICE_PENDING']);

// Candidate only: caller supplies the existing room route as execute, including
// its authorization and HTTP idempotency handling. Never call a provider here.
async function finalizeRoomInput({store,accountId,roomId,requestKey,requestHash,clientActionId,result,execute,authorizeReplay}){
 if(typeof execute!=='function'||typeof authorizeReplay!=='function')throw conflict('ROOM_MODERATION_FINALIZE_INVALID');
 const staleMarker={error:null};
 const outcome=await store.withAccountTransaction(accountId,async scoped=>{
  const {rows}=await scoped.client.query('SELECT m.* FROM companion_room_input_moderation m JOIN companion_room_input_moderation_key_alias a ON (a.account_id,a.room_id,a.canonical_key)=(m.account_id,m.room_id,m.request_key) WHERE a.account_id=$1 AND a.room_id=$2 AND a.request_key=$3 FOR UPDATE OF m',[accountId,roomId,requestKey]);
  const record=rows[0],account=scoped.accounts.get(accountId),room=scoped.companionRooms.get(roomId);
  if(!record||record.request_hash!==requestHash||record.client_action_id!==clientActionId)throw conflict('ROOM_MODERATION_RESERVATION_STALE');
  const markStale=async error=>{
   if(!result||!['PASS','REVIEW','BLOCK'].includes(result.decision)||(result.providerRequestId!=null&&(typeof result.providerRequestId!=='string'||result.providerRequestId.length>256))||(result.policyVersion!=null&&(typeof result.policyVersion!=='string'||result.policyVersion.length>128)))throw conflict('ROOM_MODERATION_RESULT_INVALID');
   const changed=await scoped.client.query("UPDATE companion_room_input_moderation SET state='STALE',decision=$5,provider_request_id=$6,policy_version=$7,updated_at=now() WHERE account_id=$1 AND room_id=$2 AND request_key=$3 AND request_hash=$4 AND state='RESERVED' RETURNING request_key",[accountId,roomId,record.request_key,requestHash,result.decision,result.providerRequestId??null,result.policyVersion??null]);
   if(changed.rowCount!==1)throw conflict('ROOM_MODERATION_RESERVATION_STALE');
   staleMarker.error=error;return staleMarker;
  };
  try{require('../domain/authorize-action').authorizeAction(account,'SEND_MESSAGE',scoped);}catch(error){
   if(record.state==='RESERVED'&&result&&error.expose===true&&terminalAccessCodes.has(error.code))return markStale(error);
   throw error;
  }
  const key=scoped.idempotencyKey(accountId,'POST',`/api/v1/rooms/${roomId}/messages`,record.request_key);
  if(record.state==='APPROVED'){
   await authorizeReplay(scoped);
   const cached=scoped.idempotency.get(key);
   if(!cached||cached.bodyHash!==requestHash)throw conflict('ROOM_MODERATION_REPLAY_UNAVAILABLE');
   if(!account||!room||room.account_id!==accountId)throw conflict('ROOM_MODERATION_CONTEXT_CHANGED');
   if(require('../domain/safety-policy').responseForExistingSafetyMode(account.safety_mode))throw conflict('ROOM_MODERATION_CONTEXT_CHANGED');
   if(cached.result.status!==410){
    const action=scoped.companionRoomActions?.get(`${roomId}:${clientActionId}`);
    const message=action?.result?.message;
    const persisted=message&&scoped.companionRoomMessages?.get(message.message_id);
    const expired=require('../domain/interaction-retention').expired;
    const refs=persisted?.shared_dependencies;
    if(refs!=null){
     if(!Array.isArray(refs)||refs.length>100||refs.some(ref=>!ref||!['MESSAGE','RELATIONSHIP_ASSET','ROOM_MESSAGE'].includes(ref.source_type)||typeof ref.source_id!=='string'||!ref.source_id||!Number.isSafeInteger(ref.source_version)||ref.source_version<1))throw conflict('ROOM_MODERATION_REPLAY_UNAVAILABLE');
     if(refs.length){
      await require('./postgres-share-grants').loadShareGrants(scoped.client,scoped,accountId,{sourceRefs:refs.map(({source_type,source_id})=>({source_type,source_id}))});
      if(require('../domain/shared-history-projection').sharedHistoryProjection(scoped,accountId,persisted).source_invalidated)throw conflict('ROOM_MODERATION_REPLAY_UNAVAILABLE');
     }
    }
    if(!message||!persisted||action.retention_redacted_at||persisted.retention_redacted_at||persisted.state!=='COMMITTED'||expired(message,account)||expired(persisted,account)||!isDeepStrictEqual(cached.result.body?.message,message)||!isDeepStrictEqual(persisted,message))throw conflict('ROOM_MODERATION_REPLAY_UNAVAILABLE');
   }
   return structuredClone(cached.result);
  }
  if(record.state!=='RESERVED'||!result)throw conflict('ROOM_MODERATION_RESERVATION_STALE');
  if(!account||!room||room.account_id!==accountId||room.state!=='ACTIVE'||Number(room.epoch)!==Number(record.room_epoch)||Number(account.revocation_epoch)!==Number(record.revocation_epoch)){
   return markStale(conflict('ROOM_MODERATION_CONTEXT_CHANGED'));
  }
  await finishRoomInputModeration(scoped.client,{accountId,roomId,requestKey:record.request_key,requestHash,decision:result.decision,providerRequestId:result.providerRequestId??null,policyVersion:result.policyVersion??null});
  if(result.decision==='BLOCK')return {blocked:true};
  const response=await execute(scoped);
  const cached=scoped.idempotency.get(key);
  if(!cached||cached.bodyHash!==requestHash||!isDeepStrictEqual(cached.result,response))throw conflict('ROOM_MODERATION_RESPONSE_NOT_STORED');
  return response;
 },{lockMemory:true,roomScope:{roomId,clientActionId}});
 if(outcome===staleMarker)throw staleMarker.error;
 return outcome;
}
// Bind the candidate to the same parsed request body hashed by HTTP idempotency.
// A caller cannot substitute a precomputed hash for a different body.
async function finalizeRoomInputRequest({body,...args}){
 if(!body||typeof body!=='object'||Array.isArray(body))throw conflict('ROOM_MODERATION_REQUEST_INVALID');
 const requestHash=stableHash(body);
 if(args.requestHash!==undefined&&args.requestHash!==requestHash)throw conflict('IDEMPOTENCY_CONFLICT');
 if(typeof body.client_message_id!=='string'||body.client_message_id!==args.clientActionId)throw conflict('ROOM_MODERATION_REQUEST_INVALID');
 return finalizeRoomInput({...args,requestHash});
}
module.exports={finalizeRoomInput,finalizeRoomInputRequest};
