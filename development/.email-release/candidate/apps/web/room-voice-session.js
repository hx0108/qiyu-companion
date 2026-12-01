import { RoomCallTransport } from './room-call-transport.js';
import { createPcmWavRecorder } from './media-input.js';

export async function roomWavBase64(blob) {
  const input=new Uint8Array(await blob.arrayBuffer());
  if(input.length<44)throw new Error('CALL_AUDIO_INVALID');
  const length=Math.min(input.length,44+60*16000*2),bytes=input.slice(0,length),view=new DataView(bytes.buffer);
  if(view.getUint32(24,true)!==16000||view.getUint16(22,true)!==1||view.getUint16(34,true)!==16)throw new Error('CALL_AUDIO_INVALID');
  view.setUint32(4,length-8,true);view.setUint32(40,length-44,true);
  let binary='';for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(binary);
}
export function decodeRoomAudio(audio) {
  if(!['audio/wav','audio/mpeg'].includes(audio?.mime_type)||typeof audio.data_base64!=='string'||audio.data_base64.length>2666668)throw new Error('ROOM_AUDIO_INVALID');
  const bytes=Uint8Array.from(atob(audio.data_base64),c=>c.charCodeAt(0));
  const source=URL.createObjectURL(new Blob([bytes],{type:audio.mime_type}));
  return {source,release:()=>URL.revokeObjectURL(source)};
}
export class RoomVoiceSession {
  constructor({api,uuid,onState,makeTransport=options=>new RoomCallTransport(options),record=createPcmWavRecorder,
    getUserMedia=options=>navigator.mediaDevices.getUserMedia(options),makeAudio=source=>new Audio(source),
    setTimer=(...args)=>globalThis.setTimeout(...args),clearTimer=id=>globalThis.clearTimeout(id)}) {
    Object.assign(this,{record,setTimer,clearTimer,onState});this.closed=false;this.recording=null;this.busy=false;this.revision=0;
    this.transport=makeTransport({api,uuid,getUserMedia,decodeAudio:decodeRoomAudio,makeAudio:segment=>{
      this.onState({state:'PLAYING',speaker_id:segment.speaker_id,text:segment.text});return makeAudio(segment.audio_source);
    },onState:event=>{if(event.state==='ENDED'){this.closed=true;this.revision++;this.discardRecording();}this.onState({...event,next_speaker_pending:Boolean(this.transport?.nextSpeaker)});}});
  }
  async start(roomId){return this.transport.start(roomId,{userInitiated:true});}
  async speak(options={}) {
    if(this.closed||this.busy||this.recording)return;
    this.busy=true;this.turnOptions=options;const revision=++this.revision;
    try {
      if(this.transport.playback?.active||this.transport.nextSpeaker)await this.transport.interrupt();
      if(this.transport.playback?.paused)await this.transport.resume();
      if(this.closed||revision!==this.revision)return;
      const recorder=await this.record(this.transport.stream,{maxDurationSeconds:60});
      if(this.closed||revision!==this.revision){await recorder.stop().catch(()=>{});return;}
      this.recording=recorder;this.onState({state:'RECORDING'});
      this.timer=this.setTimer(()=>{this.finish().catch(error=>this.onState({state:'ERROR',error}));},60000);
    }finally{this.busy=false;}
  }
  async finish() {
    if(this.closed||!this.recording||this.busy)return;
    this.busy=true;const recorder=this.recording,revision=this.revision;this.recording=null;this.clearTimer(this.timer);this.onState({state:'GENERATING'});
    try{const blob=await recorder.stop();if(this.closed||revision!==this.revision)return;
      const data_base64=await roomWavBase64(blob);if(this.closed||revision!==this.revision)return;
      await this.transport.submitAudio({data_base64,...this.turnOptions});
    }catch(error){this.onState({state:'ERROR',error});throw error;}
    finally{this.busy=false;}
  }
  async discardRecording(){this.clearTimer(this.timer);const recorder=this.recording;this.recording=null;if(recorder)await recorder.stop().catch(()=>{});}
  async interrupt(){this.revision++;const interrupted=this.transport.interrupt();await this.discardRecording();return interrupted;}
  async resume(){return this.transport.resume();}
  async next(){return this.transport.continueAudio();}
  async end(){this.closed=true;this.revision++;const ending=this.transport.end();await this.discardRecording();return ending;}
}
