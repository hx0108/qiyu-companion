'use strict';
const {createHash}=require('node:crypto');
const {MediaEntitlementService}=require('./media-entitlement-service');
const {evaluateAccess}=require('./access-policy');
const {expired}=require('./interaction-retention');
const {sharedHistoryProjection}=require('./shared-history-projection');
const {roomReplyText, roomSpokenText}=require('./room-dialogue');
const {hasActiveUnlimitedVoiceTrial}=require('./active-voice-trial');
const {speechAllowance}=require('./room-call-usage');
const {reserveReading,settleReading}=require('./cn-membership-usage');
const {CALL_AUDIO_MAX_TURN_BYTES}=require('./call-audio-buffer');

function failure(code,status,message){return Object.assign(Error(message),{code,status});}

function readingParts(text){
 const parts=[];
 let part='';
 for(const character of text){
  if(part.length+character.length>180){parts.push(part);part='';}
  part+=character;
  if(part.length>=80&&/[。！？!?；;\n]/u.test(character)){parts.push(part);part='';}
 }
 if(part)parts.push(part);
 return parts;
}

// Produce only a saved, visible room reply in its owner's approved voice. The
// client supplies a message and part number, never text or a vendor voice ID.
async function readRoomMessage({store,accountId,roomId,messageId,requestId,part,cacheTag,deps}){
 const tx=operation=>store.withAccountTransaction(accountId,operation,{lockMemory:true,lockDailyUsage:true,roomScope:{roomId}});
 const chunkKey=createHash('sha256').update(JSON.stringify([accountId,roomId,messageId,part,requestId])).digest('hex');
 const jobId=[chunkKey.slice(0,8),chunkKey.slice(8,12),'4'+chunkKey.slice(13,16),'8'+chunkKey.slice(17,20),chunkKey.slice(20,32)].join('-');
 async function source(s){
  const room=s.companionRooms.get(roomId),m=s.companionRoomMessages.get(messageId),account=s.accounts.get(accountId);
  const character=m&&s.characters.get(m.speaker_character_id);
  if(room?.account_id!==accountId||m?.account_id!==accountId||m.room_id!==roomId||m.domain!=='ROOM_REAL'||m.actor!=='CHARACTER'||
    m.state!=='COMMITTED'||m.deleted_at||m.revoked_at||m.retention_redacted_at||expired(m,account)||!room.participant_ids.includes(m.speaker_character_id)||
    character?.account_id!==accountId||character.status!=='ACTIVE'||character.deleted_at)
   throw failure('ROOM_READING_UNAVAILABLE',404,'这条回复已无法播放。');
  const access=evaluateAccess(account,'SYNTHESIZE_TTS',{noticeDisplayed:Boolean(s.noticeFor(accountId)?.displayed_at)});
  if(!access.allowed)throw failure(access.code,access.status,'当前账号暂时无法使用语音。');
  await deps.requireConsent(s,accountId);
  const voice=deps.voiceResolver({accountId,characterId:character.character_id,scopedStore:s});
  if(!voice?.authorized||voice.review_status!=='APPROVED')throw failure('ROOM_VOICE_NOT_AUTHORIZED',403,'该角色尚无可用的房间音色。');
  const visible=roomReplyText(sharedHistoryProjection(s,accountId,m).text,character.name);
  if(!visible)throw failure('ROOM_READING_UNAVAILABLE',404,'这条回复已无法播放。');
  const spoken=roomSpokenText(visible);
  if(!spoken)throw failure('ROOM_NO_SPOKEN_TEXT',422,'这条回复只有心理或动作描写。');
  const parts=readingParts(spoken);
  if(!Number.isSafeInteger(part)||part<0||part>=parts.length)throw failure('VALIDATION_ERROR',400,'无效的朗读位置。');
  return {text:parts[part],total:parts.length,voiceId:voice.voice_id,voiceVersion:voice.authorization_version,
   characterId:character.character_id,characterVersion:character.version,version:m.version??1,revocation:account.revocation_epoch};
 }
 const pending=await tx(async s=>{
  const current=await source(s);
  const tag=createHash('sha256').update(JSON.stringify([accountId,roomId,messageId,part,current])).digest('hex');
  if(cacheTag===tag)return {reusable:true,tag};
  if(s.mediaJobs.has(jobId))throw failure('ROOM_READING_ALREADY_REQUESTED',409,'这次朗读已受理，请重新点播。');
  const service=new MediaEntitlementService({store:s});
  const segment=n=>createHash('sha256').update(JSON.stringify([roomId,messageId,current.version,current.characterVersion,current.voiceId,current.revocation,n])).digest('hex');
  const reading=await reserveReading(s,part>0?segment(part):null);
  const byMessage=Boolean(reading)||hasActiveUnlimitedVoiceTrial(s,accountId);
  const seconds=byMessage?90:speechAllowance(service,accountId);
  if(!seconds)throw failure('ENTITLEMENT_QUOTA_EXCEEDED',403,'可用朗读时长不足。');
  await deps.costBudget.reserve(s,{accountId,requestId:jobId,kind:'TTS'});
  const entitlement=byMessage?null:service.reserve({accountId,jobId,capability:'SYNTHESIZE_TTS',quantity:seconds});
  s.mediaJobs.set(jobId,{job_id:jobId,account_id:accountId,character_id:current.characterId,character_version:current.characterVersion,
   conversation_id:null,source_message_id:null,input_asset_id:null,entitlement_id:entitlement?.entitlement_id??null,type:'TTS',state:'RUNNING',
   attempts:1,provider:'room-reply-reading',created_at:new Date().toISOString()});
  return {current,seconds,tag,byMessage,reading,nextSegment:part+1<current.total?segment(part+1):null};
 });
 if(pending.reusable)return {reuse:true,cache_tag:pending.tag};
 let speech,providerFailed=false;
 try{
  speech=await deps.ttsGenerator({text:pending.current.text,voice_id:pending.current.voiceId,sessionId:jobId});
  if(!Buffer.isBuffer(speech?.asset?.bytes)||!speech.asset.bytes.length||speech.asset.bytes.length>CALL_AUDIO_MAX_TURN_BYTES||
   !['audio/mpeg','audio/wav'].includes(speech.asset.mimeType)||!Number.isFinite(speech.duration_seconds)||speech.duration_seconds<=0)providerFailed=true;
 }catch{providerFailed=true;}
 const seconds=providerFailed?0:Math.ceil(speech.duration_seconds);
 const rejected=await tx(async s=>{
  const service=new MediaEntitlementService({store:s});
  let error;
  if(providerFailed)error=failure('ROOM_MEDIA_PROVIDER_FAILED',502,'朗读服务暂时无法生成音频。');
  else if(seconds>pending.seconds)error=failure('ENTITLEMENT_QUOTA_EXCEEDED',403,'剩余时长不足以播放这段回复。');
  else {
   try{
    const now=await source(s);
    if(JSON.stringify(now)!==JSON.stringify(pending.current))error=failure('ROOM_READING_CHANGED',409,'回复或音色已更新，请重新播放。');
   }catch(e){if(!e.status)throw e;error=e;}
  }
  const charge={accountId,jobId,capability:'SYNTHESIZE_TTS'};
  await settleReading(s,pending.reading,error,pending.nextSegment);
  if(!pending.byMessage){
   if(error)service.release(charge);
   else service.commit({...charge,quantity:seconds});
  }
  await deps.costBudget.settle(s,{accountId,requestId:jobId});
  const job=s.mediaJobs.get(jobId);
  job.state=error?'FAILED':'COMPLETED';
  job.failure_code=error?.code??null;
  return error&&{code:error.code,status:error.status,message:error.message};
 });
 if(rejected)throw failure(rejected.code,rejected.status,rejected.message);
 return {cache_tag:pending.tag,audio:{mime_type:speech.asset.mimeType,data_base64:speech.asset.bytes.toString('base64')},
  next_part:part+1<pending.current.total?part+1:null};
}
module.exports={readRoomMessage,readingParts};
