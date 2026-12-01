'use strict';
// Metadata for the explicit deletion confirmation. The caller must load the
// complete character scope; this does not perform or authorize deletion.
function characterDeletionImpact(store,{accountId,characterId}){
 const character=store.characters.get(characterId);
 if(!character||character.account_id!==accountId||character.deleted_at||character.status==='DELETED')throw Object.assign(Error('RESOURCE_NOT_FOUND'),{code:'RESOURCE_NOT_FOUND',status:404});
 const owned=collection=>[...(store[collection]?.values()||[])].filter(item=>item.account_id===accountId);
 const live=item=>!item.deleted_at&&item.state!=='DELETED'&&item.status!=='DELETED';
 const conversations=owned('conversations').filter(item=>item.character_id===characterId&&live(item));
 const conversationIds=new Set(conversations.map(item=>item.conversation_id));
 const messages=[...(store.messages?.values()||[])].filter(item=>conversationIds.has(item.conversation_id)&&live(item));
 const messageIds=new Set(messages.map(item=>item.message_id));
 const assets=owned('assets').filter(item=>item.character_id===characterId&&live(item));
 const assetIds=new Set(assets.map(item=>item.asset_id));
 const rooms=owned('companionRooms').filter(item=>item.participant_ids.includes(characterId)&&live(item));
 const roomMessages=owned('companionRoomMessages').filter(item=>item.speaker_character_id===characterId&&live(item));
 const sourceKeys=new Set([...messageIds].map(id=>`MESSAGE:${id}`).concat([...assetIds].map(id=>`RELATIONSHIP_ASSET:${id}`),roomMessages.map(item=>`ROOM_MESSAGE:${item.message_id}`)));
 const referencedEntries=new Set(owned('companionJournalSources').filter(ref=>sourceKeys.has(`${ref.source_type}:${ref.source_id}`)).map(ref=>ref.entry_id));
 const grants=owned('companionShareGrants').filter(item=>item.state==='ACTIVE'&&(item.origin_character_id===characterId||item.target_character_id===characterId||sourceKeys.has(`${item.source_type}:${item.source_id}`)));
 return {character_id:characterId,expected_version:character.version,irreversible:true,counts:{conversations:conversations.length,messages:messages.length,relationship_assets:assets.length,journals:owned('companionJournalEntries').filter(item=>item.character_id===characterId&&live(item)).length,referencing_journals:referencedEntries.size,rooms:rooms.length,room_messages:roomMessages.length,active_share_grants:grants.length,activities:owned('companionActivities').filter(item=>item.character_id===characterId&&live(item)).length,media_assets:owned('mediaAssets').filter(item=>item.character_id===characterId&&live(item)).length}};
}
module.exports={characterDeletionImpact};
