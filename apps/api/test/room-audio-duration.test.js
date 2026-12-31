'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const {spawnSync}=require('node:child_process');
const {probeRoomAudioDuration}=require('../src/providers/room-audio-duration');
test('probes synthetic MP3 duration and rejects invalid bytes',async()=>{
 const fixture=spawnSync('ffmpeg',['-v','error','-f','lavfi','-i','sine=frequency=440:duration=1','-f','mp3','pipe:1'],{windowsHide:true,maxBuffer:1024*1024});
 assert.equal(fixture.status,0);const seconds=await probeRoomAudioDuration(fixture.stdout);assert.ok(seconds>=0.9&&seconds<1.2);
 await assert.rejects(probeRoomAudioDuration(Buffer.from('invalid')),{message:'ROOM_AUDIO_PROBE_FAILED'});
 const controller=new AbortController();controller.abort();
 await assert.rejects(probeRoomAudioDuration(fixture.stdout,{signal:controller.signal}),{message:'ROOM_AUDIO_PROBE_ABORTED'});
});
