// Transport-independent playback boundary. A host must supply authenticated
// requests and server-created audio sources; no connection is opened by default.
export class RoomCallPlayback {
  constructor({ callId, epoch, makeAudio, acknowledge, interrupt, close, onState = () => {} }) {
    Object.assign(this, { callId, epoch, makeAudio, acknowledge, interrupt, close, onState });
    this.queue = [];
    this.active = null;
    this.identity = null;
    this.retiredIdentities = new Set();
    this.lastQueued = 0;
    this.lastPlayed = 0;
    this.generation = 0;
    this.closed = false;
    this.paused = false;
    this.needsEpochAdvance = false;
    this.tracks = new Set();
  }
  attachMicrophone(stream) {
    if (this.closed) { for (const track of stream.getTracks()) track.stop(); return; }
    for (const track of stream.getTracks()) this.tracks.add(track);
  }
  enqueue(segment) {
    if (this.closed || this.paused || segment.call_id !== this.callId || segment.epoch !== this.epoch) return false;
    const identity = `${segment.turn_id}:${segment.speaker_id}`;
    if (!segment.turn_id || !segment.speaker_id || !Number.isInteger(segment.segment_seq)) return false;
    if (this.identity !== identity) {
      if (this.retiredIdentities.has(identity)) return false;
      if (this.active || this.queue.length || segment.segment_seq !== 1) return false;
      if (this.identity) this.retiredIdentities.add(this.identity);
      this.identity = identity; this.lastQueued = 0; this.lastPlayed = 0;
    }
    if (segment.segment_seq !== this.lastQueued + 1 || this.queue.length + Number(Boolean(this.active)) >= 3) return false;
    this.lastQueued = segment.segment_seq;
    this.queue.push({ ...segment });
    this.pump();
    return true;
  }
  pump() {
    if (this.closed || this.paused || this.active || !this.queue.length) return;
    const segment = this.queue.shift(), generation = this.generation;
    let audio;
    try { audio = this.makeAudio(segment); } catch { this.pause('AUDIO_UNAVAILABLE'); return; }
    this.active = { segment, audio };
    audio.onended = async () => {
      if (generation !== this.generation || this.closed || this.active?.audio !== audio) return;
      if (this.active.confirming) return;
      this.active.confirming = true;
      try {
        // Delivery and play() resolution do not count as played. Only ended does.
        await this.acknowledge({ call_id: this.callId, turn_id: segment.turn_id, epoch: this.epoch,
          speaker_id: segment.speaker_id, segment_seq: segment.segment_seq });
        if (generation !== this.generation || this.closed || this.active?.audio !== audio) return;
        this.lastPlayed = segment.segment_seq;
        audio.onended = null; audio.onerror = null;
        this.active = null;
        this.onState({ state: 'PLAYED', speaker_id: segment.speaker_id, segment_seq: this.lastPlayed });
        this.pump();
      } catch { if (generation === this.generation) this.pause('PLAYBACK_CONFIRMATION_FAILED'); }
    };
    audio.onerror = () => { if (generation === this.generation) this.pause('AUDIO_FAILED'); };
    Promise.resolve().then(() => {
      if (generation !== this.generation || this.closed) return;
      return audio.play();
    }).catch(error => {
      if(generation!==this.generation||this.active?.audio!==audio)return;
      if(error?.name==='NotAllowedError'){
        this.active.waitingForTap=true;
        this.onState({state:'WAITING_PLAY',speaker_id:segment.speaker_id});
      }else this.pause('PLAYBACK_BLOCKED');
    });
    this.onState({ state: 'PLAYING', speaker_id: segment.speaker_id });
  }
  async playAfterTap(){
    const active=this.active;
    if(!active?.waitingForTap||this.closed||this.paused)return;
    active.waitingForTap=false;
    try{
      await active.audio.play();
      if(this.active===active)this.onState({state:'PLAYING',speaker_id:active.segment.speaker_id});
    }catch(error){
      if(this.active!==active)return;
      if(error.name==='NotAllowedError'){active.waitingForTap=true;this.onState({state:'WAITING_PLAY',speaker_id:active.segment.speaker_id});}
      else this.pause('AUDIO_FAILED');
    }
  }
  pause(reason) {
    this.generation++;
    this.paused = true;
    this.needsEpochAdvance = true;
    this.queue = [];
    if (this.active) {
      const audio = this.active.audio;
      this.active = null;
      audio.onended = null; audio.onerror = null;
      audio.pause();
    }
    this.onState({ state: 'PAUSED', reason });
  }
  async interruptPlayback() {
    if (this.closed) return;
    this.pause('USER_INTERRUPTED');
    const generation = this.generation;
    const result = await this.interrupt({ call_id: this.callId, epoch: this.epoch });
    if (this.closed || generation !== this.generation) return;
    if (!Number.isInteger(result.epoch) || result.epoch <= this.epoch) throw new Error('CALL_EPOCH_INVALID');
    this.epoch = result.epoch;
    this.retiredIdentities.clear();
    this.needsEpochAdvance = false;
    this.identity = null; this.lastQueued = 0; this.lastPlayed = 0;
  }
  resume({ epoch }) {
    // Host calls this only after a successful explicit server resume response.
    if (this.closed || this.needsEpochAdvance || epoch !== this.epoch) return false;
    this.paused = false; this.onState({ state: 'READY' }); return true;
  }
  async disconnect() {
    if (this.closed) return;
    this.closed = true;
    const failures = [];
    try { this.pause('DISCONNECTED'); } catch (error) { failures.push(error); }
    for (const track of this.tracks) {
      try { track.stop(); } catch (error) { failures.push(error); }
    }
    this.tracks.clear();
    try { await this.close({ call_id: this.callId }); } catch (error) { failures.push(error); }
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, 'CALL_DISCONNECT_FAILED');
  }
}
