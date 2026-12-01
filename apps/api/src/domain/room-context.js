'use strict';
const {sharedDependenciesValid}=require('./room-shared-provenance');
const {expired}=require('./interaction-retention');
const {roomReplyText}=require('./room-dialogue');
const {sharedSourcesFor}=require('./companion-share-grants');
// Private evidence is eligible only through an explicit, current room grant.
// Public message history excludes these contextual references.
function roomContext(store,{accountId,roomId,speakerId,limit=50,now=Date.now(),includeShared=true}){
 const room=store.companionRooms.get(roomId);
 if(!room||room.account_id!==accountId||!room.participant_ids.includes(speakerId))throw Object.assign(new Error('RESOURCE_NOT_FOUND'),{status:404,code:'RESOURCE_NOT_FOUND'});
 if(!Number.isInteger(limit)||limit<1||limit>100)throw Object.assign(new Error('LIMIT_INVALID'),{status:400,code:'LIMIT_INVALID'});
 const currentSources=includeShared&&room.state==='ACTIVE'?sharedSourcesFor(store,{accountId,targetRoomId:roomId}):[];
 const shared=currentSources.sort((a,b)=>a.grant_id.localeCompare(b.grant_id)).slice(0,Math.min(10,limit-1)).map(source=>({...source,actor:'USER',speaker_character_id:null,context_only:true}));
 const messages=[...store.companionRoomMessages.values()].filter(m=>m.account_id===accountId&&m.room_id===roomId&&m.domain==='ROOM_REAL'&&m.state==='COMMITTED'&&(!includeShared||sharedDependenciesValid(m,currentSources))&&!m.deleted_at&&!m.revoked_at&&!expired(m,store.accounts?.get(accountId),now)&&(m.actor==='USER'||(m.actor==='CHARACTER'&&room.participant_ids.includes(m.speaker_character_id)))).sort((a,b)=>a.seq-b.seq).slice(-(limit-shared.length)).map(m=>includeShared?m:require('./shared-history-projection').sharedHistoryProjection(store,accountId,m)).map(m=>({message_id:m.message_id,seq:m.seq,actor:m.actor,speaker_character_id:m.speaker_character_id,text:m.text,...(includeShared&&m.shared_dependencies?{shared_dependencies:m.shared_dependencies}:{})}));
 const summary=includeShared?require('./room-summary').latestRoomSummary(store,accountId,roomId):null;
 const recent=summary?messages.filter(m=>!summary.source_ids.includes(m.message_id)):messages;
 const summaryRows=summary?[{summary_id:summary.summary_id,domain:'ROOM_REAL',actor:'SYSTEM',kind:'CONVERSATION_SUMMARY_NOT_FACT',context_only:true,text:summary.text,shared_dependencies:summary.shared_dependencies}]:[];
 const available=Math.max(0,limit-summaryRows.length-shared.length);
 const selectedRecent=available?recent.slice(-available):[];
 const selectedShared=shared.slice(0,Math.max(0,limit-summaryRows.length));
 const project=()=>[...summaryRows,...selectedShared,...selectedRecent].map(message=>message.message_id?{...message,version:Number(store.companionRoomMessages.get(message.message_id)?.version??1)}:message);
 // Summary has a reserved slot; raw history cannot evict long-term context.
 // Hard serialized-byte budget bounds both text and provenance metadata.
 if(includeShared)while(Buffer.byteLength(JSON.stringify(project()),'utf8')>48000){if(selectedRecent.length)selectedRecent.shift();else if(selectedShared.length)selectedShared.pop();else{summaryRows.pop();break;}}
 return project().map(row=>row.actor==='CHARACTER' ? {...row,text:roomReplyText(row.text,store.characters.get(row.speaker_character_id)?.name)} : row);
}
module.exports={roomContext};


