'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createApp}=require('../src/app');
const {DevelopmentStore}=require('../src/domain/store');
const {createRoom}=require('../src/domain/room-service');
const {beginRoomSpeaker,queueRoomSegment}=require('../src/domain/room-call');
const {randomUUID}=require('node:crypto');
const {MediaEntitlementService}=require('../src/domain/media-entitlement-service');

function wav(){const bytes=Buffer.alloc(32044);bytes.write('RIFF');bytes.writeUInt32LE(bytes.length-8,4);bytes.write('WAVEfmt ',8);bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(1,22);bytes.writeUInt32LE(16000,24);bytes.writeUInt32LE(32000,28);bytes.writeUInt16LE(2,32);bytes.writeUInt16LE(16,34);bytes.write('data',36);bytes.writeUInt32LE(bytes.length-44,40);return bytes;}

test('room voice capability requires the development switch and every explicit media port',async t=>{
 const saved={rooms:process.env.QIYU_ROOMS,calls:process.env.QIYU_ROOM_CALLS};process.env.QIYU_ROOMS='enabled';process.env.QIYU_ROOM_CALLS='enabled';t.after(()=>{for(const [key,value] of [['QIYU_ROOMS',saved.rooms],['QIYU_ROOM_CALLS',saved.calls]]){if(value===undefined)delete process.env[key];else process.env[key]=value;}});
 const ports={asrTranscriber:()=>{},generator:()=>{},moderator:()=>{},ttsGenerator:()=>{}};
 for(const missing of ['all','asrTranscriber','generator','moderator','ttsGenerator','voiceResolver',null]){
  const providers=missing==='all'?{}:{...ports};delete providers[missing];
  const server=createApp({roomMediaProviders:providers,roomVoiceResolver:missing==='voiceResolver'?null:()=>{}});await new Promise(r=>server.listen(0,'127.0.0.1',r));
  try{const result=await fetch(`http://127.0.0.1:${server.address().port}/api/v1/rooms/catalog`,{headers:{authorization:'Bearer dev-alice-token'}});assert.equal(result.status,200);assert.equal((await result.json()).voice_enabled,missing===null);
   if(missing===null){process.env.QIYU_ROOM_CALLS='disabled';const disabled=await fetch(`http://127.0.0.1:${server.address().port}/api/v1/rooms/catalog`,{headers:{authorization:'Bearer dev-alice-token'}});assert.equal((await disabled.json()).voice_enabled,false);}
  }finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
 }
});

test('room call control HTTP gates creation, freezes server voices and fences playback epochs',async t=>{
 const prior=process.env.QIYU_ROOM_CALLS;delete process.env.QIYU_ROOM_CALLS;t.after(()=>{if(prior===undefined)delete process.env.QIYU_ROOM_CALLS;else process.env.QIYU_ROOM_CALLS=prior;});
 const store=new DevelopmentStore(),accountId='acct_dev_alice';const account=store.accounts.get(accountId);account.age_status='AGE_PASS';account.required_notice.displayed_at=new Date().toISOString();
 for(const id of ['a','b'])store.characters.set(id,{character_id:id,account_id:accountId,status:'ACTIVE',version:1,active_persona_version:1,persona_history:[{version:1,state:'STABLE',persona:{personality:'calm'}}]});
 const room=createRoom(store,{accountId,characterIds:['a','b']});
 let revoked=false;
 const server=createApp({store,roomVoiceResolver:({characterId,voiceId})=>({voice_id:voiceId||`synthetic-${characterId}`,authorization_version:'v1',authorized:!revoked,review_status:'APPROVED'})});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();return new Promise(r=>server.close(r));});
 let seq=0;const request=async(path,body,key=`control-${++seq}`,token='dev-alice-token')=>{const r=await fetch(`http://127.0.0.1:${server.address().port}/api/v1${path}`,{method:body?'POST':'GET',headers:{authorization:`Bearer ${token}`,'content-type':'application/json','idempotency-key':key},body:body?JSON.stringify(body):undefined});return{status:r.status,body:await r.json()};};
 assert.equal((await request(`/rooms/${room.room_id}/calls`,{})).status,404);
 process.env.QIYU_ROOM_CALLS='enabled';
 assert.equal((await request(`/rooms/${room.room_id}/calls`,{voices:['unapproved']})).status,400);
 const created=await request(`/rooms/${room.room_id}/calls`,{},'create');assert.equal(created.status,201,JSON.stringify(created));
 const call=created.body.call;assert.equal(created.body.media_connected,false);assert.equal(call.members[0].voice_id,'synthetic-a');
 assert.equal((await request(`/rooms/${room.room_id}/calls`,{},'create')).body.call.call_id,call.call_id);
 assert.equal((await request(`/room-calls/${call.call_id}`,undefined,undefined,'dev-bob-token')).status,404);
 const turn=beginRoomSpeaker(store,{accountId,callId:call.call_id,speakerId:'a'});
 queueRoomSegment(store,{accountId,callId:call.call_id,turnId:turn.turn_id,speakerId:'a',epoch:1,segmentSeq:1,text:'合成声音片段',seconds:1});
 const played=await request(`/calls/${call.call_id}/played`,{expected_epoch:1,turn_id:turn.turn_id,speaker_id:'a',segment_seq:1});assert.equal(played.status,200,JSON.stringify(played));
 const interrupted=await request(`/room-calls/${call.call_id}/interrupt`,{expected_epoch:1});assert.equal(interrupted.body.call.epoch,2);
 assert.equal((await request(`/room-calls/${call.call_id}/resume`,{expected_epoch:1})).status,409);
 assert.equal((await request(`/room-calls/${call.call_id}/resume`,{expected_epoch:2})).status,200);
 revoked=true;
 const rejected=await request(`/room-calls/${call.call_id}/lease`,{expected_epoch:2});assert.equal(rejected.status,403);
 assert.equal(store.callSessions.get(call.call_id).state,'ENDED');
 process.env.QIYU_ROOM_CALLS='disabled';
 assert.equal((await request(`/room-calls/${call.call_id}/end`,{})).status,200);
 assert.equal((await request(`/room-calls/${call.call_id}`)).body.call.state,'ENDED');
});

test('room media HTTP uses one ASR then waits for played commits before the next server-selected speaker',async t=>{
 const prior=process.env.QIYU_ROOM_CALLS;process.env.QIYU_ROOM_CALLS='enabled';t.after(()=>{if(prior===undefined)delete process.env.QIYU_ROOM_CALLS;else process.env.QIYU_ROOM_CALLS=prior;});
 const store=new DevelopmentStore(),accountId='acct_dev_alice',account=store.accounts.get(accountId);account.age_status='AGE_PASS';account.required_notice.displayed_at=new Date().toISOString();
 for(const id of ['a','b'])store.characters.set(id,{character_id:id,account_id:accountId,status:'ACTIVE',version:1,active_persona_version:1,persona_history:[{version:1,state:'STABLE',persona:{personality:'calm'}}]});
 const room=createRoom(store,{accountId,characterIds:['a','b']});
 const subscription={subscription_id:'synthetic-room',account_id:accountId,state:'ACTIVE',period_end:new Date(Date.now()+86400000).toISOString()};store.subscriptions.set(subscription.subscription_id,subscription);new MediaEntitlementService({store}).grantSubscriptionCycle({subscription,product:{image_quota:1,tts_minutes:10,asr_minutes:10},sourceEventId:'room-test-grant'});
 let asrCalls=0;const contexts=[];
 const priorEnv=process.env.NODE_ENV;
 process.env.NODE_ENV='test';
 t.after(()=>{if(priorEnv===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=priorEnv;});
 // DevelopmentStore has no PostgreSQL budget tables. Track every synthetic
 // supplier request separately from subscription minutes and chat turns.
 const reserved=new Map(),settled=[];
 const syntheticRoomVoiceBudget={
  reserve(s,{accountId:owner,requestId,kind}){
   assert.equal(owner,accountId);
   assert.ok(requestId && !reserved.has(requestId));
   reserved.set(requestId,kind);
  },
  settle(s,{accountId:owner,requestId,notStarted}){
   assert.equal(owner,accountId);
   assert.ok(reserved.has(requestId) && !settled.includes(requestId));
   assert.equal(notStarted,false);
   settled.push(requestId);
  }
 };
 const server=createApp({store,syntheticRoomVoiceBudget,roomVoiceResolver:({characterId})=>({voice_id:`v-${characterId}`,authorization_version:1,authorized:true,review_status:'APPROVED'}),roomMediaProviders:{asrTranscriber:async()=>{asrCalls++;return{text:'共享问题',usage:{seconds:1}};},generator:async input=>{contexts.push(input);return{text:`${input.speaker_id}的回答`,usage:{input_tokens:2}};},moderator:async()=>({allowed:true}),ttsGenerator:async()=>({asset:{bytes:wav(),mime_type:'audio/wav'},duration_seconds:1})}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();return new Promise(r=>server.close(r));});
 const request=async(path,body,key=randomUUID(),token='dev-alice-token')=>{const r=await fetch(`http://127.0.0.1:${server.address().port}/api/v1${path}`,{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json','idempotency-key':key},body:JSON.stringify(body)});return{status:r.status,body:await r.json()};};
 const made=await request(`/rooms/${room.room_id}/calls`,{}),id=made.body.call.call_id;
 const body={expected_epoch:1,client_turn_id:randomUUID(),audio:{mime_type:'audio/wav',data_base64:wav().toString('base64')}};
 assert.equal((await request(`/room-calls/${id}/audio-turns`,body,undefined,'dev-bob-token')).status,404);
 assert.equal((await request(`/room-calls/${id}/audio-turns`,{...body,audio:{...body.audio,data_base64:'invalid'}})).status,400);
 const first=await request(`/room-calls/${id}/audio-turns`,body);assert.equal(first.status,200,JSON.stringify(first));assert.equal(first.body.segment.speaker_id,'a');
 assert.equal((await request(`/room-calls/${id}/audio-turns`,body)).body.error.code,'ROOM_MEDIA_RESULT_NOT_RETAINED');assert.equal(asrCalls,1);
 const next={expected_epoch:1,client_turn_id:randomUUID()};assert.equal((await request(`/room-calls/${id}/continue`,next)).status,409);
 assert.equal([...store.companionRoomMessages.values()].filter(m=>m.actor==='CHARACTER').length,0);
 const segment=first.body.segment,played={expected_epoch:1,turn_id:segment.turn_id,speaker_id:segment.speaker_id,segment_seq:1};
 const ack=await request(`/calls/${id}/played`,played,'first-played');assert.equal(ack.status,200,JSON.stringify(ack));assert.equal(ack.body.next_speaker_pending,true);assert.equal(ack.body.message.text,'a的回答');
 assert.equal((await request(`/calls/${id}/played`,played,'first-played')).body.message.message_id,ack.body.message.message_id);
 const second=await request(`/room-calls/${id}/continue`,next);assert.equal(second.status,200,JSON.stringify(second));assert.equal(second.body.segment.speaker_id,'b');assert.equal(asrCalls,1);assert.match(JSON.stringify(contexts[1].messages),/a的回答/);
 const last=second.body.segment;const done=await request(`/calls/${id}/played`,{expected_epoch:1,turn_id:last.turn_id,speaker_id:last.speaker_id,segment_seq:1});assert.equal(done.body.next_speaker_pending,false);
 assert.equal((await request(`/room-calls/${id}/continue`,{...next,client_turn_id:randomUUID()})).body.error.code,'ROOM_NO_NEXT_SPEAKER');
 assert.equal([...store.companionRoomMessages.values()].filter(m=>m.actor==='CHARACTER').length,2);
 assert.deepEqual([...reserved.values()],['ASR','REVIEW','LLM','REVIEW','TTS','LLM','REVIEW','TTS']);
 assert.deepEqual(settled,[...reserved.keys()]);
 assert.doesNotMatch(JSON.stringify(store.callSessions.get(id)),/data_base64|UklGR/);
});
