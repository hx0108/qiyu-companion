'use strict';
function journalScope(store,{accountId,characterId,roomId,domain}){
 const fail=code=>{throw Object.assign(Error(code),{code,status:code==='RESOURCE_NOT_FOUND'?404:code==='JOURNAL_SCOPE_INVALID'?400:409});};
 if(domain==='ROOM_REAL'){
  if(!roomId||characterId)fail('JOURNAL_SCOPE_INVALID');const room=store.companionRooms.get(roomId);
  if(!room||room.account_id!==accountId)fail('RESOURCE_NOT_FOUND');if(room.state!=='ACTIVE')fail('ROOM_NOT_ACTIVE');
  if(room.participant_ids.some(id=>{const c=store.characters.get(id);return !c||c.account_id!==accountId||c.status!=='ACTIVE'||c.deleted_at;}))fail('ROOM_MEMBER_UNAVAILABLE');
  return {room_id:roomId,character_id:null,character_version:null,room_epoch:room.epoch,scope:'ROOM'};
 }
 if(roomId||!['PRIVATE_REAL','FICTION'].includes(domain))fail('JOURNAL_SCOPE_INVALID');
 const c=store.characters.get(characterId);if(!c||c.account_id!==accountId)fail('RESOURCE_NOT_FOUND');if(c.status!=='ACTIVE'||c.deleted_at)fail('CHARACTER_NOT_ACTIVE');
 return {character_id:characterId,character_version:c.version,scope:'CHARACTER'};
}
function sameJournalSource(source,scope){return source&&source.account_id===scope.account_id&&source.domain===scope.domain&&(scope.domain==='ROOM_REAL'?source.room_id===scope.room_id:source.character_id===scope.character_id);}
module.exports={journalScope,sameJournalSource};
