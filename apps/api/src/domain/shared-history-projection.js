'use strict';
// Revoking permission cannot retract already read history. Deleting or revising
// its evidence is different: derived body must no longer be displayed/exported.
function sharedHistoryProjection(store,accountId,message){
 const refs=message.shared_dependencies;
 if(refs==null||(Array.isArray(refs)&&refs.length===0))return message;
 const {resolveShareSource}=require('./companion-share-grants');
 const valid=Array.isArray(refs)&&refs.every(ref=>{
  if(!ref||!['MESSAGE','RELATIONSHIP_ASSET','ROOM_MESSAGE'].includes(ref.source_type)||typeof ref.source_id!=='string'||!ref.source_id||!Number.isSafeInteger(ref.source_version)||ref.source_version<1)return false;
  const source=resolveShareSource(store,accountId,ref.source_type,ref.source_id);
  return source&&source.version===ref.source_version;
 });
 return valid?message:{...message,text:null,source_invalidated:true};
}
module.exports={sharedHistoryProjection};
