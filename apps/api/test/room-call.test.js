'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const room = require('../src/domain/room-call');
const { createCall } = require('../src/domain/call-session');
function fixture() {
 const store = { next:()=>require('node:crypto').randomUUID(),callSessions:new Map(),callTurns:new Map(),accounts:new Map([['a',{account_status:'OPEN',revocation_epoch:0}]]),characters:new Map(['b','c'].map(id=>[id,{account_id:'a',status:'ACTIVE',version:1}])),companionRooms:new Map([['r',{account_id:'a',state:'ACTIVE',participant_ids:['b','c']}]]) };
 const options={accountId:'a',roomId:'r',voices:[{speaker_id:'b',voice_id:'vb'},{speaker_id:'c',voice_id:'vc'}],now:0};
 const call=room.createRoomCall(store,options);const request={accountId:'a',callId:call.call_id,now:1};return {store,options,request,call};
}
function speaker(f,id='b') { const turn=room.beginRoomSpeaker(f.store,{...f.request,speakerId:id});return {...f.request,turnId:turn.turn_id,epoch:turn.epoch,speakerId:id}; }
function segment(f,r,n=1){return room.queueRoomSegment(f.store,{...r,segmentSeq:n,text:`part${n}`,seconds:1});}
test('room and single calls share the existing account slot in both directions',()=>{
 const f=fixture();assert.throws(()=>createCall(f.store,{accountId:'a',conversationId:'v',characterId:'b'}),/已有进行中的通话/);
 room.closeRoomCall(f.store,f.request);createCall(f.store,{accountId:'a',conversationId:'v',characterId:'b'});assert.throws(()=>room.createRoomCall(f.store,f.options),/CALL_ALREADY_ACTIVE/);
});
test('archiving any participant immediately releases the room call slot and clears queued audio',()=>{
 const f=fixture(),r=speaker(f);segment(f,r);
 Object.assign(f.store.companionRooms.get('r'),{room_id:'r',epoch:1,version:1});
 f.store.companionRoomTurns=new Map();
 require('../src/domain/character-lifecycle').changeCharacterState(f.store,'a','b','archive',1);
 const call=f.store.callSessions.get(f.call.call_id);
 assert.equal(call.state,'ENDED');assert.equal(call.current,null);assert.equal(call.epoch,2);
 assert.throws(()=>segment(f,r),/ENDED/);
 createCall(f.store,{accountId:'a',conversationId:'v',characterId:'c'});
});
test('only current speaker may enqueue bounded ordered segments; next speaker waits for played receipt',()=>{
 const f=fixture(),r=speaker(f);segment(f,r);segment(f,r,2);segment(f,r,3);
 assert.throws(()=>segment(f,r,4),/BACKPRESSURE/);assert.throws(()=>speaker(f,'c'),/BUSY/);
 assert.throws(()=>room.acknowledgeRoomPlayed(f.store,{...r,speakerId:'c',segmentSeq:1}),/STALE/);
 assert.throws(()=>room.acknowledgeRoomPlayed(f.store,{...r,segmentSeq:4}),/INVALID/);
 assert.throws(()=>room.finishRoomSpeaker(f.store,r),/UNCONFIRMED/);
 room.acknowledgeRoomPlayed(f.store,{...r,segmentSeq:3});room.acknowledgeRoomPlayed(f.store,{...r,segmentSeq:3});
 assert.equal(f.store.callSessions.get(f.call.call_id).played_seconds,3);
 assert.throws(()=>room.acknowledgeRoomPlayed(f.store,{...r,segmentSeq:2}),/INVALID/);
 assert.equal(room.finishRoomSpeaker(f.store,r).confirmed.length,3);assert.equal(speaker(f,'c').speakerId,'c');
});
test('interrupt preserves only heard text, clears queue and fences late audio until explicit resume',()=>{
 const f=fixture(),r=speaker(f);segment(f,r);segment(f,r,2);room.acknowledgeRoomPlayed(f.store,{...r,segmentSeq:1});
 const interrupted=room.interruptRoomCall(f.store,f.request);assert.equal(interrupted.confirmed.length,1);assert.throws(()=>segment(f,r,3),/STALE/);assert.throws(()=>speaker(f),/BUSY/);
 room.resumeRoomCall(f.store,{...f.request,epoch:interrupted.epoch});assert.equal(speaker(f).epoch,2);
});
test('frozen voice snapshot does not change; absent acknowledgement pauses instead of inventing playback',()=>{
 const f=fixture();f.options.voices[0].voice_id='other';const r=speaker(f);assert.equal(segment(f,r).voice_id,'vb');
 const paused=room.pauseUnconfirmedPlayback(f.store,{...f.request,now:6001});assert.equal(paused.confirmed.length,0);assert.equal(f.store.callSessions.get(f.call.call_id).playback_state,'PAUSED');
});
test('disconnect, lease expiry and revoked accounts release slot and reject output',()=>{
 for(const mode of ['disconnect','expiry','revoke']){const f=fixture(),r=speaker(f);if(mode==='disconnect')room.closeRoomCall(f.store,{...f.request,reason:'DISCONNECTED'});if(mode==='expiry')room.expireRoomCalls(f.store,30001);if(mode==='revoke')f.store.accounts.get('a').revocation_epoch++;assert.throws(()=>segment(f,r),/ENDED|REVOKED/);assert.equal(f.store.callSessions.get(f.call.call_id).state,'ENDED');}
});
test('ninety-second audio is not timed out after five seconds while lease is renewed',()=>{const f=fixture(),r=speaker(f);room.queueRoomSegment(f.store,{...r,segmentSeq:1,text:'long',seconds:90});assert.equal(room.pauseUnconfirmedPlayback(f.store,{...f.request,now:5002}),null);room.renewRoomCallLease(f.store,{...f.request,now:25000});room.renewRoomCallLease(f.store,{...f.request,now:50000});room.renewRoomCallLease(f.store,{...f.request,now:75000});assert.equal(room.pauseUnconfirmedPlayback(f.store,{...f.request,now:95000}),null);assert.ok(room.pauseUnconfirmedPlayback(f.store,{...f.request,now:95001}));});
test('queue duration stays bounded and append or duplicate acknowledgements cannot extend head deadline',()=>{const f=fixture(),r=speaker(f);room.queueRoomSegment(f.store,{...r,segmentSeq:1,text:'one',seconds:30});room.queueRoomSegment(f.store,{...r,segmentSeq:2,text:'two',seconds:30,now:1000});room.queueRoomSegment(f.store,{...r,segmentSeq:3,text:'three',seconds:30,now:2000});const call=f.store.callSessions.get(f.call.call_id);assert.equal(call.current.ack_deadline,35001);room.renewRoomCallLease(f.store,{...f.request,now:25000});room.acknowledgeRoomPlayed(f.store,{...r,segmentSeq:1,now:30001});assert.equal(call.current.ack_deadline,65001);room.acknowledgeRoomPlayed(f.store,{...r,segmentSeq:1,now:31000});assert.equal(call.current.ack_deadline,65001);const g=fixture(),q=speaker(g);room.queueRoomSegment(g.store,{...q,segmentSeq:1,text:'one',seconds:60});assert.throws(()=>room.queueRoomSegment(g.store,{...q,segmentSeq:2,text:'too much',seconds:31}),/BACKPRESSURE/);assert.equal(g.store.callSessions.get(g.call.call_id).current.sent_seq,1);});
