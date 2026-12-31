'use strict';
const {reserveRoomInputRequest}=require('./postgres-room-input-reserve');
const {markRoomInputModerationUnknown}=require('./postgres-room-input-moderation');
const {finalizeRoomInputRequest}=require('./postgres-room-input-finalize');
const {moderateRoomInput}=require('../domain/room-input-moderation-orchestrator');

// Internal candidate only. No HTTP route calls this until governance and PG
// validation are complete. Provider invocation happens outside transactions.
async function processRoomInputRequest({store,accountId,roomId,requestKey,body,moderate,execute,authorizeReplay,authorizeReservation}){
 if(typeof moderate!=='function'||typeof execute!=='function'||typeof authorizeReplay!=='function')throw Object.assign(Error('ROOM_MODERATION_SERVICE_INVALID'),{status:400});
 const initial=await reserveRoomInputRequest({store,accountId,roomId,requestKey,body,authorizeReservation});
 if(initial.safety)return {safety:initial.safety,room:initial.room};
 const {reservation,requestHash,clientActionId}=initial;
 return moderateRoomInput({
  reserve:async()=>reservation,
  moderate:()=>moderate({accountId,roomId,text:body.text}),
  markUnknown:()=>store.withAccountTransaction(accountId,scoped=>markRoomInputModerationUnknown(scoped.client,{accountId,roomId,requestKey:reservation.record.request_key,requestHash}),{lockMemory:true,roomScope:{roomId,clientActionId}}),
  finalize:({result})=>finalizeRoomInputRequest({store,accountId,roomId,requestKey,body,clientActionId,requestHash,result,execute,authorizeReplay})
 });
}
module.exports={processRoomInputRequest};
