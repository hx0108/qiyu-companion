'use strict';
const {createHash,randomUUID}=require('node:crypto');
const {expired}=require('./interaction-retention');
const {sharedSourcesFor}=require('./companion-share-grants');
const {sharedDependencies,sharedDependenciesValid}=require('./room-shared-provenance');
const {reserveDailyChatUsage,commitDailyChatUsage,estimateInputTokens,inputTokensFromProviderUsage}=require('./daily-chat-usage');
const fault=code=>Object.assign(Error(code),{code,status:409});
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function sources(store,{accountId,roomId,sourceIds},now=Date.now()){
 const room=store.companionRooms.get(roomId),account=store.accounts.get(accountId);
 if(!room||room.account_id!==accountId||room.state!=='ACTIVE'||account?.account_status!=='OPEN')throw fault('ROOM_SUMMARY_UNAVAILABLE');
 if(!Array.isArray(sourceIds)||!sourceIds.length||sourceIds.length>100||new Set(sourceIds).size!==sourceIds.length)throw fault('ROOM_SUMMARY_SOURCES_INVALID');
 const shared=sharedSourcesFor(store,{accountId,targetRoomId:roomId});
 const messages=sourceIds.map(id=>store.companionRoomMessages.get(id));
 if(messages.some(m=>!m||m.account_id!==accountId||m.room_id!==roomId||m.domain!=='ROOM_REAL'||m.state!=='COMMITTED'||!['USER','CHARACTER'].includes(m.actor)||(m.actor==='CHARACTER'&&!room.participant_ids.includes(m.speaker_character_id))||typeof m.text!=='string'||!m.text.trim()||!Number.isSafeInteger(Number(m.version??1))||Number(m.version??1)<1||m.deleted_at||m.revoked_at||expired(m,account,now)||!sharedDependenciesValid(m,shared)))throw fault('ROOM_SUMMARY_SOURCE_INVALID');
 messages.sort((a,b)=>a.seq-b.seq);
 const input=messages.map(m=>({message_id:m.message_id,version:Number(m.version??1),actor:m.actor,text:m.text,shared_dependencies:m.shared_dependencies??[]}));
 if(JSON.stringify(input).length>64000)throw fault('ROOM_SUMMARY_INPUT_TOO_LARGE');
 return {participant_ids:[...room.participant_ids],input,source_ids:messages.map(m=>m.message_id),source_versions:messages.map(m=>Number(m.version??1)),source_hash:hash(input),epoch:room.epoch,revocation_epoch:account.revocation_epoch,shared_dependencies:sharedDependencies(input),retention_expires_at:new Date(Math.min(...messages.map(m=>Date.parse(m.retention_expires_at)))).toISOString()};
}
function validRoomSummary(store,item,now=Date.now()){
 if(!item||item.state!=='ACTIVE'||Date.parse(item.retention_expires_at)<=now)return false;
 try{const current=sources(store,{accountId:item.account_id,roomId:item.room_id,sourceIds:item.source_ids},now);return JSON.stringify(current.participant_ids)===JSON.stringify(item.participant_ids)&&current.revocation_epoch===item.revocation_epoch&&current.source_hash===item.source_hash;}catch{return false;}
}
function latestRoomSummary(store,accountId,roomId){return [...(store.companionRoomSummaries?.values()||[])].filter(s=>s.account_id===accountId&&s.room_id===roomId&&validRoomSummary(store,s)).sort((a,b)=>b.created_at.localeCompare(a.created_at))[0]??null;}
async function executeRoomSummary({store,accountId,roomId,sourceIds,generator,moderator,requestId=null,expectedEpoch=null,sourceVersions=null}){
 if(typeof generator!=='function'||typeof moderator!=='function')throw fault('ROOM_SUMMARY_PROVIDER_UNAVAILABLE');
 const tx=fn=>store.withAccountTransaction?store.withAccountTransaction(accountId,fn,{lockMemory:true,lockDailyUsage:true,roomScope:{roomId},roomSummaryScope:{roomId,sourceIds,requestId}}):fn(store);
 const prepared=await tx(s=>{s.companionRoomSummaries??=new Map();const fingerprint=hash({sourceIds,sourceVersions,expectedEpoch});const prior=requestId&&[...s.companionRoomSummaries.values()].find(x=>x.room_id===roomId&&x.request_id===requestId);if(prior){if(prior.request_fingerprint!==fingerprint)throw fault('IDEMPOTENCY_CONFLICT');if(validRoomSummary(s,prior))return{replay:structuredClone(prior)};throw fault('ROOM_SUMMARY_REQUEST_ALREADY_USED');}if([...s.companionRoomSummaries.values()].some(x=>x.room_id===roomId&&x.state==='RUNNING'))throw fault('ROOM_SUMMARY_ALREADY_RUNNING');const snapshot=sources(s,{accountId,roomId,sourceIds});if(expectedEpoch!==null&&snapshot.epoch!==expectedEpoch)throw fault('VERSION_CONFLICT');if(sourceVersions&&sourceIds.some((id,i)=>snapshot.source_versions[snapshot.source_ids.indexOf(id)]!==sourceVersions[i]))throw fault('SOURCE_VERSION_CONFLICT');const reservation=reserveDailyChatUsage(s,{accountId,estimatedInputTokens:estimateInputTokens(JSON.stringify(snapshot.input))});const {input,...refs}=snapshot;const item={summary_id:randomUUID(),request_id:requestId,request_fingerprint:fingerprint,account_id:accountId,room_id:roomId,domain:'ROOM_REAL',kind:'CONVERSATION_SUMMARY_NOT_FACT',...refs,state:'RUNNING',version:1,text:null,created_at:new Date().toISOString(),lease_until:new Date(Date.now()+60000).toISOString(),usage_receipt:{state:'RESERVED',reservation}};s.companionRoomSummaries.set(item.summary_id,item);return{item:structuredClone(item),input};});
 if(prepared.replay)return prepared.replay;
 let output,code;
 try{output=await generator({domain:'ROOM_REAL',kind:'CONVERSATION_SUMMARY_NOT_FACT',room_id:roomId,messages:prepared.input});if(typeof output?.text!=='string'||!output.text.trim()||output.text.length>4000)throw fault('ROOM_SUMMARY_OUTPUT_INVALID');if((await moderator(output.text))?.allowed!==true)throw fault('ROOM_SUMMARY_OUTPUT_REJECTED');}catch(e){code=['ROOM_SUMMARY_OUTPUT_INVALID','ROOM_SUMMARY_OUTPUT_REJECTED'].includes(e.code)?e.code:'ROOM_SUMMARY_GENERATION_FAILED';}
 const result=await tx(s=>{const item=s.companionRoomSummaries.get(prepared.item.summary_id);if(!item||item.usage_receipt.state!=='RESERVED')throw fault('ROOM_SUMMARY_RECONCILIATION_REQUIRED');if(Date.parse(item.lease_until)<=Date.now())code='ROOM_SUMMARY_LEASE_EXPIRED';const receipt=item.usage_receipt,reported=inputTokensFromProviderUsage(output?.usage,receipt.reservation.reservation_tokens);commitDailyChatUsage(s,receipt.reservation,{billedInputTokens:Math.min(reported,receipt.reservation.reservation_tokens)});receipt.state='SETTLED';receipt.reported_input_tokens=reported;if(reported>receipt.reservation.reservation_tokens)code='ROOM_SUMMARY_USAGE_EXCEEDED';if(!code){try{const current=sources(s,{accountId,roomId,sourceIds});if(current.source_hash!==item.source_hash||current.epoch!==item.epoch||current.revocation_epoch!==item.revocation_epoch)code='ROOM_SUMMARY_SOURCE_CHANGED';}catch{code='ROOM_SUMMARY_SOURCE_CHANGED';}}item.version++;item.state=code?'FAILED':'ACTIVE';item.error_code=code??null;item.text=code?null:output.text.trim();if(!code)for(const old of s.companionRoomSummaries.values())if(old.summary_id!==item.summary_id&&old.room_id===roomId&&old.state==='ACTIVE'){old.state='INVALIDATED';old.text=null;old.version++;}return structuredClone(item);});
 if(code)throw fault(code);return result;
}
function reconcileRoomSummariesInStore(store,{accountId,now=Date.now()}){
 let count=0;for(const item of store.companionRoomSummaries?.values()||[])if(item.account_id===accountId&&item.state==='RUNNING'&&Date.parse(item.lease_until)<=now&&item.usage_receipt.state==='RESERVED'){const receipt=item.usage_receipt;commitDailyChatUsage(store,receipt.reservation,{billedInputTokens:receipt.reservation.reservation_tokens});receipt.state='SETTLED';receipt.usage_unknown=true;item.state='FAILED';item.error_code='ROOM_SUMMARY_LEASE_EXPIRED';item.text=null;item.version++;count++;}return count;
}
function roomSummaryMetadata(store,accountId){return [...(store.companionRoomSummaries?.values()||[])].filter(s=>s.account_id===accountId).map(({summary_id,room_id,domain,kind,state,source_ids,source_versions,epoch,revocation_epoch,shared_dependencies,created_at})=>({summary_id,room_id,domain,kind,state,source_ids,source_versions,epoch,revocation_epoch,shared_dependencies,created_at}));}
module.exports={sources,validRoomSummary,latestRoomSummary,executeRoomSummary,reconcileRoomSummariesInStore,roomSummaryMetadata};





