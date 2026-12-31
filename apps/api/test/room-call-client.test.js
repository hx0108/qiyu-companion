'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
async function client(overrides = {}) {
  const code = fs.readFileSync(path.resolve(__dirname, '../../web/room-call-client.js'), 'utf8');
  const { RoomCallPlayback } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
  const audios = [], acks = [], states = [];
  const instance = new RoomCallPlayback({ callId: 'call', epoch: 1, makeAudio: () => {
    const audio = { plays: 0, pauses: 0, play() { this.plays++; }, pause() { this.pauses++; } }; audios.push(audio); return audio;
  }, acknowledge: async event => acks.push(event), interrupt: async () => ({ epoch: 2 }), close: async () => {}, onState: state => states.push(state), ...overrides });
  return { instance, audios, acks, states };
}
const segment = (seq = 1, extra = {}) => ({ call_id: 'call', epoch: 1, turn_id: 'turn', speaker_id: 'a', segment_seq: seq, ...extra });
const tick = () => new Promise(resolve => setImmediate(resolve));
test('room playback serializes audio and confirms only ended segments before advancing', async () => {
  let release;
  const f = await client({ acknowledge: () => new Promise(resolve => { release = resolve; }) });
  assert.equal(f.instance.enqueue(segment()), true); assert.equal(f.instance.enqueue(segment(2)), true);
  await tick(); assert.equal(f.audios.length, 1); assert.equal(f.instance.lastPlayed, 0);
  const ended = f.audios[0].onended(); await tick(); assert.equal(f.audios.length, 1);
  release(); await ended; await tick(); assert.equal(f.audios.length, 2); assert.equal(f.instance.lastPlayed, 1);
  assert.equal(f.instance.enqueue(segment(1, { speaker_id: 'b', turn_id: 'new' })), false);
});
test('interrupt cancels queued audio and late onended callbacks, old epoch never resumes', async () => {
  const f = await client(); f.instance.enqueue(segment()); f.instance.enqueue(segment(2)); await tick();
  const staleEnded = f.audios[0].onended;
  await f.instance.interruptPlayback(); await staleEnded();
  assert.equal(f.acks.length, 0); assert.equal(f.audios[0].pauses, 1); assert.equal(f.instance.queue.length, 0);
  assert.equal(f.instance.enqueue(segment(3)), false); assert.equal(f.instance.resume({ epoch: 1 }), false);
  assert.equal(f.instance.resume({ epoch: 2 }), true);
  assert.equal(f.instance.enqueue(segment(1, { epoch: 2, turn_id: 'next' })), true);
});
test('failed played receipt pauses and requires server epoch reset, never invents played progress', async () => {
  const f = await client({ acknowledge: async () => { throw Error('offline'); } });
  f.instance.enqueue(segment()); f.instance.enqueue(segment(2)); await tick(); await f.audios[0].onended();
  assert.equal(f.instance.lastPlayed, 0); assert.equal(f.instance.queue.length, 0); assert.equal(f.instance.paused, true);
  assert.equal(f.instance.resume({ epoch: 1 }), false); assert.equal(f.audios.length, 1);
});
test('disconnect releases microphone even if server close fails; foreign and oversized queues are rejected', async () => {
  let stopped = 0;
  const f = await client({ close: async () => { throw Error('offline'); } });
  f.instance.attachMicrophone({ getTracks: () => [{ stop() { stopped++; } }] });
  assert.equal(f.instance.enqueue(segment(1, { call_id: 'foreign' })), false);
  for (let i = 1; i <= 3; i++) assert.equal(f.instance.enqueue(segment(i)), true);
  assert.equal(f.instance.enqueue(segment(4)), false);
  await assert.rejects(f.instance.disconnect(), /offline/); assert.equal(stopped, 1); assert.equal(f.instance.closed, true);
});

test('retired turn cannot replay after a newer speaker has completed', async()=>{
 const f=await client();f.instance.enqueue(segment());await tick();await f.audios[0].onended();
 f.instance.enqueue(segment(1,{turn_id:'next',speaker_id:'b'}));await tick();await f.audios[1].onended();
 assert.equal(f.instance.enqueue(segment()),false);
});
test('disconnect releases all resources and calls close even when local pause or a track stop throws',async()=>{
 let closeCount=0,stops=0;const f=await client({close:async()=>{closeCount++;}});
 f.instance.enqueue(segment());await tick();f.audios[0].pause=()=>{throw Error('device pause failed');};
 f.instance.attachMicrophone({getTracks:()=>[{stop(){stops++;throw Error('track failed');}},{stop(){stops++;}}]});
 await assert.rejects(f.instance.disconnect());assert.equal(f.instance.closed,true);assert.equal(stops,2);assert.equal(closeCount,1);assert.equal(f.instance.tracks.size,0);
});

test('interrupt while receipt is pending ignores its late completion and keeps new epoch paused',async()=>{
 let release;const f=await client({acknowledge:()=>new Promise(r=>release=r)});f.instance.enqueue(segment());f.instance.enqueue(segment(2));await tick();const ending=f.audios[0].onended();await tick();await f.instance.interruptPlayback();release();await ending;assert.equal(f.instance.lastPlayed,0);assert.equal(f.instance.epoch,2);assert.equal(f.instance.paused,true);assert.equal(f.audios.length,1);
});

test('manual play after an autoplay denial reuses the segment and confirms it only on ended', async () => {
  let attempts = 0;
  let created = 0;
  const audio = { play() {
    if (++attempts === 1) return Promise.reject(Object.assign(Error('Autoplay'), {name:'NotAllowedError'}));
  }, pause() {} };
  const f = await client({makeAudio() { created++; return audio; }});
  f.instance.enqueue(segment());
  await tick();
  assert.equal(f.states.at(-1).state,'WAITING_PLAY');
  await f.instance.playAfterTap();
  assert.equal(created,1);
  assert.equal(attempts,2);
  assert.equal(f.acks.length,0);
  await audio.onended();
  assert.equal(f.acks.length,1);
  assert.equal(f.states.at(-1).state,'PLAYED');
});
