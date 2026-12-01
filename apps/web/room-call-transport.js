import { RoomCallPlayback } from './room-call-client.js';

// No credentials or network work in the constructor. The host owns capability
// checks and invokes start only from its explicit user start control.
export class RoomCallTransport {
  constructor({api,makeAudio,getUserMedia,uuid,decodeAudio,windowTarget=globalThis.window,documentTarget=globalThis.document,
    setTimer=(...args)=>globalThis.setTimeout(...args),clearTimer=id=>globalThis.clearTimeout(id),now=Date.now,onState=()=>{}}) {
    Object.assign(this,{api,makeAudio,getUserMedia,uuid,decodeAudio,windowTarget,documentTarget,setTimer,clearTimer,now,onState});
    this.generation=0;this.call=null;this.playback=null;this.stream=null;this.starting=false;this.ended=true;
    this.audioResources=new Map();this.submission=null;this.nextSpeaker=null;
    this.endKeys=new Map();this.offline=()=>{this.end('OFFLINE').catch(error=>this.onState({state:'ERROR',error}));};
    this.hidden=()=>{if(this.documentTarget?.hidden)this.end('PAGE_HIDDEN').catch(error=>this.onState({state:'ERROR',error}));};
  }
  async start(roomId,{userInitiated=false}={}) {
    if(!userInitiated)throw new Error('EXPLICIT_USER_START_REQUIRED');
    if(this.starting||!this.ended)throw new Error('CALL_ALREADY_STARTED');
    if(this.documentTarget?.hidden)throw new Error('PAGE_HIDDEN');
    const generation=++this.generation;this.submission=null;this.nextSpeaker=null;this.starting=true;this.ended=false;
    this.windowTarget?.addEventListener('offline',this.offline);
    this.documentTarget?.addEventListener('visibilitychange',this.hidden);
    this.onState({state:'STARTING'});
    let stream;
    try {
      stream=await this.getUserMedia({audio:true});
      if(this.ended||generation!==this.generation){this.stopTracks(stream);return null;}
      this.stream=stream;
      const result=await this.api(`/rooms/${encodeURIComponent(roomId)}/calls`,{method:'POST',idempotent:this.uuid(),body:{}});
      const call=result.call??result;
      if(this.ended||generation!==this.generation){await this.endRemote(call.call_id,'LATE_CREATE');return null;}
      this.call=call;
      if(!call.call_id||!Number.isInteger(call.epoch))throw new Error('CALL_RESPONSE_INVALID');
      this.call=call;
      this.playback=new RoomCallPlayback({callId:call.call_id,epoch:call.epoch,makeAudio:this.makeAudio,
        acknowledge:segment=>this.played(segment),interrupt:async({epoch})=>{
          const response=await this.api(`/room-calls/${encodeURIComponent(call.call_id)}/interrupt`,{method:'POST',idempotent:this.uuid(),body:{expected_epoch:epoch}});
          if(!this.ended&&generation===this.generation)this.call=response.call??{...this.call,epoch:response.epoch};
          return response.call??response;
        },close:()=>this.endRemote(call.call_id,'CLIENT_ENDED'),onState:this.onState});
      this.playback.attachMicrophone(stream);this.starting=false;this.scheduleLease();this.onState({state:'READY',call});return call;
    }catch(error){if(generation===this.generation){try{await this.end('START_FAILED');}catch{}this.onState({state:'ERROR',error});}throw error;}
    finally{if(generation===this.generation)this.starting=false;}
  }
  stopTracks(stream){for(const track of stream?.getTracks()??[]){try{track.stop();}catch{}}}
  async endRemote(id,reason){if(!id)return;let command=this.endKeys.get(id);if(!command){command={key:this.uuid(),reason};this.endKeys.set(id,command);}return this.api(`/room-calls/${encodeURIComponent(id)}/end`,{method:'POST',idempotent:command.key,body:{reason:command.reason}});}
  async end(reason='USER_ENDED') {
    if(this.ended)return;this.nextSpeaker=null;this.ended=true;this.generation++;this.starting=false;this.clearTimer(this.leaseTimer);
    this.windowTarget?.removeEventListener('offline',this.offline);this.documentTarget?.removeEventListener('visibilitychange',this.hidden);
    const call=this.call,playback=this.playback;this.call=null;this.playback=null;
    if(!playback)this.stopTracks(this.stream);this.stream=null;this.onState({state:'ENDED',reason});
    if(playback){playback.close=()=>this.endRemote(call.call_id,reason);const closing=playback.disconnect();this.releaseAudio();await closing;}
    else if(call)await this.endRemote(call.call_id,reason);
  }
  async operation(run) {
    if(this.ended||!this.call)throw new Error('CALL_NOT_ACTIVE');
    const generation=this.generation;
    try{const result=await run();return !this.ended&&generation===this.generation?result:null;}
    catch(error){if(generation===this.generation){try{await this.end('TRANSPORT_FAILED');}catch{}}throw error;}
  }
  async synchronizeRemote(call,playback,epoch,playGeneration) {
    if(this.ended||this.playback!==playback||playback.epoch!==epoch||playback.generation!==playGeneration)return null;
    if(call.state==='ENDED'){await this.end('REMOTE_ENDED');return call;}
    if(!Number.isInteger(call.epoch)||call.epoch<epoch)return null;
    if(call.epoch>epoch||call.playback_state==='PAUSED') {
      playback.pause('SERVER_PAUSED');this.releaseAudio();this.nextSpeaker=null;
      playback.epoch=call.epoch;playback.needsEpochAdvance=call.playback_state!=='PAUSED';
      playback.retiredIdentities.clear();playback.identity=null;playback.lastQueued=0;playback.lastPlayed=0;
    }
    this.call=call;this.scheduleLease();return call;
  }
  async get() {return this.operation(async()=>{const playback=this.playback,epoch=playback.epoch,playGeneration=playback.generation,id=this.call.call_id;
    const result=await this.api(`/room-calls/${encodeURIComponent(id)}`);
    return this.synchronizeRemote(result.call??result,playback,epoch,playGeneration);
  });}
  async interrupt(){this.nextSpeaker=null;return this.operation(async()=>{const pending=this.playback.interruptPlayback();this.releaseAudio();await pending;return this.call;});}
  async resume(){return this.operation(async()=>{
    const playback=this.playback,id=this.call.call_id;
    if(playback.active?.waitingForTap){await playback.playAfterTap();return this.call;}
    if(playback.needsEpochAdvance){this.nextSpeaker=null;const pending=playback.interruptPlayback();this.releaseAudio();await pending;}
    if(this.ended||this.playback!==playback)return null;
    const epoch=playback.epoch,result=await this.api(`/room-calls/${encodeURIComponent(id)}/resume`,{method:'POST',idempotent:this.uuid(),body:{expected_epoch:epoch}});
    if(this.ended||this.playback!==playback)return null;const call=result.call??result;
    if(!playback.resume({epoch:call.epoch}))throw new Error('CALL_RESUME_EPOCH_INVALID');this.call=call;this.scheduleLease();return call;
  });}
  async played(segment){return this.operation(async()=>{
    if(segment.call_id!==this.call.call_id||segment.epoch!==this.playback.epoch)throw new Error('PLAYBACK_SCOPE_INVALID');
    const generation=this.generation,playback=this.playback,epoch=playback.epoch;
    const result=await this.api(`/calls/${encodeURIComponent(segment.call_id)}/played`,{method:'POST',idempotent:this.uuid(),body:{expected_epoch:segment.epoch,turn_id:segment.turn_id,speaker_id:segment.speaker_id,segment_seq:segment.segment_seq}});
    if(!this.ended&&this.generation===generation&&this.playback===playback&&playback.epoch===epoch&&!playback.paused){this.nextSpeaker=result.next_speaker_pending===true?{callId:segment.call_id,epoch}:null;this.releaseAudio(`${segment.turn_id}:${segment.segment_seq}`);}
    return result;
  });}
  releaseAudio(key) {
    const keys=key?[key]:[...this.audioResources.keys()];
    for(const id of keys){const resource=this.audioResources.get(id);this.audioResources.delete(id);try{resource?.release?.();}catch{}}
  }
  async submitAudio({data_base64,mime_type='audio/wav',client_turn_id=this.uuid(),mode,mentioned_character_ids}={}) {
    if(mime_type!=='audio/wav'||typeof data_base64!=='string'||data_base64.length<60||data_base64.length>2666668||data_base64.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}$/.test(data_base64)||typeof client_turn_id!=='string'||!client_turn_id||client_turn_id.length>128)throw new Error('CALL_AUDIO_INVALID');
    const byteLength=data_base64.length/4*3-(data_base64.endsWith('==')?2:data_base64.endsWith('=')?1:0);
    if(byteLength<44||byteLength>2000000)throw new Error('CALL_AUDIO_INVALID');
    return this.requestAudio({path:'audio-turns',client_turn_id,audio:{mime_type,data_base64},mode,mentioned_character_ids});
  }
  async continueAudio({client_turn_id=this.uuid()}={}) {
    if(!this.nextSpeaker||this.nextSpeaker.callId!==this.call?.call_id||this.nextSpeaker.epoch!==this.playback?.epoch)throw new Error('NEXT_SPEAKER_NOT_CONFIRMED');
    return this.requestAudio({path:'continue',client_turn_id});
  }
  async requestAudio({path,client_turn_id,audio,mode,mentioned_character_ids}) {
    if(this.ended||!this.call||!this.playback||this.playback.paused)throw new Error('CALL_NOT_READY');
    if(this.playback.active||this.playback.queue.length)throw new Error('AUDIO_PLAYBACK_BUSY');
    if(this.submission)throw new Error('AUDIO_SUBMISSION_IN_PROGRESS');
    if(typeof this.decodeAudio!=='function')throw new Error('AUDIO_ADAPTER_REQUIRED');
    if(typeof client_turn_id!=='string'||!client_turn_id||client_turn_id.length>128)throw new Error('CALL_AUDIO_INVALID');
    this.nextSpeaker=null;
    const playback=this.playback,generation=this.generation,epoch=playback.epoch,callId=this.call.call_id;
    const operation={};this.submission=operation;
    const current=()=>!this.ended&&this.generation===generation&&this.playback===playback&&playback.epoch===epoch&&!playback.paused;
    let resource;
    try {
      const result=await this.api(`/room-calls/${encodeURIComponent(callId)}/${path}`,{method:'POST',idempotent:client_turn_id,body:{expected_epoch:epoch,client_turn_id,...(audio?{audio}:{}),...(mode?{mode,mentioned_character_ids:mentioned_character_ids??[]}:{} )}});
      if(!current())return null;
      const segment=result.segment;
      if(!segment||segment.call_id!==callId||segment.epoch!==epoch||!segment.turn_id||!segment.speaker_id||!Number.isInteger(segment.segment_seq)||!result.audio?.data_base64)throw new Error('ROOM_AUDIO_RESPONSE_INVALID');
      resource=await this.decodeAudio(result.audio);
      if(!current()){resource?.release?.();return null;}
      if(!resource||resource.source===undefined)throw new Error('ROOM_AUDIO_DECODE_FAILED');
      const key=`${segment.turn_id}:${segment.segment_seq}`;
      this.audioResources.set(key,resource);resource=null;
      if(!playback.enqueue({...segment,audio_source:this.audioResources.get(key).source})){this.releaseAudio(key);throw new Error('ROOM_AUDIO_QUEUE_REJECTED');}
      resource=null;return segment;
    }catch(error){
      resource?.release?.();
      if(current()) {
        // Never retry supplier work after an ambiguous response. Explicit resume
        // advances the epoch first, so the host can record a new utterance.
        playback.pause('AUDIO_SUBMISSION_UNCONFIRMED');this.releaseAudio();
        try{const status=await this.api(`/room-calls/${encodeURIComponent(callId)}`);if(!this.ended&&this.generation===generation){this.call=status.call??status;if(this.call.state==='ENDED')await this.end('REMOTE_ENDED');}}
        catch{if(!this.ended&&this.generation===generation){try{await this.end('TRANSPORT_FAILED');}catch{}}}
        if(!this.ended&&this.generation===generation)this.onState({state:'PAUSED',reason:'AUDIO_SUBMISSION_UNCONFIRMED',error});
      }
      throw error;
    }finally{if(this.submission===operation)this.submission=null;}
  }
  enqueue(segment){return this.playback?.enqueue(segment)??false;}
  async lease(){return this.operation(async()=>{
    const playback=this.playback,id=this.call.call_id,epoch=playback.epoch,playGeneration=playback.generation;
    try {const result=await this.api(`/room-calls/${encodeURIComponent(id)}/lease`,{method:'POST',idempotent:this.uuid(),body:{expected_epoch:epoch}});
      return this.synchronizeRemote(result.call??result,playback,epoch,playGeneration);
    }catch(error){if(this.playback!==playback||playback.epoch!==epoch||playback.generation!==playGeneration)return null;throw error;}
  });}
  scheduleLease(){this.clearTimer(this.leaseTimer);if(this.ended||!Number.isFinite(this.call?.lease_until))return;
    const generation=this.generation,delay=Math.max(250,Math.min(10000,Math.floor((this.call.lease_until-this.now())/2)));
    this.leaseTimer=this.setTimer(()=>{if(!this.ended&&generation===this.generation)this.lease().catch(error=>this.onState({state:'ERROR',error}));},delay);
  }
}
