'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{Pool}=require('pg');
const {PostgresStore}=require('../src/persistence/postgres-store');
const {createRoom}=require('../src/domain/room-service');
const {beginRoomSpeaker,queueRoomSegment}=require('../src/domain/room-call');
const {createRoomCallService}=require('../src/domain/room-call-service');
const url=process.env.QIYU_ROOMS_PG_URL;
test('room-call service PG control protocol, frozen voice authorization, expiry and account isolation',{skip:!url&&'dedicated PG required'},async()=>{
 const parsed=new URL(url);assert.equal(parsed.hostname,'127.0.0.1');assert.equal(parsed.pathname,'/qiyu_activities_test_rooms');
 const pool=new Pool({connectionString:url}),store=new PostgresStore({pool}),accountId=randomUUID(),ids=[randomUUID(),randomUUID()],other=randomUUID();
 try{
 await pool.query("INSERT INTO accounts(account_id,age_status) VALUES($1,'AGE_PASS'),($2,'AGE_PASS')",[accountId,other]);await pool.query('INSERT INTO account_interaction_controls(account_id) VALUES($1),($2)',[accountId,other]);await pool.query("INSERT INTO required_notices(account_id,type,notice_version,displayed_at) VALUES($1,'AI_IDENTITY','test',now()),($2,'AI_IDENTITY','test',now())",[accountId,other]);
 for(const id of ids)await pool.query('INSERT INTO characters(character_id,account_id) VALUES($1,$2)',[id,accountId]);
 const room=await store.withAccountTransaction(accountId,s=>createRoom(s,{accountId,characterIds:ids}),{lockMemory:true});
 let now=Date.now(),preference='voice-old',revoked=false;const checks=[];
 const voiceResolver=input=>{checks.push(input);return {voice_id:input.voiceId||preference,authorization_version:input.authorizationVersion||'review-1',review_status:'APPROVED',authorized:!revoked};};
 const service=createRoomCallService({store,voiceResolver,clock:()=>now});
 await assert.rejects(service.create({accountId,roomId:room.room_id,idempotencyKey:'spoof',voices:[]}),{code:'VOICE_SNAPSHOT_SERVER_ONLY'});
 const options={accountId,roomId:room.room_id,idempotencyKey:'create'};const call=await service.create(options);assert.equal(call.members[0].authorization_version,'review-1');assert.deepEqual(await service.create(options),call);
 assert.equal((await service.get({accountId,callId:call.call_id})).state,'ACTIVE');await assert.rejects(service.get({accountId:other,callId:call.call_id}),{code:'CALL_NOT_FOUND'});
 preference='voice-new';const renewed=await service.lease({accountId,callId:call.call_id,expectedEpoch:1,idempotencyKey:'renew'});assert.equal(renewed.members[0].voice_id,'voice-old');assert.ok(checks.some(c=>c.voiceId==='voice-old'&&c.authorizationVersion==='review-1'));
 const speaker=await store.withAccountTransaction(accountId,s=>{const turn=beginRoomSpeaker(s,{accountId,callId:call.call_id,speakerId:ids[0],now});queueRoomSegment(s,{accountId,callId:call.call_id,turnId:turn.turn_id,speakerId:ids[0],epoch:turn.epoch,segmentSeq:1,text:'synthetic subtitle',seconds:1,now});return turn;},{lockMemory:true,roomCallScope:{callId:call.call_id}});
 const ack={accountId,callId:call.call_id,expectedEpoch:1,turnId:speaker.turn_id,speakerId:ids[0],segmentSeq:1,idempotencyKey:'played'};const played=await service.played(ack);assert.equal(played.played_seq,1);assert.equal(played.call.played_seconds,1);assert.deepEqual(await service.played(ack),played);
 const interrupted=await service.interrupt({accountId,callId:call.call_id,expectedEpoch:1,idempotencyKey:'interrupt'});assert.equal(interrupted.epoch,2);await assert.rejects(service.resume({accountId,callId:call.call_id,expectedEpoch:1,idempotencyKey:'stale'}),{code:'CALL_SEGMENT_STALE'});
 assert.equal((await service.resume({accountId,callId:call.call_id,expectedEpoch:2,idempotencyKey:'resume'})).playback_state,'READY');
 revoked=true;await assert.rejects(service.lease({accountId,callId:call.call_id,expectedEpoch:2,idempotencyKey:'revoked'}),{code:'ROOM_VOICE_AUTHORIZATION_CHANGED'});assert.equal((await pool.query('SELECT state FROM call_sessions WHERE call_id=$1',[call.call_id])).rows[0].state,'ENDED');
 assert.equal((await service.end({accountId,callId:call.call_id,idempotencyKey:'ended'})).state,'ENDED');
 revoked=false;const second=await service.create({accountId,roomId:room.room_id,idempotencyKey:'newcall'});assert.equal(second.members[0].voice_id,'voice-new');now+=31000;
 await assert.rejects(service.lease({accountId,callId:second.call_id,expectedEpoch:1,idempotencyKey:'expired'}),{code:'CALL_LEASE_EXPIRED'});assert.equal((await pool.query('SELECT state FROM call_sessions WHERE call_id=$1',[second.call_id])).rows[0].state,'ENDED');
 assert.deepEqual(service.capabilities,{generation:false,asr:false,tts:false,media_connected:false});
 }finally{await pool.end();}
});
