'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {DevelopmentStore}=require('../src/domain/store'),{createRoom,acceptRoomInput}=require('../src/domain/room-service');
const {createShareGrant,revokeShareGrant,sharedSourcesFor}=require('../src/domain/companion-share-grants');
function fixture(){const store=new DevelopmentStore(),accountId='acct_dev_alice';for(const id of ['a','b','c'])store.characters.set(id,{character_id:id,account_id:accountId,status:'ACTIVE',version:1});store.conversations.set('chat',{account_id:accountId,character_id:'a'});store.messages.set('source',{message_id:'source',conversation_id:'chat',actor:'USER',text:'用户明确选择的私聊内容',version:1});const room=createRoom(store,{accountId,characterIds:['a','b']});return{store,accountId,roomId:room.room_id,request:{accountId,sourceType:'MESSAGE',sourceId:'source',expectedSourceVersion:1,targetRoomId:room.room_id}};}
test('sharing is empty by default and exact target never grows to another role or room',()=>{const f=fixture();assert.deepEqual(sharedSourcesFor(f.store,{...f,targetRoomId:f.roomId}),[]);const grant=createShareGrant(f.store,f.request);assert.equal(sharedSourcesFor(f.store,{...f,targetRoomId:f.roomId})[0].text,'用户明确选择的私聊内容');assert.deepEqual(sharedSourcesFor(f.store,{...f,targetCharacterId:'c'}),[]);const other=createRoom(f.store,{...f,characterIds:['a','c']});assert.deepEqual(sharedSourcesFor(f.store,{...f,targetRoomId:other.room_id}),[]);assert.equal(createShareGrant(f.store,f.request).grant_id,grant.grant_id);assert.equal(JSON.stringify(grant).includes('用户明确'),false);});
test('foreign sources, generated claims and stale versions cannot become shared real evidence',()=>{const f=fixture();assert.throws(()=>createShareGrant(f.store,{...f.request,accountId:'acct_dev_bob'}),/RESOURCE_NOT_FOUND/);assert.throws(()=>createShareGrant(f.store,{...f.request,targetCharacterId:'b'}),/TARGET_REQUIRED/);assert.throws(()=>createShareGrant(f.store,{...f.request,expectedSourceVersion:2}),/VERSION_CONFLICT/);f.store.messages.get('source').actor='CHARACTER';assert.throws(()=>createShareGrant(f.store,f.request),/SOURCE_UNAVAILABLE/);});
test('source changes and account revocation immediately exclude granted evidence without copying it',()=>{for(const field of ['version','deleted_at','retention_expires_at','revocation_epoch']){const f=fixture();createShareGrant(f.store,f.request);if(field==='revocation_epoch')f.store.accounts.get(f.accountId).revocation_epoch++;else f.store.messages.get('source')[field]=field==='version'?2:new Date(0).toISOString();assert.deepEqual(sharedSourcesFor(f.store,{...f,targetRoomId:f.roomId}),[]);}});
test('explicit revocation fences pending room output while keeping the original private source',()=>{const f=fixture(),grant=createShareGrant(f.store,f.request),turn=acceptRoomInput(f.store,{...f,clientActionId:'question',text:'聊聊吧'}).turn;const epoch=f.store.companionRooms.get(f.roomId).epoch;const revoked=revokeShareGrant(f.store,{...f,grantId:grant.grant_id,expectedVersion:1});assert.equal(revoked.state,'REVOKED');assert.equal(f.store.companionRooms.get(f.roomId).epoch,epoch+1);assert.equal(f.store.companionRoomTurns.get(turn.turn_id).state,'CANCELLED');assert.deepEqual(sharedSourcesFor(f.store,{...f,targetRoomId:f.roomId}),[]);assert.equal(f.store.messages.get('source').text,'用户明确选择的私聊内容');assert.throws(()=>revokeShareGrant(f.store,{...f,grantId:grant.grant_id,expectedVersion:1}),/VERSION_CONFLICT/);});

test('room generation receives labelled explicit evidence but public message history never fabricates a shared message',()=>{
 const f=fixture(),{roomContext}=require('../src/domain/room-context');createShareGrant(f.store,f.request);
 const context=roomContext(f.store,{...f,speakerId:'a'});assert.equal(context.length,1);assert.equal(context[0].domain,'SHARED_REAL');assert.equal(context[0].context_only,true);assert.equal(context[0].source_id,'source');
 assert.deepEqual(roomContext(f.store,{...f,speakerId:'a',includeShared:false}),[]);assert.equal(f.store.companionRoomMessages.size,0);
 f.store.messages.get('source').version++;assert.deepEqual(roomContext(f.store,{...f,speakerId:'a'}),[]);
});

test('source revision during voice generation settles work and terminates before speech can use withdrawn evidence',async()=>{
 const f=fixture(),{createRoomCallService}=require('../src/domain/room-call-service'),{executeRoomCallMediaTurn}=require('../src/domain/room-call-turn-engine');
 const account=f.store.accounts.get(f.accountId);account.age_status='AGE_PASS';account.required_notice.displayed_at=new Date().toISOString();
 for(const character of f.store.characters.values()){character.active_persona_version=1;character.persona_history=[{version:1,state:'STABLE',persona:{personality:'合成测试'}}];}
 createShareGrant(f.store,f.request);let tts=0;const settled=[],reviews=[],metered=[];
 const reviewUsage=require('../src/domain/room-call-usage').createRoomCallUsage();
 const usage={
  reserve:(s,r)=>r.kind==='REVIEW'?reviewUsage.reserve(s,r):{kind:r.kind},
  settle:(s,r)=>{
   settled.push(r.kind);
   if(r.kind==='REVIEW')return reviewUsage.settle(s,r);
   metered.push(r.kind);
  }
 };
 const voiceResolver=({characterId})=>({voice_id:characterId,authorization_version:1,review_status:'APPROVED',authorized:true});
 const call=await createRoomCallService({store:f.store,voiceResolver}).create({...f,idempotencyKey:'voice'});
 await assert.rejects(executeRoomCallMediaTurn({store:f.store,accountId:f.accountId,callId:call.call_id,speakerId:'a',expectedEpoch:1,audio:Buffer.alloc(44),deps:{voiceResolver,asrTranscriber:async()=>({text:'请聊聊这件事'}),generator:async input=>{assert.ok(input.messages.some(m=>m.source_id==='source'));f.store.messages.get('source').version++;return{text:'过时的回答'};},moderator:async({direction})=>{reviews.push(direction);return {allowed:true};},ttsGenerator:async()=>{tts++;return{asset:{bytes:Buffer.from('tone')},duration_seconds:1};},usage}}),/ROOM_CONTEXT_CHANGED/);
 const ended=f.store.callSessions.get(call.call_id),receipts=Object.values(ended.media_usage_receipts);
 assert.deepEqual(reviews,['INPUT']);assert.equal(tts,0);
 assert.deepEqual(settled,['ASR','REVIEW','LLM']);assert.deepEqual(metered,['ASR','LLM']);
 assert.deepEqual(receipts.map(r=>[r.kind,r.state]),[['ASR','SETTLED'],['REVIEW','SETTLED'],['LLM','SETTLED']]);
 assert.deepEqual(receipts[1].settlement,{provider_billing_status:'UNVERIFIED'});
 assert.equal(ended.state,'ENDED');assert.equal([...f.store.companionRoomMessages.values()].filter(m=>m.actor==='CHARACTER').length,0);
});
for(const media of [false,true])test(`${media?'voice':'text'} generated replies retain transitive grants and are excluded after revoke while history remains`,async()=>{
 const f=fixture(),{roomContext}=require('../src/domain/room-context'),{journalSourceResolver}=require('../src/domain/interaction-journal-sources');
 const account=f.store.accounts.get(f.accountId);account.age_status='AGE_PASS';account.required_notice.displayed_at=new Date().toISOString();
 for(const character of f.store.characters.values()){character.active_persona_version=1;character.persona_history=[{version:1,state:'STABLE',persona:{personality:'合成测试'}}];}
 const grant=createShareGrant(f.store,f.request);const outputs=[];let generated=0;
 const generator=async input=>{if(generated++)assert.ok(input.messages.some(m=>m.actor==='CHARACTER'&&m.shared_dependencies?.some(d=>d.grant_id===grant.grant_id)));return{text:'有来源的回答'};};
 if(!media){
  const {executeRoomTurn}=require('../src/domain/room-turn-runner');acceptRoomInput(f.store,{...f,clientActionId:'multi',text:'聊聊'});
  for(let i=0;i<2;i++)outputs.push(await executeRoomTurn({...f,generator,moderator:async()=>({allowed:true})}));
 }else{
  const calls=require('../src/domain/room-call'),{createRoomCallService}=require('../src/domain/room-call-service'),{executeRoomCallMediaTurn,commitRoomCallHeard}=require('../src/domain/room-call-turn-engine');
  const voiceResolver=({characterId})=>({voice_id:characterId,authorization_version:1,review_status:'APPROVED',authorized:true});
  const call=await createRoomCallService({store:f.store,voiceResolver}).create({...f,idempotencyKey:'multi'});
  const deps={voiceResolver,generator,asrTranscriber:async()=>({text:'聊聊'}),moderator:async()=>({allowed:true}),ttsGenerator:async()=>({asset:{bytes:Buffer.from('tone')},duration_seconds:1}),usage:{reserve:()=>({}),settle:()=>{}}};
  for(const [i,speakerId] of ['a','b'].entries()){
   const request={...f,callId:call.call_id,speakerId,expectedEpoch:1,audio:i?null:Buffer.alloc(44),deps};
   const result=await executeRoomCallMediaTurn(request);
   calls.acknowledgeRoomPlayed(f.store,{...f,callId:call.call_id,turnId:result.segment.turn_id,speakerId,epoch:1,segmentSeq:1});
   outputs.push(await commitRoomCallHeard({...request,turnId:result.segment.turn_id}));
  }
 }
 assert.equal(outputs.length,2);for(const output of outputs)assert.equal(output.shared_dependencies[0].grant_id,grant.grant_id);
 const resolver=journalSourceResolver(f.store,{...f,domain:'ROOM_REAL'});assert.ok(resolver('ROOM_MESSAGE',outputs[1].message_id));
 revokeShareGrant(f.store,{...f,grantId:grant.grant_id,expectedVersion:1});
 const future=roomContext(f.store,{...f,speakerId:'a'}),history=roomContext(f.store,{...f,speakerId:'a',includeShared:false});
 for(const output of outputs){assert.equal(future.some(m=>m.message_id===output.message_id),false);assert.ok(history.some(m=>m.message_id===output.message_id));assert.equal(resolver('ROOM_MESSAGE',output.message_id),null);}
});
test('history preserves revoked permission but redacts physically deleted or tombstoned evidence',()=>{
 const {sharedHistoryProjection}=require('../src/domain/shared-history-projection');
 for(const kind of ['MESSAGE','RELATIONSHIP_ASSET','ROOM_MESSAGE'])for(const physical of [false,true]){
  const f=fixture();let sourceId='source',collection=f.store.messages;
  if(kind==='RELATIONSHIP_ASSET'){sourceId='asset';collection=f.store.assets;collection.set(sourceId,{asset_id:sourceId,account_id:f.accountId,character_id:'a',state:'ACTIVE',version:1,display_text:'source'});}
  if(kind==='ROOM_MESSAGE'){const origin=createRoom(f.store,{...f,characterIds:['a','c']});const source=acceptRoomInput(f.store,{...f,roomId:origin.room_id,clientActionId:'origin',text:'source'});collection=f.store.companionRoomMessages;sourceId=[...collection.values()].find(m=>m.room_id===origin.room_id).message_id;}
  const grant=createShareGrant(f.store,{...f.request,sourceType:kind,sourceId});const derived={message_id:'derived',text:'derived body',shared_dependencies:[{grant_id:grant.grant_id,grant_version:1,source_type:kind,source_id:sourceId,source_version:1}]};
  revokeShareGrant(f.store,{...f,grantId:grant.grant_id,expectedVersion:1});assert.equal(sharedHistoryProjection(f.store,f.accountId,derived).text,'derived body');
  if(physical)collection.delete(sourceId);else collection.get(sourceId).deleted_at=new Date().toISOString();
  const result=sharedHistoryProjection(f.store,f.accountId,derived);assert.equal(result.text,null);assert.equal(result.message_id,'derived');assert.equal(result.source_invalidated,true);
 }
});
