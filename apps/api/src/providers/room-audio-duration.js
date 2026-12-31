'use strict';
const {spawn}=require('node:child_process');
const {CALL_AUDIO_MAX_TURN_BYTES}=require('../domain/call-audio-buffer');
// Decode to fixed-rate PCM in memory; no audio file or caller-controlled path.
async function probeRoomAudioDuration(bytes,{signal}={}){
 if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>CALL_AUDIO_MAX_TURN_BYTES)throw Error('ROOM_AUDIO_PROBE_INVALID');
 if(signal?.aborted)throw Error('ROOM_AUDIO_PROBE_ABORTED');
 return new Promise((resolve,reject)=>{
  const child=spawn('ffmpeg',['-v','error','-f','mp3','-i','pipe:0','-vn','-ac','1','-ar','16000','-f','s16le','pipe:1'],{windowsHide:true,stdio:['pipe','pipe','ignore']});
  let count=0,failed=false,done=false;
  const timer=setTimeout(()=>{failed=true;child.kill();},5000);
  const abort=()=>{failed=true;child.kill();};
  signal?.addEventListener('abort',abort,{once:true});
  const finish=(error,value)=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);error?reject(error):resolve(value);};
  child.on('error',()=>finish(Error('ROOM_AUDIO_PROBE_FAILED')));
  child.stdin.on('error',()=>{failed=true;});
  child.stdout.on('data',chunk=>{count+=chunk.length;if(count>90*32000){failed=true;child.kill();}});
  child.on('close',code=>{const seconds=count/32000;if(signal?.aborted)return finish(Error('ROOM_AUDIO_PROBE_ABORTED'));if(failed||code!==0||!seconds||seconds>90)return finish(Error('ROOM_AUDIO_PROBE_FAILED'));finish(null,seconds);});
  child.stdin.end(bytes);
 });
}
module.exports={probeRoomAudioDuration};
