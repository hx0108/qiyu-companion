'use strict';
const {createHash}=require('node:crypto');
const engine=require('./room-call-turn-engine');
const {CALL_AUDIO_MAX_TURN_BYTES}=require('./call-audio-buffer');
const fault=(code,status=409)=>Object.assign(Error(code),{code,status});
function decodeRoomAudio(input){
 if(input?.mime_type!=='audio/wav'||typeof input.data_base64!=='string'||!input.data_base64.length||input.data_base64.length>Math.ceil(CALL_AUDIO_MAX_TURN_BYTES/3)*4||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(input.data_base64))throw fault('CALL_AUDIO_INVALID',400);
 const bytes=Buffer.from(input.data_base64,'base64');
 // The existing web recorder emits this canonical mono PCM16/16kHz envelope.
 if(bytes.length<46||bytes.length>CALL_AUDIO_MAX_TURN_BYTES||bytes.toString('ascii',0,4)!=='RIFF'||bytes.toString('ascii',8,12)!=='WAVE'||bytes.toString('ascii',12,16)!=='fmt '||bytes.readUInt32LE(16)!==16||bytes.readUInt16LE(20)!==1||bytes.readUInt16LE(22)!==1||bytes.readUInt32LE(24)!==16000||bytes.readUInt32LE(28)!==32000||bytes.readUInt16LE(32)!==2||bytes.readUInt16LE(34)!==16||bytes.toString('ascii',36,40)!=='data'||bytes.readUInt32LE(4)!==bytes.length-8||bytes.readUInt32LE(40)!==bytes.length-44||(bytes.length-44)%2||bytes.length-44>60*32000)throw fault('CALL_AUDIO_INVALID',400);
 return bytes;
}
function createRoomCallMediaCoordinator({store,deps,execute=engine.executeRoomCallMediaTurn}){
 const terminal=code=>Object.assign(fault(code),{terminateCall:true});
 const transaction=async(accountId,callId,fn)=>{
  const run=async s=>{try{return {value:await fn(s)};}catch(error){if(!error.terminateCall)throw error;const call=s.callSessions.get(callId);if(call?.account_id===accountId&&call.state==='ACTIVE'){call.state='ENDED';call.end_reason=error.code==='CALL_LEASE_EXPIRED'?'IDLE_TIMEOUT':'ERROR';call.ended_at=new Date().toISOString();call.epoch++;call.current=null;call.playback_state='ENDED';}return {error};}};
  const outcome=await(store.withAccountTransaction?store.withAccountTransaction(accountId,run,{lockMemory:true,roomCallScope:{callId}}):run(store));if(outcome.error)throw outcome.error;return outcome.value;
 };
 function own(s,accountId,callId,epoch){const call=s.callSessions.get(callId);if(!call||call.account_id!==accountId||call.kind!=='ROOM')throw fault('CALL_NOT_FOUND',404);if(call.state!=='ACTIVE')throw fault('CALL_SEGMENT_STALE');if(call.lease_until<=Date.now())throw terminal('CALL_LEASE_EXPIRED');const account=s.accounts.get(accountId);if(!account||account.account_status!=='OPEN'||account.revocation_epoch!==call.revocation_epoch)throw terminal('PERMISSION_REVOKED');if(call.epoch!==epoch)throw fault('CALL_SEGMENT_STALE');return call;}
 async function generate({accountId,callId,body,continuation=false,signal}){
  if(!Number.isInteger(body?.expected_epoch)||typeof body?.client_turn_id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.client_turn_id))throw fault('VALIDATION_ERROR',400);
  if(['voice_id','voices','speaker_id','speakerId'].some(key=>Object.hasOwn(body,key)))throw fault('ROOM_SPEAKER_SERVER_ONLY',400);
  for(const key of ['asrTranscriber','generator','moderator','ttsGenerator','voiceResolver'])if(typeof deps?.[key]!=='function')throw fault('ROOM_MEDIA_PROVIDER_UNAVAILABLE',503);
  const audio=continuation?null:decodeRoomAudio(body.audio),fingerprint=createHash('sha256').update(JSON.stringify(body)).digest('hex');
  const epoch=body.expected_epoch,requestId=body.client_turn_id;
  const speakerId=await transaction(accountId,callId,s=>{
   const call=own(s,accountId,callId,epoch);call.media_requests??={};
   const prior=call.media_requests[requestId];if(prior)throw fault(prior.fingerprint===fingerprint?'ROOM_MEDIA_RESULT_NOT_RETAINED':'IDEMPOTENCY_CONFLICT');
   if(call.playback_state!=='READY'||call.current||call.media_exchange?.epoch===epoch&&call.media_exchange.generating)throw fault('CALL_SPEAKER_BUSY');
   if(continuation){if(!call.media_exchange||call.media_exchange.epoch!==epoch||call.media_exchange.index>=call.media_exchange.speakers.length)throw fault('ROOM_NO_NEXT_SPEAKER');}
   else{
    if(call.media_exchange?.epoch===epoch&&call.media_exchange.index<call.media_exchange.speakers.length)throw fault('ROOM_RESPONSE_PENDING');
    const room=s.companionRooms.get(call.room_id),mode=body.mode||'NATURAL',mentioned=body.mentioned_character_ids||[];
    if(!['NATURAL','MENTION','DISCUSSION'].includes(mode))throw fault('MODE_INVALID',400);
    if(!Array.isArray(mentioned)||new Set(mentioned).size!==mentioned.length||mentioned.some(id=>!room.participant_ids.includes(id))||mode==='MENTION'&&!mentioned.length)throw fault('ROOM_MENTION_INVALID',400);
    const rotation=[...room.participant_ids.slice(room.rotation),...room.participant_ids.slice(0,room.rotation)];
    const speakers=mentioned.length?mentioned.slice(0,mode==='NATURAL'?2:3):mode==='DISCUSSION'?[...rotation,...rotation]:rotation.slice(0,2);
    call.media_exchange={epoch,speakers,index:0,generating:false,unaddressed:mode==='NATURAL'&&!mentioned.length};room.rotation=(room.rotation+1)%room.participant_ids.length;room.version++;
   }
   call.media_requests[requestId]={fingerprint,state:'RUNNING',epoch};call.media_exchange.generating=true;
   return call.media_exchange.speakers[call.media_exchange.index];
  });
  try{
   const result=await execute({store,accountId,callId,speakerId,expectedEpoch:epoch,audio,deps,signal});
   await transaction(accountId,callId,s=>{const call=own(s,accountId,callId,epoch);if(call.media_exchange?.epoch!==epoch)throw fault('CALL_SEGMENT_STALE');call.media_exchange.generating=false;call.media_exchange.turn_id=result.segment.turn_id;call.media_requests[requestId].state='DELIVERED';});
   // Audio exists only in this response, never in the call payload or an unscoped URL.
   return {segment:result.segment,audio:{mime_type:result.mimeType||'audio/wav',data_base64:result.audio.toString('base64')}};
  }catch(error){
   await transaction(accountId,callId,s=>{const call=s.callSessions.get(callId);if(call?.account_id!==accountId)return;if(call.media_requests?.[requestId])call.media_requests[requestId].state='FAILED';if(call.media_exchange?.epoch===epoch)call.media_exchange.generating=false;});throw error;
  }
 }
 return {generate};
}
function commitPlayedRoomMedia(store,request,deps){
 const call=store.callSessions.get(request.callId),exchange=call?.media_exchange;
 if(!exchange||exchange.epoch!==request.expectedEpoch||exchange.turn_id!==request.turnId)return null;
 const current=call.current;if(!current||current.played_seq!==current.sent_seq||!current.sent_seq)return null;
 const message=engine.commitRoomCallHeardInStore(store,{...request,deps});
 exchange.index++;exchange.turn_id=null;
 return {message,next_speaker_pending:exchange.index<exchange.speakers.length};
}
module.exports={decodeRoomAudio,createRoomCallMediaCoordinator,commitPlayedRoomMedia};
