'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {DevelopmentStore}=require('../src/domain/store');const {createRoom}=require('../src/domain/room-service');const calls=require('../src/domain/room-call');const {executeRoomCallMediaTurn,commitRoomCallHeard}=require('../src/domain/room-call-turn-engine');const {roomContext}=require('../src/domain/room-context');
function fixture(){const store=new DevelopmentStore(),accountId='acct_dev_alice';const account=store.accounts.get(accountId);account.age_status='AGE_PASS';account.required_notice.displayed_at=new Date().toISOString();for(const id of ['a','b'])store.characters.set(id,{character_id:id,account_id:accountId,status:'ACTIVE',version:1,active_persona_version:1,persona_history:[{version:1,state:'STABLE',persona:{personality:'calm'}}]});const room=createRoom(store,{accountId,characterIds:['a','b']});const call=calls.createRoomCall(store,{accountId,roomId:room.room_id,voices:[{speaker_id:'a',voice_id:'va'},{speaker_id:'b',voice_id:'vb'}]});for(const member of store.callSessions.get(call.call_id).members)member.authorization_version=1;
 const stages=[],settled=[];const deps={voiceResolver:({characterId})=>({voice_id:`v${characterId}`,authorization_version:1,review_status:'APPROVED',authorized:true}),asrTranscriber:async()=>({text:'synthetic user'}),generator:async input=>{assert.doesNotMatch(JSON.stringify(input),/private secret/);return {text:'synthetic reply',usage:{input_tokens:1}};},moderator:async()=>({allowed:true}),ttsGenerator:async input=>{assert.equal(input.voice_id,'va');return {asset:{bytes:Buffer.from('synthetic audio')},duration_seconds:1};},usage:{reserve:async(s,request)=>{stages.push(request.kind);return {synthetic:true};},settle:async(s,request)=>settled.push(request.kind)}};
 store.messages.set('secret',{text:'private secret'});return {store,accountId,callId:call.call_id,roomId:room.room_id,speakerId:'a',expectedEpoch:1,audio:Buffer.alloc(44),deps,stages,settled};}
test('media generates one frozen-voice segment and only played content enters shared context',async()=>{
 const f=fixture(),moderations=[];f.deps.moderator=async input=>{moderations.push(input);return {allowed:true};};const result=await executeRoomCallMediaTurn(f);assert.deepEqual(moderations.map(({accountId,direction})=>({accountId,direction})),[{accountId:f.accountId,direction:'INPUT'},{accountId:f.accountId,direction:'OUTPUT'}]);assert.deepEqual(f.stages,['ASR','REVIEW','LLM','REVIEW','TTS']);assert.deepEqual(f.settled,f.stages);assert.equal(roomContext(f.store,{...f,speakerId:'a'}).length,1);
 const request={...f,turnId:result.segment.turn_id};await assert.rejects(commitRoomCallHeard(request),/UNCONFIRMED/);
 calls.acknowledgeRoomPlayed(f.store,{accountId:f.accountId,callId:f.callId,turnId:result.segment.turn_id,speakerId:'a',epoch:1,segmentSeq:1});const message=await commitRoomCallHeard(request);assert.equal(message.text,'synthetic reply');assert.equal((await commitRoomCallHeard(request)).message_id,message.message_id);assert.equal(roomContext(f.store,{...f,speakerId:'a'}).length,2);
});
test('input REVIEW is recorded without text before model invocation',async()=>{
 const f=fixture();f.deps.moderator=async ({direction})=>direction==='INPUT'?{allowed:true,review:{decision:'REVIEW',provider_request_id:'req',policy_version:'v1'}}:{allowed:true};
 f.deps.generator=async()=>{const call=f.store.callSessions.get(f.callId);const rows=Object.values(call.input_moderation_reviews);assert.equal(rows.length,1);assert.deepEqual(rows[0],{decision:'REVIEW',provider_request_id:'req',policy_version:'v1'});assert.doesNotMatch(JSON.stringify(rows),/synthetic user/);return {text:'reply',usage:{input_tokens:1}};};
 await executeRoomCallMediaTurn(f);
});
test('interruption during synthesis settles generated usage but rejects late audio and shared text',async()=>{
 const f=fixture();f.deps.ttsGenerator=async()=>{calls.interruptRoomCall(f.store,{accountId:f.accountId,callId:f.callId});return {asset:{bytes:Buffer.from('late')},duration_seconds:1};};await assert.rejects(executeRoomCallMediaTurn(f),/STALE/);assert.deepEqual(f.settled,['ASR','REVIEW','LLM','REVIEW','TTS']);assert.equal(roomContext(f.store,{...f,speakerId:'a'}).length,1);
});
test('revocation after ASR blocks later stages while paid ASR still settles',async()=>{
 const f=fixture();f.deps.asrTranscriber=async()=>{f.store.accounts.get(f.accountId).revocation_epoch++;return {text:'revoked'};};await assert.rejects(executeRoomCallMediaTurn(f),/REVOKED/);assert.deepEqual(f.stages,['ASR']);assert.deepEqual(f.settled,['ASR']);assert.equal(roomContext(f.store,{...f,speakerId:'a'}).length,0);
});
test('media refuses missing accounting before touching any supplier',async()=>{const f=fixture();delete f.deps.usage;await assert.rejects(executeRoomCallMediaTurn(f),/ACCOUNTING_REQUIRED/);assert.equal(f.stages.length,0);});

test('actual account/media services reserve and settle generated quantities separately from playback',async()=>{
 const f=fixture();const {MediaEntitlementService}=require('../src/domain/media-entitlement-service');const {createRoomCallUsage}=require('../src/domain/room-call-usage');
 const subscription={subscription_id:'synthetic-sub',account_id:f.accountId,state:'ACTIVE',period_end:new Date(Date.now()+86400000).toISOString()};f.store.subscriptions.set(subscription.subscription_id,subscription);new MediaEntitlementService({store:f.store}).grantSubscriptionCycle({subscription,product:{image_quota:1,tts_minutes:10,asr_minutes:10},sourceEventId:'synthetic-grant'});
 const {TencentAsrAdapter}=require('../src/providers/tencent-asr-adapter');
 const asr=new TencentAsrAdapter({client:{request:async()=>({Result:'synthetic user',RequestId:'synthetic-asr',AudioDuration:1234})}});
 f.deps.usage=createRoomCallUsage();
 f.deps.asrTranscriber=input=>asr.transcribe(input);
 f.deps.ttsGenerator=async()=>({asset:{bytes:Buffer.from('synthetic audio')},duration_seconds:1,usage:{provider_request_id:'synthetic'}});
 await executeRoomCallMediaTurn(f);
 const entries=[...f.store.entitlementLedgers.values()].filter(e=>e.action==='COMMIT');assert.deepEqual(entries.map(e=>e.quantity).sort(),[1,2]);assert.equal(f.store.callSessions.get(f.callId).played_seconds,0);assert.equal([...f.store.dailyChatUsage.values()][0].billed_input_tokens,1);assert.equal([...f.store.dailyChatUsage.values()][0].reserved_input_tokens,0);
 const tts=Object.values(f.store.callSessions.get(f.callId).media_usage_receipts).find(r=>r.kind==='TTS');assert.equal(tts.settlement.input_unicode_codepoints,15);assert.equal(tts.settlement.provider_billing_status,'UNVERIFIED');assert.doesNotMatch(JSON.stringify(tts),/synthetic reply/);
});
test('failed synthesis retains input count as unknown provider billing without retaining text',async()=>{
 const f=fixture();const {MediaEntitlementService}=require('../src/domain/media-entitlement-service');const {createRoomCallUsage}=require('../src/domain/room-call-usage');
 const subscription={subscription_id:'synthetic-sub',account_id:f.accountId,state:'ACTIVE',period_end:new Date(Date.now()+86400000).toISOString()};f.store.subscriptions.set(subscription.subscription_id,subscription);new MediaEntitlementService({store:f.store}).grantSubscriptionCycle({subscription,product:{image_quota:1,tts_minutes:10,asr_minutes:10},sourceEventId:'synthetic-grant'});
 f.deps.usage=createRoomCallUsage();f.deps.ttsGenerator=async()=>{throw Error('unknown');};await assert.rejects(executeRoomCallMediaTurn(f),/ROOM_MEDIA_PROVIDER_FAILED/);
 const tts=Object.values(f.store.callSessions.get(f.callId).media_usage_receipts).find(r=>r.kind==='TTS');assert.equal(tts.settlement.input_unicode_codepoints,15);assert.equal(tts.settlement.provider_billing_status,'UNKNOWN');assert.doesNotMatch(JSON.stringify(tts),/synthetic reply/);
});

test('trusted continue skips ASR and preserves room epoch while using only confirmed prior speech',async()=>{
 const f=fixture();let asrCalls=0;f.deps.asrTranscriber=async()=>{asrCalls++;return {text:'one user input'};};f.deps.ttsGenerator=async()=>({asset:{bytes:Buffer.from('audio'),mimeType:'audio/mpeg'},duration_seconds:1});
 const first=await executeRoomCallMediaTurn(f);assert.equal(first.mimeType,'audio/mpeg');calls.acknowledgeRoomPlayed(f.store,{accountId:f.accountId,callId:f.callId,turnId:first.segment.turn_id,speakerId:'a',epoch:1,segmentSeq:1});await commitRoomCallHeard({...f,turnId:first.segment.turn_id});const epoch=f.store.companionRooms.get(f.roomId).epoch;
 await executeRoomCallMediaTurn({...f,speakerId:'b',audio:null});assert.equal(asrCalls,1);assert.equal(f.store.companionRooms.get(f.roomId).epoch,epoch);assert.equal(roomContext(f.store,{...f,speakerId:'b'}).length,2);
});

test('room voice persona revocation after generation blocks audio and terminates the call',async()=>{
 const f=fixture();f.deps.generator=async input=>{assert.equal(input.speaker.persona.personality,'calm');f.store.characters.get('a').persona_history[0].state='REJECTED';return {text:'not authorized',usage:{input_tokens:1}};};
 await assert.rejects(executeRoomCallMediaTurn(f),/ROOM_PERSONA_UNAVAILABLE/);assert.deepEqual(f.stages,['ASR','REVIEW','LLM']);assert.deepEqual(f.settled,f.stages);assert.equal(f.store.callSessions.get(f.callId).state,'ENDED');
});

test('withdrawing room voice after transcription stops the next supplier request and closes the call',async()=>{
 const f=fixture();
 let granted=true;
 f.deps.requireConsent=async()=>{if(!granted)throw Object.assign(Error('ROOM_VOICE_CONSENT_REQUIRED'),{authorizationRevoked:true});};
 f.deps.asrTranscriber=async()=>{granted=false;return {text:'synthetic speech'};};
 await assert.rejects(executeRoomCallMediaTurn(f),/ROOM_VOICE_CONSENT_REQUIRED/);
 assert.deepEqual(f.stages,['ASR']);
 assert.deepEqual(f.settled,['ASR']);
 assert.equal(f.store.callSessions.get(f.callId).state,'ENDED');
});
test('room voice invalidated persona cannot publish even after generated audio was acknowledged',async()=>{
 const f=fixture(),result=await executeRoomCallMediaTurn(f);calls.acknowledgeRoomPlayed(f.store,{accountId:f.accountId,callId:f.callId,turnId:result.segment.turn_id,speakerId:'a',epoch:1,segmentSeq:1});
 f.store.characters.get('a').persona_history[0].state='ROLLED_BACK';await assert.rejects(commitRoomCallHeard({...f,turnId:result.segment.turn_id}),/ROOM_PERSONA_UNAVAILABLE/);assert.equal(roomContext(f.store,{...f,speakerId:'a'}).length,1);assert.equal(f.store.callSessions.get(f.callId).state,'ENDED');
});

test('room history reading uses the speaker voice, charges delivered duration and releases a failed retry',async()=>{
 const f=fixture();
 const {readRoomMessage}=require('../src/domain/room-message-reading');
 const {MediaEntitlementService}=require('../src/domain/media-entitlement-service');
 const subscription={subscription_id:'test-reading',account_id:f.accountId,state:'ACTIVE',period_end:new Date(Date.now()+86400000).toISOString()};
 f.store.subscriptions.set(subscription.subscription_id,subscription);
 new MediaEntitlementService({store:f.store}).grantSubscriptionCycle({subscription,product:{tts_minutes:2,image_quota:1,asr_minutes:1},sourceEventId:'test'});
 f.store.withAccountTransaction=(_,fn)=>fn(f.store);
 const messageId='saved-reply';
 f.store.companionRoomMessages.set(messageId,{account_id:f.accountId,room_id:f.roomId,domain:'ROOM_REAL',actor:'CHARACTER',speaker_character_id:'b',state:'COMMITTED',text:'（笑着(翻开书)）我在读第23页。（抬头）'});
 const deps={...f.deps,requireConsent:async()=>{},costBudget:{reserve:async()=>{},settle:async()=>{}},
  ttsGenerator:async({text,voice_id})=>{assert.equal(voice_id,'vb');assert.equal(text,'我在读第23页。');return {duration_seconds:1.4,asset:{bytes:Buffer.from('fixture'),mimeType:'audio/mpeg'}};}};
 const req={...f,messageId,part:0,requestId:'first',deps};
 const delivered=await readRoomMessage(req);
 assert.equal(delivered.next_part,null);
 const replay=await readRoomMessage({...req,requestId:'repeat',cacheTag:delivered.cache_tag});
 assert.deepEqual(replay,{reuse:true,cache_tag:delivered.cache_tag});
 const checkConsent=deps.requireConsent;
 deps.requireConsent=async()=>{throw Object.assign(Error('consent withdrawn'),{code:'ROOM_VOICE_CONSENT_REQUIRED',status:403});};
 await assert.rejects(readRoomMessage({...req,cacheTag:delivered.cache_tag}),{code:'ROOM_VOICE_CONSENT_REQUIRED'});
 deps.requireConsent=checkConsent;
 await assert.rejects(readRoomMessage(req),{code:'ROOM_READING_ALREADY_REQUESTED'});
 deps.ttsGenerator=async()=>{throw Error('offline');};
 await assert.rejects(readRoomMessage({...req,requestId:'second'}),{code:'ROOM_MEDIA_PROVIDER_FAILED'});
 const ledger=[...f.store.entitlementLedgers.values()];
 assert.deepEqual(ledger.filter(x=>x.action==='COMMIT').map(x=>x.quantity),[2]);
 assert.equal(ledger.filter(x=>x.action==='RELEASE').length,1);
});

test('a seven-day trial can read a room reply and make a voice turn with zero metered seconds until expiry',async()=>{
 const f=fixture();
 const {readRoomMessage}=require('../src/domain/room-message-reading');
 const {hasRoomSpeechMinutes,createRoomCallUsage}=require('../src/domain/room-call-usage');
 const trial={account_id:f.accountId,channel:'DEVELOPMENT_TRIAL',state:'TRIAL',period_end:new Date(Date.now()+86400000).toISOString()};
 f.store.subscriptions.set('trial',trial);
 f.store.withAccountTransaction=(_,fn)=>fn(f.store);
 const messageId='trial-reply';
 f.store.companionRoomMessages.set(messageId,{account_id:f.accountId,room_id:f.roomId,domain:'ROOM_REAL',actor:'CHARACTER',speaker_character_id:'a',state:'COMMITTED',text:'你好'});
 const deps={...f.deps,usage:createRoomCallUsage(),requireConsent:async()=>{},costBudget:{reserve:async()=>{},settle:async()=>{}},ttsGenerator:async()=>({duration_seconds:2,asset:{bytes:Buffer.from('test'),mimeType:'audio/mpeg'}})};
 const request={...f,messageId,part:0,requestId:'trial-read',deps};
 assert.equal(hasRoomSpeechMinutes(f.store,f.accountId),true);
 assert.ok((await readRoomMessage(request)).audio.data_base64);
 assert.ok((await executeRoomCallMediaTurn({...f,deps})).audio.length);
 assert.equal(f.store.entitlementLedgers.size,0);
 trial.period_end=new Date(Date.now()-1).toISOString();
 assert.equal(hasRoomSpeechMinutes(f.store,f.accountId),false);
 await assert.rejects(readRoomMessage({...request,requestId:'expired-read'}),{code:'ENTITLEMENT_QUOTA_EXCEEDED'});
});
