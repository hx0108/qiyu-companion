const {sharedDependencies}=require('./room-shared-provenance');
'use strict';
const {retentionFields}=require('./interaction-retention');
const {randomUUID,createHash}=require('node:crypto');
const calls=require('./room-call');
const {roomContext}=require('./room-context');
const {roomParticipants,roomReplyText,roomSpokenText,collectiveAddress}=require('./room-dialogue');
const {snapshotRoomSpeaker,assertRoomSpeakerSnapshot}=require('./room-speaker-profile');
const {stopRoom}=require('./room-service');
const {recordRoomEvent}=require('./room-events');
const {evaluateAccess}=require('./access-policy');
const {CALL_AUDIO_MAX_TURN_BYTES}=require('./call-audio-buffer');
const fault=code=>Object.assign(Error(code),{code,status:409});
const revoked=code=>Object.assign(fault(code),{authorizationRevoked:true});
const contextHash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
async function transaction(store,accountId,callId,fn){
 const run=async s=>{try{return {value:await fn(s)};}catch(error){if(!error.authorizationRevoked)throw error;const call=s.callSessions.get(callId);if(call?.account_id===accountId&&call.state==='ACTIVE'){call.state='ENDED';call.end_reason='ERROR';call.ended_at=new Date().toISOString();call.epoch++;call.current=null;call.playback_state='ENDED';}return {error};}};
 const outcome=await (store.withAccountTransaction?store.withAccountTransaction(accountId,run,{lockMemory:true,lockDailyUsage:true,roomCallScope:{callId}}):run(store));if(outcome.error)throw outcome.error;return outcome.value;
}
function checked(store,{accountId,callId,expectedEpoch,roomEpoch},deps){
 const call=store.callSessions.get(callId),account=store.accounts.get(accountId);
 if(!call||call.account_id!==accountId||call.kind!=='ROOM')throw fault('CALL_NOT_FOUND');
 if(call.state!=='ACTIVE'||call.epoch!==expectedEpoch||call.lease_until<=Date.now())throw fault('CALL_SEGMENT_STALE');
 const room=store.companionRooms.get(call.room_id);
 if(!room||room.account_id!==accountId||room.state!=='ACTIVE'||(roomEpoch!==undefined&&room.epoch!==roomEpoch))throw fault('ROOM_CONTEXT_CHANGED');
 if(account?.revocation_epoch!==call.revocation_epoch)throw revoked('PERMISSION_REVOKED');
 for(const action of ['VOICE_CALL','SEND_MESSAGE']){const decision=evaluateAccess(account,action,{noticeDisplayed:Boolean(store.noticeFor(accountId)?.displayed_at)});if(!decision.allowed)throw revoked(decision.code);}
 for(const member of call.members){const character=store.characters.get(member.speaker_id);let voice;try{voice=deps.voiceResolver({accountId,characterId:member.speaker_id,voiceId:member.voice_id,authorizationVersion:member.authorization_version,scopedStore:store});}catch{throw revoked('ROOM_VOICE_AUTHORIZATION_CHANGED');}if(!character||character.account_id!==accountId||character.status!=='ACTIVE'||character.deleted_at||!voice||voice.review_status!=='APPROVED'||voice.authorized!==true||voice.voice_id!==member.voice_id||voice.authorization_version!==member.authorization_version)throw revoked('ROOM_VOICE_AUTHORIZATION_CHANGED');}
 if(call.current?.speaker_profile){try{assertRoomSpeakerSnapshot(store,{accountId,snapshot:call.current.speaker_profile});}catch{throw revoked('ROOM_PERSONA_UNAVAILABLE');}}
 if(call.current?.context_hash&&contextHash(roomContext(store,{accountId,roomId:room.room_id,speakerId:call.current.speaker_id}))!==call.current.context_hash)throw revoked('ROOM_CONTEXT_CHANGED');
 return {call,room};
}
function publish(store,room,{actor,speakerId=null,text,turnId,dependencies=[]}){
 const message={...retentionFields(store,room.account_id),message_id:randomUUID(),account_id:room.account_id,room_id:room.room_id,domain:'ROOM_REAL',seq:room.next_seq++,actor,speaker_character_id:speakerId,text,epoch:room.epoch,state:'COMMITTED',call_turn_id:turnId,playback_confirmed:actor==='CHARACTER',shared_dependencies:dependencies};
 store.companionRoomMessages.set(message.message_id,message);room.version++;recordRoomEvent(store,room,'message.committed',message);return structuredClone(message);
}
// Required accounting adapter reserves and settles existing account/media services
// inside the supplied short transaction. There is intentionally no free fallback.
async function executeRoomCallMediaTurn({store,accountId,callId,speakerId,expectedEpoch,audio,deps,signal}){
 for(const key of ['asrTranscriber','generator','moderator','ttsGenerator','voiceResolver'])if(typeof deps?.[key]!=='function')throw fault('ROOM_MEDIA_PROVIDER_UNAVAILABLE');
 if(typeof deps.usage?.reserve!=='function'||typeof deps.usage?.settle!=='function')throw fault('ROOM_MEDIA_ACCOUNTING_REQUIRED');
 if(audio!==null&&(!Buffer.isBuffer(audio)||audio.length<44||audio.length>CALL_AUDIO_MAX_TURN_BYTES))throw fault('CALL_AUDIO_INVALID');
 const scope={accountId,callId,expectedEpoch};
 const started=await transaction(store,accountId,callId,s=>{const {call,room}=checked(s,scope,deps);if(audio===null&&call.media_room_epoch!==room.epoch)throw fault('ROOM_CONTEXT_CHANGED');const speaker=snapshotRoomSpeaker(s,{accountId,characterId:speakerId});const turn=calls.beginRoomSpeaker(s,{accountId,callId,speakerId});if(audio!==null)stopRoom(s,{accountId,roomId:room.room_id});call.media_room_epoch=room.epoch;call.current.room_epoch=room.epoch;call.current.speaker_profile=speaker;return {turn,speaker:structuredClone(speaker),roomEpoch:room.epoch};});scope.roomEpoch=started.roomEpoch;
 const identity={accountId,callId,turnId:started.turn.turn_id,epoch:expectedEpoch,speakerId};
 async function stage(kind,input,provider){
  if(signal?.aborted)throw fault('CALL_TURN_ABORTED');
  const requestId=randomUUID();
  await transaction(store,accountId,callId,async s=>{const {call}=checked(s,scope,deps);
   if(deps.requireConsent)await deps.requireConsent(s,accountId);
   const action=kind==='ASR'?'TRANSCRIBE_ASR':kind==='TTS'?'SYNTHESIZE_TTS':'SEND_MESSAGE';
   const decision=evaluateAccess(s.accounts.get(accountId),action,{noticeDisplayed:Boolean(s.noticeFor(accountId)?.displayed_at)});if(!decision.allowed)throw revoked(decision.code);
   if(deps.costBudget)await deps.costBudget.reserve(s,{accountId,requestId,kind});
   const reservation=await deps.usage.reserve(s,{accountId,callId,turnId:identity.turnId,requestId,kind,input});call.media_usage_receipts??={};call.media_usage_receipts[requestId]={state:'RESERVED',kind,turn_id:identity.turnId,epoch:expectedEpoch,expires_at:reservation.expires_at??new Date(Date.now()+60000).toISOString(),reservation};});
  let output,failed=false,startedProvider=false;
  try{if(signal?.aborted)throw fault('CALL_TURN_ABORTED');startedProvider=true;output=await provider();}catch{failed=true;}
  const settlement=await transaction(store,accountId,callId,async s=>{
   const call=s.callSessions.get(callId);if(!call||call.account_id!==accountId)throw fault('ROOM_MEDIA_ACCOUNTING_MISSING');
   const usage=kind!=='LLM'&&Number.isFinite(output?.duration_seconds)?{...output?.usage,seconds:output?.usage?.seconds??output.duration_seconds}:output?.usage;
   const receipt=call.media_usage_receipts?.[requestId];if(receipt?.state==='RESERVED'){receipt.settlement=await deps.usage.settle(s,{accountId,callId,turnId:identity.turnId,requestId,kind,reservation:receipt.reservation,usage,failed,notStarted:!startedProvider});if(deps.costBudget)await deps.costBudget.settle(s,{accountId,requestId,notStarted:!startedProvider});receipt.state='SETTLED';}return receipt?.settlement;
  });
  if(settlement?.usage_discrepancy)throw fault('ROOM_USAGE_EXCEEDS_RESERVATION');
  if(failed)throw fault('ROOM_MEDIA_PROVIDER_FAILED');
  if(signal?.aborted)throw fault('CALL_TURN_ABORTED');
  await transaction(store,accountId,callId,s=>checked(s,scope,deps));
  return output;
 }
 try{
  let context;
  if(audio!==null){
  const asr=await stage('ASR',{byteLength:audio.length},()=>deps.asrTranscriber({bytes:audio,mimeType:'audio/wav',sessionId:identity.turnId,signal}));
  if(typeof asr?.text!=='string'||!asr.text.trim()||asr.text.length>4000)throw fault('ROOM_ASR_INVALID');
  const inputReview=await stage('REVIEW',{},()=>deps.moderator({accountId,direction:'INPUT',text:asr.text}));
  if(inputReview?.allowed!==true)throw fault('ROOM_INPUT_REJECTED');
  if(inputReview.review&&(inputReview.review.decision!=='REVIEW'||Object.keys(inputReview.review).some(k=>!['decision','provider_request_id','policy_version'].includes(k))||['provider_request_id','policy_version'].some(k=>inputReview.review[k]!=null&&(typeof inputReview.review[k]!=='string'||inputReview.review[k].length>256))))throw fault('ROOM_MODERATION_METADATA_INVALID');
  context=await transaction(store,accountId,callId,s=>{const {room,call}=checked(s,scope,deps);if(inputReview.review){call.input_moderation_reviews??={};call.input_moderation_reviews[identity.turnId]=structuredClone(inputReview.review);}publish(s,room,{actor:'USER',text:asr.text,turnId:identity.turnId});const messages=roomContext(s,{accountId,roomId:room.room_id,speakerId});call.current.context_hash=contextHash(messages);call.current.shared_dependencies=sharedDependencies(messages);return messages;});
  }else context=await transaction(store,accountId,callId,s=>{const {room,call}=checked(s,scope,deps);const messages=roomContext(s,{accountId,roomId:room.room_id,speakerId});call.current.context_hash=contextHash(messages);call.current.shared_dependencies=sharedDependencies(messages);return messages;});
  const participants=await transaction(store,accountId,callId,s=>{
   const {room,call}=checked(s,scope,deps);
   const exchange=call.media_exchange;
   if(audio!==null&&exchange?.unaddressed&&collectiveAddress(context.filter(m=>m.actor==='USER'&&!m.context_only).at(-1)?.text??'')){
    exchange.speakers.push(...room.participant_ids.filter(id=>!exchange.speakers.includes(id)));
   }
   return roomParticipants(s,room);
  });
  const generation={domain:'ROOM_REAL',speaker:started.speaker,participants,messages:context};
  const generated=await stage('LLM',generation,()=>deps.generator({...generation,speaker_id:speakerId,signal}));
  const output={...generated,text:roomReplyText(generated?.text,started.speaker.name)};
  if(typeof output?.text!=='string'||!output.text.trim()||output.text.length>500)throw fault('ROOM_OUTPUT_INVALID');
  if((await stage('REVIEW',{},()=>deps.moderator({accountId,direction:'OUTPUT',text:output.text})))?.allowed!==true)throw fault('ROOM_OUTPUT_REJECTED');
  const spoken=roomSpokenText(output.text);
  if(!spoken)throw fault('ROOM_NO_SPOKEN_TEXT');
  const speech=await stage('TTS',{text:spoken,voice_id:started.turn.voice_id},()=>deps.ttsGenerator({text:spoken,voice_id:started.turn.voice_id,sessionId:identity.turnId,signal}));
  const mimeType=speech?.asset?.mimeType||speech?.asset?.mime_type||'audio/wav';
  if(!Buffer.isBuffer(speech?.asset?.bytes)||!speech.asset.bytes.length||speech.asset.bytes.length>CALL_AUDIO_MAX_TURN_BYTES||!['audio/wav','audio/mpeg'].includes(mimeType)||!Number.isFinite(speech.duration_seconds)||speech.duration_seconds<=0||speech.duration_seconds>90)throw fault('ROOM_AUDIO_OUTPUT_INVALID');
  const segment=await transaction(store,accountId,callId,s=>{checked(s,scope,deps);return calls.queueRoomSegment(s,{...identity,segmentSeq:1,text:output.text,seconds:speech.duration_seconds});});
  return {segment,audio:speech.asset.bytes,mimeType};
 }catch(error){
  await transaction(store,accountId,callId,s=>{const call=s.callSessions.get(callId);if(call?.account_id===accountId&&call.state==='ACTIVE'&&call.epoch===expectedEpoch){call.epoch++;call.current=null;call.playback_state='PAUSED';}});
  throw error;
 }
}
async function commitRoomCallHeard({store,accountId,callId,turnId,speakerId,expectedEpoch,deps}){
 return transaction(store,accountId,callId,s=>commitRoomCallHeardInStore(s,{accountId,callId,turnId,speakerId,expectedEpoch,deps}));
}
function commitRoomCallHeardInStore(s,{accountId,callId,turnId,speakerId,expectedEpoch,deps}){
  let owned;
  try { owned=checked(s,{accountId,callId,expectedEpoch},deps); }
  catch(error){
    const call=s.callSessions.get(callId);
    if(error.authorizationRevoked&&call?.account_id===accountId&&call.state==='ACTIVE')calls.closeRoomCall(s,{accountId,callId,reason:'ERROR'});
    throw error;
  }
  const {call,room}=owned;
  if(call.heard_commits?.[turnId])return structuredClone(call.heard_commits[turnId]);
  if(call.current?.room_epoch!==room.epoch)throw fault('ROOM_CONTEXT_CHANGED');
  const dependencies=structuredClone(call.current.shared_dependencies||[]);
  const {confirmed}=calls.finishRoomSpeaker(s,{accountId,callId,turnId,speakerId,epoch:expectedEpoch});
  const message=publish(s,room,{actor:'CHARACTER',speakerId,text:confirmed.map(segment=>segment.text).join(''),turnId,dependencies});
  call.heard_commits??={};call.heard_commits[turnId]=message;return message;
}
module.exports={executeRoomCallMediaTurn,commitRoomCallHeard,commitRoomCallHeardInStore};
