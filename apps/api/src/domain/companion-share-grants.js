'use strict';
const {randomUUID}=require('node:crypto');
const {journalSourceResolver}=require('./interaction-journal-sources');
const {stopRoom}=require('./room-service');
const {interruptRoomCall}=require('./room-call');
const fault=(code,status=409)=>Object.assign(Error(code),{code,status});

// Explicit references only. Grant records never contain source text; every use
// resolves the original evidence again under the owner account and version.
function resolveShareSource(store,accountId,sourceType,sourceId){
 let characterId,roomId,domain;
 if(sourceType==='MESSAGE'){
  const message=store.messages.get(sourceId),conversation=message&&store.conversations.get(message.conversation_id);
  if(!conversation||conversation.account_id!==accountId)return null;
  characterId=conversation.character_id;domain='PRIVATE_REAL';
 }else if(sourceType==='RELATIONSHIP_ASSET'){
  const asset=store.assets.get(sourceId);if(!asset||asset.account_id!==accountId)return null;
  characterId=asset.character_id;domain='PRIVATE_REAL';
 }else if(sourceType==='ROOM_MESSAGE'){
  const message=store.companionRoomMessages.get(sourceId);if(!message||message.account_id!==accountId||message.actor!=='USER')return null;
  roomId=message.room_id;domain='ROOM_REAL';
 }else return null;
 const source=journalSourceResolver(store,{accountId,characterId,roomId,domain})(sourceType,sourceId);
 return source?{...source,source_type:sourceType,source_id:sourceId,origin_character_id:characterId??null,origin_room_id:roomId??null}:null;
}
function target(store,accountId,{targetCharacterId,targetRoomId}){
 if(Boolean(targetCharacterId)===Boolean(targetRoomId))throw fault('SHARE_TARGET_REQUIRED',400);
 const owner=targetRoomId?store.companionRooms.get(targetRoomId):store.characters.get(targetCharacterId);
 if(!owner||owner.account_id!==accountId)throw fault('RESOURCE_NOT_FOUND',404);
 if(owner.deleted_at||(targetRoomId?owner.state!=='ACTIVE':owner.status!=='ACTIVE'))throw fault('SHARE_TARGET_UNAVAILABLE');
 return {target_character_id:targetCharacterId??null,target_room_id:targetRoomId??null};
}
function createShareGrant(store,{accountId,sourceType,sourceId,expectedSourceVersion,targetCharacterId,targetRoomId,now=new Date()}){
 const account=store.accounts.get(accountId);if(!account||account.account_status!=='OPEN')throw fault('ACCOUNT_UNAVAILABLE');
 const recipient=target(store,accountId,{targetCharacterId,targetRoomId}),source=resolveShareSource(store,accountId,sourceType,sourceId);
 if(!source)throw fault('SHARE_SOURCE_UNAVAILABLE');
 if(!Number.isInteger(expectedSourceVersion)||expectedSourceVersion!==source.version)throw fault('SOURCE_VERSION_CONFLICT');
 if(source.origin_character_id===targetCharacterId||source.origin_room_id===targetRoomId)throw fault('SHARE_ALREADY_IN_SCOPE',400);
 const grants=store.companionShareGrants??=new Map();
 const active=[...grants.values()].find(g=>g.account_id===accountId&&g.state==='ACTIVE'&&g.source_type===sourceType&&g.source_id===sourceId&&g.source_version===source.version&&g.revocation_epoch===account.revocation_epoch&&g.target_character_id===recipient.target_character_id&&g.target_room_id===recipient.target_room_id);
 if(active)return structuredClone(active);
 const grant={grant_id:randomUUID(),account_id:accountId,domain:'SHARED_REAL',source_type:sourceType,source_id:sourceId,source_version:source.version,origin_character_id:source.origin_character_id,origin_room_id:source.origin_room_id,...recipient,revocation_epoch:account.revocation_epoch,state:'ACTIVE',version:1,granted_at:now.toISOString(),revoked_at:null};
 grants.set(grant.grant_id,grant);return structuredClone(grant);
}
function revokeShareGrant(store,{accountId,grantId,expectedVersion,now=new Date()}){
 const grant=store.companionShareGrants?.get(grantId);if(!grant||grant.account_id!==accountId)throw fault('RESOURCE_NOT_FOUND',404);
 if(grant.version!==expectedVersion)throw fault('VERSION_CONFLICT');
 if(grant.state==='REVOKED')return structuredClone(grant);
 grant.state='REVOKED';grant.version++;grant.revoked_at=now.toISOString();
 if(grant.target_room_id){
  const room=store.companionRooms.get(grant.target_room_id);
  if(room?.account_id===accountId){stopRoom(store,{accountId,roomId:room.room_id});
   for(const call of store.callSessions?.values()||[])if(call.account_id===accountId&&call.kind==='ROOM'&&call.room_id===room.room_id&&call.state==='ACTIVE'){
    try{interruptRoomCall(store,{accountId,callId:call.call_id});}catch(error){if(!['CALL_LEASE_EXPIRED','CALL_CONTEXT_REVOKED'].includes(error.code))throw error;}
   }
  }
 }
 return structuredClone(grant);
}
function sharedSourcesFor(store,{accountId,targetCharacterId,targetRoomId}){
 target(store,accountId,{targetCharacterId,targetRoomId});
 const account=store.accounts.get(accountId);if(!account||account.account_status!=='OPEN')return [];
 return [...(store.companionShareGrants?.values()||[])].filter(grant=>grant.account_id===accountId&&grant.state==='ACTIVE'&&grant.revocation_epoch===account.revocation_epoch&&grant.target_character_id===(targetCharacterId??null)&&grant.target_room_id===(targetRoomId??null)).flatMap(grant=>{
  const source=resolveShareSource(store,accountId,grant.source_type,grant.source_id);
  if(!source||source.version!==grant.source_version||source.revocation_epoch!==grant.revocation_epoch)return [];
  return [{domain:'SHARED_REAL',grant_id:grant.grant_id,grant_version:grant.version,source_type:grant.source_type,source_id:grant.source_id,source_version:source.version,origin_character_id:grant.origin_character_id,origin_room_id:grant.origin_room_id,text:source.text}];
 });
}
module.exports={resolveShareSource,createShareGrant,revokeShareGrant,sharedSourcesFor};
