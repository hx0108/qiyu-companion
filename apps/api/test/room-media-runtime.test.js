'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {createRoomMediaRuntime,createEmailRoomMediaRuntime}=require('../src/providers/room-media-runtime');
test('email rooms send the exact numeric Tencent preset and decode the returned MP3',async()=>{
 const {spawnSync}=require('node:child_process');
 const clip=spawnSync('ffmpeg',['-v','error','-f','lavfi','-i','sine=frequency=440:duration=0.25','-f','mp3','pipe:1'],{windowsHide:true,maxBuffer:1024*1024});
 assert.equal(clip.status,0);
 const requested=[];
 const env={TENCENT_SECRET_ID:'fixture',TENCENT_SECRET_KEY:'fixture',TENCENT_REGION:'ap-guangzhou'};
 const options={roomProvider:{generator:async()=>({text:'synthetic'})},textModerator:async()=>({decision:'PASS'}),
  fetchImpl:async(url,init)=>{
   assert.equal(new URL(url).host,'tts.tencentcloudapi.com');
   requested.push(JSON.parse(init.body).VoiceType);
   return Response.json({Response:{RequestId:'synthetic',Audio:clip.stdout.toString('base64')}});
  }};
 assert.equal(createEmailRoomMediaRuntime(env,options),null);
 const {roomMediaProviders}=createEmailRoomMediaRuntime({...env,QIYU_ROOM_CALLS:'enabled'},options);
 for (const id of ['402000','402001','402002']) {
  const result=await roomMediaProviders.ttsGenerator({voice_id:id,text:'测试',sessionId:'fixture'});
  assert.equal(result.asset.mimeType,'audio/mpeg');
  assert.ok(result.duration_seconds>=0.2 && result.duration_seconds<0.4);
 }
 await assert.rejects(roomMediaProviders.ttsGenerator({voice_id:'other',text:'测试'}),/ROOM_VOICE_PROVIDER_MAPPING_MISSING/);
 assert.deepEqual(requested,[402000,402001,402002]);
});
test('room media opt-in requires scoped real dependencies and strict voice selection',async()=>{
 assert.equal(createRoomMediaRuntime({NODE_ENV:'production',QIYU_ROOM_MEDIA_ENABLED:'true'}),null);
 assert.throws(()=>createRoomMediaRuntime({NODE_ENV:'development',QIYU_ROOM_MEDIA_ENABLED:'true'}),/ROOM_MEDIA_CONFIGURATION_INCOMPLETE/);
 const tts=async()=>({asset:{bytes:Buffer.from('audio'),mimeType:'audio/mpeg'}});tts.voiceProfileFor=g=>({voice_id:g,rights_review_state:'APPROVED',authorization_record_id:'a',rights_review_id:'r'});
 const runtime=createRoomMediaRuntime({NODE_ENV:'development',QIYU_ROOM_MEDIA_ENABLED:'true',QIYU_PERSISTENCE:'postgres'},{ttsGenerator:tts,asrTranscriber:async()=>{},roomProvider:{generator:async()=>{}},textModerator:async()=>({decision:'PASS'}),probe:async()=>1});
 assert.equal((await runtime.roomMediaProviders.ttsGenerator({voice_id:'male'})).duration_seconds,1);
 await assert.rejects(runtime.roomMediaProviders.ttsGenerator({voice_id:'unknown'}),/ROOM_VOICE_PROVIDER_MAPPING_MISSING/);
 assert.equal(runtime.roomVoiceResolver({scopedStore:{characterVoiceBindings:new Map()},accountId:'a',characterId:'x'}),null);
});
test('development preset-only runtime enforces catalogue and existing approvals',async()=>{
 const tts=async()=>({asset:{bytes:Buffer.from('audio'),mimeType:'audio/mpeg'}});
 tts.voiceProfileFor=g=>({voice_id:g==='male'?'402002':'402000',rights_review_state:'APPROVED',authorization_record_id:'a',rights_review_id:'r'});
 const env={NODE_ENV:'development',QIYU_ROOM_MEDIA_ENABLED:'true',QIYU_PERSISTENCE:'postgres',QIYU_ROOM_TENCENT_PRESET_CATALOG_ONLY:'true'};
 const deps={ttsGenerator:tts,asrTranscriber:async()=>{},roomProvider:{generator:async()=>{}},textModerator:async()=>({decision:'PASS'}),probe:async()=>1};
 const runtime=createRoomMediaRuntime(env,deps);
 assert.equal((await runtime.roomMediaProviders.ttsGenerator({voice_id:'402002'})).duration_seconds,1);
 await assert.rejects(runtime.roomMediaProviders.ttsGenerator({voice_id:'402001'}),/ROOM_VOICE_PROVIDER_MAPPING_MISSING/);
 tts.voiceProfileFor=()=>({voice_id:'custom',rights_review_state:'APPROVED',authorization_record_id:'a',rights_review_id:'r'});
 assert.throws(()=>createRoomMediaRuntime(env,deps),/ROOM_TTS_PRESET_NOT_IN_CATALOG/);
});
