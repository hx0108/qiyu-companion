'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{Pool}=require('pg');
const {PostgresStore}=require('../src/persistence/postgres-store');const {createRoom}=require('../src/domain/room-service');const calls=require('../src/domain/room-call');const {MediaEntitlementService}=require('../src/domain/media-entitlement-service');const {createRoomCallUsage,reconcileRoomCallUsage}=require('../src/domain/room-call-usage');const {createRoomCallMediaCoordinator,commitPlayedRoomMedia}=require('../src/domain/room-call-media');const url=process.env.QIYU_JOURNAL_PG_URL;
test('real PG media service accounts success, interrupted audio, excess and expired prior-day reservation',{skip:!url&&'dedicated PG absent'},async()=>{
 const parsed=new URL(url);assert.equal(parsed.hostname,'127.0.0.1');assert.match(parsed.pathname,/^\/qiyu_activities_test_journal/);const pool=new Pool({connectionString:url}),store=new PostgresStore({pool});
 try{
 const accountId=randomUUID(),ids=[randomUUID(),randomUUID()],sub=randomUUID();await pool.query("INSERT INTO accounts(account_id,age_status) VALUES($1,'AGE_PASS')",[accountId]);await pool.query('INSERT INTO account_interaction_controls(account_id) VALUES($1)',[accountId]);await pool.query("INSERT INTO required_notices(account_id,type,notice_version,displayed_at) VALUES($1,'AI_IDENTITY','test',now())",[accountId]);for(const id of ids){await pool.query('INSERT INTO characters(character_id,account_id,active_persona_version) VALUES($1,$2,1)',[id,accountId]);await pool.query("INSERT INTO persona_versions(character_id,account_id,version,state,persona_json) VALUES($1,$2,1,'STABLE','{}')",[id,accountId]);}await pool.query("INSERT INTO subscriptions(subscription_id,account_id,sku,channel,state,disclosure_version,period_start,period_end) VALUES($1,$2,'synthetic','ALIPAY_H5','ACTIVE','test',now()-interval '2 day',now()+interval '1 day')",[sub,accountId]);
 await store.withAccountTransaction(accountId,s=>new MediaEntitlementService({store:s}).grantSubscriptionCycle({subscription:s.subscriptions.get(sub),product:{image_quota:1,tts_minutes:10,asr_minutes:10},sourceEventId:randomUUID()}),{lockMemory:true});
 const voiceResolver=({characterId})=>({voice_id:characterId,authorization_version:1,review_status:'APPROVED',authorized:true});
 let previousCall;
 for(const mode of ['success','cancel','excess','failure','crash']){
 if(previousCall)await store.withAccountTransaction(accountId,s=>calls.closeRoomCall(s,{accountId,callId:previousCall}),{lockMemory:true,roomCallScope:{callId:previousCall}});
 const room=await store.withAccountTransaction(accountId,s=>createRoom(s,{accountId,characterIds:ids}),{lockMemory:true});
 const call=await store.withAccountTransaction(accountId,s=>{const c=calls.createRoomCall(s,{accountId,roomId:room.room_id,voices:ids.map(id=>({speaker_id:id,voice_id:id}))});for(const member of s.callSessions.get(c.call_id).members)member.authorization_version=1;return c;},{lockMemory:true,roomScope:{roomId:room.room_id}});
 previousCall=call.call_id;
 if(mode==='crash'){
 const yesterday=Date.now()-86400000;
 await store.withAccountTransaction(accountId,s=>{const c=s.callSessions.get(call.call_id),turn=calls.beginRoomSpeaker(s,{accountId,callId:call.call_id,speakerId:ids[0]});const requestId=randomUUID(),reservation=createRoomCallUsage({clock:()=>yesterday}).reserve(s,{accountId,callId:call.call_id,turnId:turn.turn_id,requestId,kind:'LLM',input:{text:'synthetic'}});c.media_usage_receipts={[requestId]:{state:'RESERVED',reservation,expires_at:reservation.expires_at}};},{lockMemory:true,lockDailyUsage:true,roomCallScope:{callId:call.call_id}});
 assert.equal((await reconcileRoomCallUsage({store,accountId,callId:call.call_id})).settled,1);assert.equal((await reconcileRoomCallUsage({store,accountId,callId:call.call_id})).settled,0);
 await store.withAccountTransaction(accountId,s=>{s.callSessions.get(call.call_id).lease_until=0;},{lockMemory:true,roomCallScope:{callId:call.call_id}});
 const unavailable=()=>{throw Error('provider must not run');};const expiredCoordinator=createRoomCallMediaCoordinator({store,deps:{asrTranscriber:unavailable,generator:unavailable,moderator:unavailable,ttsGenerator:unavailable,voiceResolver:unavailable}});
 await assert.rejects(expiredCoordinator.generate({accountId,callId:call.call_id,continuation:true,body:{expected_epoch:1,client_turn_id:randomUUID()}}),/CALL_LEASE_EXPIRED/);
 assert.equal((await pool.query('SELECT state FROM call_sessions WHERE call_id=$1',[call.call_id])).rows[0].state,'ENDED');
 // Crash fixture: the call has ended but a prior-day reservation was never settled.
 const {reserveDailyChatUsage}=require('../src/domain/daily-chat-usage');
 await store.withAccountTransaction(accountId,s=>{const c=s.callSessions.get(call.call_id),expires_at=new Date(yesterday-86400000+60000).toISOString();const reservation={...reserveDailyChatUsage(s,{accountId,now:new Date(yesterday-86400000)}),kind:'LLM',expires_at};c.media_usage_receipts[randomUUID()]={state:'RESERVED',kind:'LLM',reservation,expires_at};},{lockMemory:true,lockDailyUsage:true,roomCallScope:{callId:call.call_id}});
 const {runInteractionWorkerOnce}=require('../src/domain/interaction-worker');
 const worker={pool,store,config:{enabled:true,environment:'development',accountIds:[accountId],batch:1,reconcileRoomCalls:true}};
 const recovered=await runInteractionWorkerOnce(worker);assert.equal(recovered.receipts.length,1);assert.equal(recovered.receipts[0].kind,'ROOM_MEDIA_RECONCILE');assert.equal(recovered.receipts[0].settled,1);assert.equal((await runInteractionWorkerOnce(worker)).receipts.length,0);
 assert.equal((await pool.query('SELECT state FROM call_sessions WHERE call_id=$1',[call.call_id])).rows[0].state,'ENDED');continue;
 }
 const deps={voiceResolver,usage:createRoomCallUsage(),asrTranscriber:async()=>({text:'synthetic user',usage:{seconds:2}}),generator:async()=>({text:'synthetic reply',usage:{input_tokens:5}}),moderator:async()=>({allowed:true}),ttsGenerator:async()=>{if(mode==='failure')throw Error('unknown supplier outcome');if(mode==='cancel')await store.withAccountTransaction(accountId,s=>calls.interruptRoomCall(s,{accountId,callId:call.call_id}),{lockMemory:true,roomCallScope:{callId:call.call_id}});return {asset:{bytes:Buffer.from('synthetic')},duration_seconds:mode==='excess'?999:1};}};
 const wav=Buffer.alloc(46);wav.write('RIFF');wav.writeUInt32LE(38,4);wav.write('WAVE',8);wav.write('fmt ',12);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(16000,24);wav.writeUInt32LE(32000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(2,40);
 const coordinator=createRoomCallMediaCoordinator({store,deps});const body={client_turn_id:randomUUID(),expected_epoch:1,audio:{mime_type:'audio/wav',data_base64:wav.toString('base64')}};
 const running=coordinator.generate({accountId,callId:call.call_id,body});
 if(mode==='success'){
  const result=await running;const usageBefore=(await pool.query('SELECT count(*)::int n FROM entitlement_ledgers WHERE account_id=$1',[accountId])).rows[0].n;
  await assert.rejects(coordinator.generate({accountId,callId:call.call_id,body}),/RESULT_NOT_RETAINED/);assert.equal((await pool.query('SELECT count(*)::int n FROM entitlement_ledgers WHERE account_id=$1',[accountId])).rows[0].n,usageBefore);
  await store.withAccountTransaction(accountId,s=>{const request={accountId,callId:call.call_id,turnId:result.segment.turn_id,speakerId:result.segment.speaker_id,epoch:1,expectedEpoch:1,segmentSeq:1};calls.acknowledgeRoomPlayed(s,request);assert.equal(commitPlayedRoomMedia(s,request,deps).next_speaker_pending,true);},{lockMemory:true,roomCallScope:{callId:call.call_id}});
  await coordinator.generate({accountId,callId:call.call_id,body:{client_turn_id:randomUUID(),expected_epoch:1},continuation:true});
 }else await assert.rejects(running,/STALE|EXCEEDS_RESERVATION|ROOM_MEDIA_PROVIDER_FAILED/);
 const payload=(await pool.query('SELECT room_payload_json FROM call_sessions WHERE call_id=$1',[call.call_id])).rows[0].room_payload_json;assert.equal(Object.values(payload.media_usage_receipts).every(r=>r.state==='SETTLED'),true);assert.equal(payload.played_seconds,mode==='success'?1:0);if(mode==='excess')assert.equal(Object.values(payload.media_usage_receipts).find(r=>r.kind==='TTS').settlement.usage_discrepancy,'EXCEEDS_RESERVATION');
 const tts=Object.values(payload.media_usage_receipts).find(r=>r.kind==='TTS');assert.equal(tts.reservation.input_unicode_codepoints,15);assert.equal(tts.settlement.input_unicode_codepoints,15);assert.equal(tts.settlement.provider_billing_status,mode==='failure'?'UNKNOWN':'UNVERIFIED');assert.doesNotMatch(JSON.stringify(tts),/synthetic reply/);
 const restartedStore=new PostgresStore({pool});await restartedStore.withAccountTransaction(accountId,s=>{const reloaded=Object.values(s.callSessions.get(call.call_id).media_usage_receipts).find(r=>r.kind==='TTS');assert.equal(reloaded.settlement.input_unicode_codepoints,15);assert.equal(reloaded.settlement.provider_billing_status,mode==='failure'?'UNKNOWN':'UNVERIFIED');},{lockMemory:true,roomCallScope:{callId:call.call_id}});
 }
 assert.equal(Number((await pool.query('SELECT sum(reserved_input_tokens) AS n FROM daily_chat_usage WHERE account_id=$1',[accountId])).rows[0].n),0);
 }finally{await pool.end();}
});
