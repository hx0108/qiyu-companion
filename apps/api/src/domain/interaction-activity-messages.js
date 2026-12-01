'use strict';
const {createHash}=require('node:crypto');
const {storyNode}=require('./interaction-story-graph');
const legacyStoryLabels={next:'继续',quiet:'安静相处',talk:'聊一聊',farewell:'道别',continue:'再走一小段'};
function stableId(activityId,seq){const h=createHash('sha256').update(`qiyu-activity-message:${activityId}:${seq}`).digest('hex');return `${h.slice(0,8)}-${h.slice(8,12)}-5${h.slice(13,16)}-a${h.slice(17,20)}-${h.slice(20,32)}`;}
// Only public, already occurred events are copied. Script narration remains SYSTEM.
function recordActivityMessages(store,{before=null,after,action,payload={}}){
 const events=[],p=after.checkpoint_json;
 const add=(actor,text)=>{if(typeof text==='string'&&text.trim())events.push({actor,text:text.trim()});};
 if(after.type==='STORY'){
  if(!before)add('SYSTEM',storyNode(after)?.text);
  else if(action==='CHOOSE'){
   const choice=storyNode(before)?.choices.find(item=>typeof item==='string'?item===payload.choice_id:item.id===payload.choice_id);
   add('USER',typeof choice==='object'?choice.label:legacyStoryLabels[payload.choice_id]);
   add('SYSTEM',after.result?.text||storyNode(after)?.text);
  }
 }else{
  if(action==='USER_LINE')add('USER',payload.text);
  if(action==='CHARACTER_LINE')add('CHARACTER',payload.text);
  if(action==='GUESS')add('USER',payload.answer);
  if(action==='ANSWER'){
   const q=before.checkpoint_json.content[before.checkpoint_json.round],turn=p.turns.at(-1);
   add('USER',q.options?.[payload.answer]??String(payload.answer));
   add('CHARACTER',q.options?.[turn.character_answer]??String(turn.character_answer));
  }
  if(after.type==='CLUES'&&['GUESS','REVEAL'].includes(action)&&p.turns.at(-1)?.revealed)add('SYSTEM',`答案：${p.turns.at(-1).answer}`);
  if(action==='START'||(before&&p.round!==before.checkpoint_json.round&&after.state==='ACTIVE'&&after.type!=='CHAIN')){
   const q=p.content[p.round];
   if(after.type==='CHOICE')add('SYSTEM',`${q.text??q.prompt}\n${q.options.join(' / ')}`);
   if(after.type==='CLUES')add('SYSTEM',q.clues.join('\n'));
   if(after.type==='CHAIN')add('SYSTEM',p.content[0]);
  }
 }
 const now=new Date(after.updated_at||after.created_at||Date.now());
 const account=store.accounts?.get(after.account_id);
 const days=Number.isInteger(account?.raw_interaction_retention_days)?account.raw_interaction_retention_days:90;
 store.companionActivityMessages??=new Map();
 return events.map((event,index)=>{
  const seq=after.version*4+index+1,message_id=stableId(after.activity_id,seq);
  const row={message_id,activity_id:after.activity_id,account_id:after.account_id,character_id:after.character_id,domain:after.domain,seq,...event,version:1,revocation_epoch:account?.revocation_epoch??0,state:'COMMITTED',created_at:now.toISOString(),retention_expires_at:new Date(now.getTime()+days*86400000).toISOString()};
  if(!store.companionActivityMessages.has(message_id))store.companionActivityMessages.set(message_id,row);
  return structuredClone(store.companionActivityMessages.get(message_id));
 });
}
module.exports={recordActivityMessages};
