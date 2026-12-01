'use strict';
// The binding authorizes voice_id separately; dispatch must never substitute a
// different configured Tencent voice when an ID is unknown.
function createRoomTtsVoiceDispatch(generator,{presetCatalogOnly=false}={}){
 if(typeof generator!=='function'||typeof generator.voiceProfileFor!=='function')throw Error('ROOM_TTS_PROFILE_REQUIRED');
 const allowed=new Map();
 for(const gender of ['female','male']){
  const profile=generator.voiceProfileFor(gender);
  if(!profile?.voice_id||profile.rights_review_state!=='APPROVED'||!profile.authorization_record_id||!profile.rights_review_id)throw Error('ROOM_TTS_PROFILE_REQUIRED');
  if(presetCatalogOnly&&!require('../domain/tencent-preset-voice-catalog').isKnownTencentPresetVoice(profile.voice_id))throw Error('ROOM_TTS_PRESET_NOT_IN_CATALOG');
  if(!allowed.has(profile.voice_id))allowed.set(profile.voice_id,gender);
 }
 if(typeof generator.voiceProfiles==='function'&&typeof generator.synthesizeByVoiceId==='function'){
  for(const profile of generator.voiceProfiles()){
   if(!profile?.voice_id||profile.rights_review_state!=='APPROVED'||!profile.authorization_record_id||!profile.rights_review_id)throw Error('ROOM_TTS_PROFILE_REQUIRED');
   const voiceId=profile.voice_id;
   if(presetCatalogOnly&&!require('../domain/tencent-preset-voice-catalog').isKnownTencentPresetVoice(voiceId))throw Error('ROOM_TTS_PRESET_NOT_IN_CATALOG');
   allowed.set(voiceId,null);
  }
  return input=>{if(!allowed.has(input?.voice_id))throw Object.assign(Error('ROOM_VOICE_PROVIDER_MAPPING_MISSING'),{code:'ROOM_VOICE_PROVIDER_MAPPING_MISSING',status:503});return generator.synthesizeByVoiceId(input);};
 }
 return async input=>{
  const gender=allowed.get(input?.voice_id);
  if(!gender)throw Object.assign(Error('ROOM_VOICE_PROVIDER_MAPPING_MISSING'),{code:'ROOM_VOICE_PROVIDER_MAPPING_MISSING',status:503});
  return generator({...input,gender});
 };
}
module.exports={createRoomTtsVoiceDispatch};
