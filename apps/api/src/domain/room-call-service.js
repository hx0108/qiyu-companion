'use strict';
const {createHash}=require('node:crypto');
const calls=require('./room-call');
const {evaluateAccess}=require('./access-policy');
function fault(code,status=409){return Object.assign(new Error(code),{code,status});}
function getOwned(store,accountId,callId){const call=store.callSessions.get(callId);if(!call||call.account_id!==accountId||call.kind!=='ROOM')throw fault('CALL_NOT_FOUND',404);return call;}
function authorize(store,accountId,action){const a=store.accounts.get(accountId);const decision=evaluateAccess(a,action,{noticeDisplayed:Boolean(store.noticeFor(accountId)?.displayed_at)});if(!decision.allowed)throw fault(decision.code,decision.status);}
function publicRoomCall(call){return structuredClone({call_id:call.call_id,room_id:call.room_id,kind:'ROOM',state:call.state,playback_state:call.playback_state,epoch:call.epoch,lease_until:call.lease_until,started_at:call.started_at,ended_at:call.ended_at,end_reason:call.end_reason,members:call.members,current:call.current,played_seconds:call.played_seconds});}
function reviewedVoice(voiceResolver,accountId,characterId,snapshot={},scopedStore=null){
 if(typeof voiceResolver!=='function')throw fault('ROOM_VOICE_UNAVAILABLE',503);
 const voice=voiceResolver({accountId,characterId,...snapshot,scopedStore});
 if(!voice||typeof voice.then==='function'||voice.review_status!=='APPROVED'||voice.authorized!==true||typeof voice.voice_id!=='string'||!voice.voice_id.trim()||!['string','number'].includes(typeof voice.authorization_version)||String(voice.authorization_version).trim()===''||(typeof voice.authorization_version==='number'&&(!Number.isSafeInteger(voice.authorization_version)||voice.authorization_version<1)))throw fault('ROOM_VOICE_NOT_AUTHORIZED',403);
 return {speaker_id:characterId,voice_id:voice.voice_id,authorization_version:voice.authorization_version};
}
// No supplier default and no audio billing in control operations. Media turns must
// use the existing media entitlement / account token services in their own runner.
function createRoomCallService({store,voiceResolver,providers={},clock=Date.now,onPlayed=null}={}){
 if(!store)throw new TypeError('store required');
 const transaction=(request,operation)=>store.withAccountTransaction?store.withAccountTransaction(request.accountId,operation,{lockMemory:true,roomScope:request.roomId?{roomId:request.roomId}:null,roomCallScope:request.callId?{callId:request.callId}:null}):operation(store);
 async function run(method,request){
  const outcome=await transaction(request,scoped=>{
   try{
    const {accountId,callId,roomId}=request,now=clock();
    authorize(scoped,accountId,['get','end'].includes(method)?'DATA_RIGHTS':'VOICE_CALL');
    if('voice_id' in request||'voices' in request||'voiceId' in request)throw fault('VOICE_SNAPSHOT_SERVER_ONLY',400);
    const call=method==='create'?null:getOwned(scoped,accountId,callId);
    if(method==='get'){calls.expireRoomCalls(scoped,now);if(call.state==='ACTIVE')calls.pauseUnconfirmedPlayback(scoped,{accountId,callId,now});return {value:publicRoomCall(call)};}
    if(typeof request.idempotencyKey!=='string'||!request.idempotencyKey||request.idempotencyKey.length>128)throw fault('IDEMPOTENCY_KEY_REQUIRED',400);
    const path=`/internal/room-calls/${callId||roomId}/${method}`,key=scoped.idempotencyKey(accountId,'POST',path,request.idempotencyKey);
    const fingerprint=createHash('sha256').update(JSON.stringify({...request,idempotencyKey:undefined})).digest('hex');
    const replay=scoped.idempotency.get(key);if(replay){if(replay.bodyHash!==fingerprint)throw fault('IDEMPOTENCY_CONFLICT');return {value:structuredClone(replay.result.body)};}
    if(method!=='create'&&method!=='end'&&(!Number.isInteger(request.expectedEpoch)||request.expectedEpoch!==call.epoch))throw fault('CALL_SEGMENT_STALE');
    // Revalidate server authorization without ever accepting a client-selected voice.
    if(call&&method!=='end'){
     let invalid=false;
     try{invalid=call.members.some(member=>{const current=reviewedVoice(voiceResolver,accountId,member.speaker_id,{voiceId:member.voice_id,authorizationVersion:member.authorization_version},scoped);return current.voice_id!==member.voice_id||current.authorization_version!==member.authorization_version;});}catch{invalid=true;}
     if(invalid){calls.closeRoomCall(scoped,{accountId,callId,now,reason:'DISCONNECTED'});throw fault('ROOM_VOICE_AUTHORIZATION_CHANGED',403);}
    }
    let result;
    if(method==='create'){
     calls.expireRoomCalls(scoped,now);
     const room=scoped.companionRooms.get(roomId);if(!room||room.account_id!==accountId)throw fault('RESOURCE_NOT_FOUND',404);
     const voices=room.participant_ids.map(id=>reviewedVoice(voiceResolver,accountId,id,{},scoped));
     const made=calls.createRoomCall(scoped,{accountId,roomId,voices,now});
     const stored=scoped.callSessions.get(made.call_id);stored.members=stored.members.map(member=>({...member,authorization_version:voices.find(v=>v.speaker_id===member.speaker_id).authorization_version}));result=publicRoomCall(stored);
    }else if(method==='end')result=call.state==='ENDED'?publicRoomCall(call):publicRoomCall(calls.closeRoomCall(scoped,{accountId,callId,now,reason:request.reason}));
    else{
     const command={...request,epoch:request.expectedEpoch,now};
     if(method==='interrupt'){const value=calls.interruptRoomCall(scoped,command);result={...value,call:publicRoomCall(call)};}
     else if(method==='resume')result=publicRoomCall(calls.resumeRoomCall(scoped,command));
     else if(method==='played'){
      const acknowledgement=calls.acknowledgeRoomPlayed(scoped,command);
      const heard=onPlayed?onPlayed(scoped,request):null;
      result={...acknowledgement,...(heard||{}),call:publicRoomCall(call)};
     }
     else if(method==='lease'){calls.pauseUnconfirmedPlayback(scoped,command);result=publicRoomCall(calls.renewRoomCallLease(scoped,command));}
     else throw fault('ACTION_INVALID',400);
    }
    scoped.idempotency.set(key,{bodyHash:fingerprint,result:{status:200,body:structuredClone(result)}});return {value:result};
   }catch(error){if(typeof error.code==='string'&&/^[A-Z][A-Z_]+$/.test(error.code))return {error};throw error;}
  });
  if(outcome.error)throw outcome.error;return outcome.value;
 }
 return Object.fromEntries([...['create','get','interrupt','resume','played','end','lease'].map(method=>[method,request=>run(method,request)]),['capabilities',Object.freeze({generation:typeof providers.generator==='function',asr:typeof providers.asr==='function',tts:typeof providers.tts==='function',media_connected:false})]]);
}
module.exports={createRoomCallService,publicRoomCall};
