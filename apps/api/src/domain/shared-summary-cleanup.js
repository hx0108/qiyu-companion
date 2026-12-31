'use strict';
const {sharedHistoryProjection}=require('./shared-history-projection');
function cleanupSharedSummaries(store,accountId,now=new Date()){
 let count=0;
 for(const [id,summary] of store.conversationSummaries||[]){
  if(summary.account_id!==accountId||summary.state==='INVALIDATED')continue;
  const messages=[...store.messages.values()].filter(m=>m.conversation_id===summary.conversation_id).sort((a,b)=>a.created_at===b.created_at?String(a.message_id).localeCompare(String(b.message_id)):a.created_at<b.created_at?-1:1);
  const start=messages.findIndex(m=>m.message_id===summary.source_from_id),end=messages.findIndex(m=>m.message_id===summary.source_to_id);
  if(start<0||end<start)continue;
  if(messages.slice(start,end+1).some(m=>m.shared_dependencies?.length&&sharedHistoryProjection(store,accountId,m).text===null)){
   store.conversationSummaries.set(id,{...summary,state:'INVALIDATED',text:'',invalidated_at:now.toISOString()});count++;
  }
 }
 return count;
}
module.exports={cleanupSharedSummaries};
