'use strict';
const {resolveCharacterVoice}=require('../domain/character-voice-resolver');
const {createRoomTtsVoiceDispatch}=require('./room-tts-voice-dispatch');
const {probeRoomAudioDuration}=require('./room-audio-duration');
const {isKnownTencentPresetVoice}=require('../domain/tencent-preset-voice-catalog');
function createRoomMediaRuntime(env,{asrTranscriber,ttsGenerator,roomProvider,textModerator,probe=probeRoomAudioDuration}={}){
 if(env.NODE_ENV!=='development'||env.QIYU_ROOM_MEDIA_ENABLED!=='true')return null;
 if(env.QIYU_PERSISTENCE!=='postgres'||env.QIYU_TRIAL_AUTH==='invite'||typeof asrTranscriber!=='function'||typeof ttsGenerator!=='function'||typeof roomProvider?.generator!=='function'||typeof textModerator!=='function')throw Error('ROOM_MEDIA_CONFIGURATION_INCOMPLETE');
 const dispatch=createRoomTtsVoiceDispatch(ttsGenerator,{presetCatalogOnly:env.QIYU_ROOM_TENCENT_PRESET_CATALOG_ONLY==='true'});
 return assembleRoomMedia({asrTranscriber,roomProvider,textModerator,dispatch,probe});
}

// Email rooms use the numeric IDs recorded in the reviewed character binding.
// No default voice or gender fallback is permitted when a binding is missing.
function createEmailRoomMediaRuntime(env,{roomProvider,textModerator,fetchImpl}) {
 if(env.QIYU_ROOM_CALLS!=='enabled')return null;
 if(typeof roomProvider?.generator!=='function'||typeof textModerator!=='function')throw Error('ROOM_MEDIA_CONFIGURATION_INCOMPLETE');
 const {TencentTc3Client}=require('./tencent-tc3-client');
 const {TencentTtsAdapter}=require('./tencent-tts-adapter');
 const {createTencentAsrTranscriberFromEnvironment}=require('./tencent-asr-adapter');
 const client=new TencentTc3Client({secretId:env.TENCENT_SECRET_ID,secretKey:env.TENCENT_SECRET_KEY,region:env.TENCENT_REGION,fetchImpl});
 const asrTranscriber=createTencentAsrTranscriberFromEnvironment({...env,QIYU_ASR_PROVIDER:'tencent'},{fetchImpl});
 function dispatch(input) {
   if(!isKnownTencentPresetVoice(input.voice_id))throw Error('ROOM_VOICE_PROVIDER_MAPPING_MISSING');
   return new TencentTtsAdapter({client,voiceType:Number(input.voice_id)}).synthesize(input);
 }
 return assembleRoomMedia({asrTranscriber,roomProvider,textModerator,dispatch,probe:probeRoomAudioDuration});
}

function assembleRoomMedia({asrTranscriber,roomProvider,textModerator,dispatch,probe}){
 return {roomVoiceResolver:resolveCharacterVoice,roomMediaProviders:{asrTranscriber,generator:roomProvider.generator,
  async moderator({accountId,direction,text}){if(!accountId)throw Error('ROOM_MODERATION_ACCOUNT_REQUIRED');const r=await textModerator({accountId,direction,text});if(direction==='INPUT'&&r?.decision==='REVIEW')return {allowed:true,review:{decision:'REVIEW',provider_request_id:r.providerRequestId??null,policy_version:r.policyVersion??null}};return {allowed:r?.decision==='PASS'};},
  async ttsGenerator(input){const r=await dispatch(input);if(r?.asset?.mimeType!=='audio/mpeg'||!Buffer.isBuffer(r.asset.bytes))throw Error('ROOM_AUDIO_OUTPUT_INVALID');return {...r,duration_seconds:await probe(r.asset.bytes,{signal:input.signal})};}
 }};
}
module.exports={createRoomMediaRuntime,createEmailRoomMediaRuntime};
