'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {createRoomTtsVoiceDispatch}=require('../src/providers/room-tts-voice-dispatch');
test('authorized voice mapping selects exact configured profile and rejects unknown IDs',async()=>{
 const calls=[];const g=async x=>{calls.push(x);return 'audio';};
 g.voiceProfileFor=gender=>({voice_id:gender==='male'?'voice-m':'voice-f',rights_review_state:'APPROVED',authorization_record_id:'a',rights_review_id:'r'});
 const tts=createRoomTtsVoiceDispatch(g);await tts({voice_id:'voice-m',text:'hello'});assert.equal(calls[0].gender,'male');
 await assert.rejects(tts({voice_id:'unknown'}),{code:'ROOM_VOICE_PROVIDER_MAPPING_MISSING'});assert.equal(calls.length,1);
});
test('preset catalogue option limits approved profiles without granting approval',async()=>{
 const g=async x=>x.gender;
 g.voiceProfileFor=gender=>({voice_id:gender==='male'?'402002':'402000',rights_review_state:'APPROVED',authorization_record_id:'a',rights_review_id:'r'});
 const tts=createRoomTtsVoiceDispatch(g,{presetCatalogOnly:true});
 assert.equal(await tts({voice_id:'402002'}),'male');
 await assert.rejects(tts({voice_id:'402001'}),{code:'ROOM_VOICE_PROVIDER_MAPPING_MISSING'});
 g.voiceProfileFor=()=>({voice_id:'402000',rights_review_state:'PENDING',authorization_record_id:'a',rights_review_id:'r'});
 assert.throws(()=>createRoomTtsVoiceDispatch(g,{presetCatalogOnly:true}),/ROOM_TTS_PROFILE_REQUIRED/);
 g.voiceProfileFor=()=>({voice_id:'custom',rights_review_state:'APPROVED',authorization_record_id:'a',rights_review_id:'r'});
 assert.throws(()=>createRoomTtsVoiceDispatch(g,{presetCatalogOnly:true}),/ROOM_TTS_PRESET_NOT_IN_CATALOG/);
});
test('three explicitly reviewed profiles dispatch exact ID and reject unknown IDs',async()=>{
 const calls=[];const profile=id=>({voice_id:id,rights_review_state:'APPROVED',authorization_record_id:'a',rights_review_id:'r'});
 const g=async()=>{throw Error('unexpected gender dispatch');};g.voiceProfileFor=x=>profile(x==='male'?'v2':'v1');
 g.voiceProfiles=()=>[profile('v1'),profile('v2'),profile('v3')];g.synthesizeByVoiceId=async x=>{calls.push(x.voice_id);return 'ok';};
 const tts=createRoomTtsVoiceDispatch(g);assert.equal(await tts({voice_id:'v3'}),'ok');assert.deepEqual(calls,['v3']);
 assert.throws(()=>tts({voice_id:'v4'}),/ROOM_VOICE_PROVIDER_MAPPING_MISSING/);
 g.voiceProfiles=()=>[profile('v1'),{...profile('v3'),rights_review_state:'PENDING'}];assert.throws(()=>createRoomTtsVoiceDispatch(g),/ROOM_TTS_PROFILE_REQUIRED/);
});
