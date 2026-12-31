'use strict';
const {stableHash}=require('../domain/request-body-hash');
const {authorizeAction}=require('../domain/authorize-action');
const {applyRoomSafety}=require('../domain/room-safety');
const {reserveRoomInputModeration}=require('./postgres-room-input-moderation');

// Candidate: caller must preserve the public route and keep the feature closed
// until retention, full HTTP, and PostgreSQL failure-path validation complete.
async function reserveRoomInputRequest({store,accountId,roomId,requestKey,body,authorizeReservation}){
 if(!body||typeof body!=='object'||Array.isArray(body)||typeof body.client_message_id!=='string'||!body.client_message_id)throw Object.assign(Error('ROOM_MODERATION_REQUEST_INVALID'),{status:400});
 const requestHash=stableHash(body),clientActionId=body.client_message_id;
 return store.withAccountTransaction(accountId,async scoped=>{
  const account=scoped.accounts.get(accountId);
  authorizeAction(account,'DATA_RIGHTS',scoped);
  const safety=applyRoomSafety({store:scoped,accountId,roomId},{text:body.text});
  if(safety)return {safety,room:structuredClone(scoped.companionRooms.get(roomId))};
  authorizeAction(account,'SEND_MESSAGE',scoped);
  const room=scoped.companionRooms.get(roomId);
  if(!room||room.account_id!==accountId||room.state!=='ACTIVE')throw Object.assign(Error('ROOM_MODERATION_CONTEXT_CHANGED'),{status:409});
  if (authorizeReservation) await authorizeReservation(scoped);
  const reservation=await reserveRoomInputModeration(scoped.client,{accountId,roomId,requestKey,requestHash,clientActionId,roomEpoch:room.epoch,revocationEpoch:account.revocation_epoch});
  return {reservation,requestHash,clientActionId};
 },{lockMemory:true,roomScope:{roomId,clientActionId}});
}
module.exports={reserveRoomInputRequest};
