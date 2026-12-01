'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { DevelopmentStore } = require('../src/domain/store');
const { createRoom, acceptRoomInput, stopRoom } = require('../src/domain/room-service');
const { executeRoomTurn, reconcileRoomTurnUsage } = require('../src/domain/room-turn-runner');
const { currentDailyChatUsage, reserveDailyChatUsage, commitDailyChatUsage } = require('../src/domain/daily-chat-usage');
function fixture() {
  const store = new DevelopmentStore(), accountId = 'acct_dev_alice';
  for (const id of ['a', 'b']) store.characters.set(id, { character_id: id, account_id: accountId, name: id, status: 'ACTIVE', version: 1, active_persona_version: 1, persona_history: [{version:1,state:'STABLE',persona:{personality:'calm'}}] });
  const room = createRoom(store, { accountId, characterIds: ['a', 'b'] });
  acceptRoomInput(store, { accountId, roomId: room.room_id, clientActionId: 'hello', text: '一起聊周末' });
  return { store, accountId, roomId: room.room_id };
}
test('room runner uses only room context and shares the existing account chat quota', async () => {
  const f = fixture();
  f.store.messages.set('private', { text: 'secret' });
  const prior = reserveDailyChatUsage(f.store, { accountId: f.accountId }); commitDailyChatUsage(f.store, prior, { billedInputTokens: 10 });
  const options = { ...f, generator: async input => { assert.equal(JSON.stringify(input).includes('secret'), false); assert.equal(input.domain, 'ROOM_REAL'); return { text: '一起去公园吧', usage: { input_tokens: 20 } }; }, moderator: async () => ({ allowed: true }) };
  assert.equal((await executeRoomTurn(options)).speaker_character_id, 'a');
  assert.equal((await executeRoomTurn(options)).speaker_character_id, 'b');
  assert.equal(await executeRoomTurn(options), null);
  const usage = currentDailyChatUsage(f.store, f.accountId);
  assert.equal(usage.chat_rounds, 3); assert.equal(usage.billed_input_tokens, 50); assert.equal(usage.reserved_input_tokens, 0);
});
test('quota refusal terminates the round with one failure event and never calls a provider',async()=>{
 const f=fixture();
 for(let i=0;i<100;i++){const reservation=reserveDailyChatUsage(f.store,{accountId:f.accountId});commitDailyChatUsage(f.store,reservation,{billedInputTokens:0});}
 let calls=0;const options={...f,generator:async()=>{calls++;return{text:'must not generate'};},moderator:async()=>({allowed:true})};
 await assert.rejects(executeRoomTurn(options),/DAILY_CHAT_LIMIT_REACHED/);
 const turn=[...f.store.companionRoomTurns.values()][0];assert.equal(turn.state,'CANCELLED');assert.equal(turn.lease_token,null);
 const failures=[...f.store.companionRoomEvents.values()].filter(e=>e.type==='turn.failed');assert.equal(failures.length,1);assert.equal(failures[0].payload.error_code,'DAILY_CHAT_LIMIT_REACHED');
 assert.equal(await executeRoomTurn(options),null);assert.equal(calls,0);assert.equal(currentDailyChatUsage(f.store,f.accountId).reserved_input_tokens,0);
});
test('stop during provider work rejects late output but settles its quota exactly once', async () => {
  const f = fixture(); let release, began;
  const started = new Promise(resolve => { began = resolve; });
  const task = executeRoomTurn({ ...f, generator: async () => { began(); await new Promise(resolve => { release = resolve; }); return { text: 'late', usage: { input_tokens: 12 } }; }, moderator: async () => ({ allowed: true }) });
  await started; stopRoom(f.store, f); release();
  await assert.rejects(task, /ROOM_TURN_STALE/);
  assert.equal(f.store.companionRoomMessages.size, 1);
  assert.equal(currentDailyChatUsage(f.store, f.accountId).billed_input_tokens, 12);
  assert.equal(currentDailyChatUsage(f.store, f.accountId).reserved_input_tokens, 0);
});
test('denied or failed generated content remains absent and terminates the scheduled turn', async () => {
  for (const mode of ['denied', 'failure']) {
    const f = fixture();
    await assert.rejects(executeRoomTurn({ ...f, generator: async () => { if (mode === 'failure') throw Error('private provider details'); return { text: 'rejected', usage: { input_tokens: 1 } }; }, moderator: async () => ({ allowed: false }) }), /ROOM_OUTPUT_REJECTED|ROOM_GENERATION_FAILED/);
    assert.equal(f.store.companionRoomMessages.size, 1);
    const turn = [...f.store.companionRoomTurns.values()][0]; assert.equal(turn.state, 'CANCELLED');
    assert.equal(JSON.stringify(turn).includes('private provider details'), false);
    const failures=[...f.store.companionRoomEvents.values()].filter(event=>event.type==='turn.failed');
    assert.equal(failures.length,1);
    assert.equal(failures[0].payload.turn_id,turn.turn_id);
    assert.equal(failures[0].payload.error_code,mode==='failure'?'ROOM_GENERATION_FAILED':'ROOM_OUTPUT_REJECTED');
    assert.doesNotMatch(JSON.stringify(failures),/private provider details|rejected/);
    assert.equal(currentDailyChatUsage(f.store, f.accountId).reserved_input_tokens, 0);
  }
});
test('deleted room evidence during generation fences the derived reply', async () => {
  const f = fixture();
  await assert.rejects(executeRoomTurn({ ...f, generator: async () => { [...f.store.companionRoomMessages.values()][0].revoked_at = 'now'; return { text: 'derived', usage: { input_tokens: 1 } }; }, moderator: async () => ({ allowed: true }) }), /ROOM_CONTEXT_CHANGED/);
  assert.equal(f.store.companionRoomMessages.size, 1);
});
test('expired in-flight reservation is reconciled once and cannot be committed by the late provider', async () => {
  const f = fixture(); let release, began;
  const started = new Promise(resolve => { began = resolve; });
  const task = executeRoomTurn({ ...f, generator: async () => { began(); await new Promise(resolve => { release = resolve; }); return { text: 'late' }; }, moderator: async () => ({ allowed: true }) });
  await started;
  const turn = [...f.store.companionRoomTurns.values()][0];
  const options = { ...f, turnId: turn.turn_id, now: turn.lease_until + 1 };
  assert.equal((await reconcileRoomTurnUsage(options)).settled, 1);
  assert.equal((await reconcileRoomTurnUsage(options)).settled, 0);
  const failures=[...f.store.companionRoomEvents.values()].filter(event=>event.type==='turn.failed');
  assert.equal(failures.length,1);
  assert.equal(failures[0].payload.error_code,'ROOM_LEASE_EXPIRED');
  release(); await assert.rejects(task, /ROOM_TURN_STALE/);
  assert.equal(currentDailyChatUsage(f.store, f.accountId).reserved_input_tokens, 0);
  assert.equal(f.store.companionRoomMessages.size, 1);
});

test('provider usage above reservation terminates output and records discrepancy without orphan quota',async()=>{
 const f=fixture();await assert.rejects(executeRoomTurn({...f,generator:async()=>({text:'too expensive',usage:{input_tokens:999999}}),moderator:async()=>({allowed:true})}),/ROOM_USAGE_EXCEEDS_RESERVATION/);
 const turn=[...f.store.companionRoomTurns.values()][0],receipt=Object.values(turn.usage_receipts)[0];assert.equal(turn.state,'CANCELLED');assert.equal(receipt.state,'SETTLED');assert.equal(receipt.reported_input_tokens,999999);assert.equal(receipt.usage_discrepancy,'EXCEEDS_RESERVATION');assert.equal(currentDailyChatUsage(f.store,f.accountId).reserved_input_tokens,0);assert.equal(f.store.companionRoomMessages.size,1);
});

test('runtime pinned to old turn never generates a replacement user turn',async()=>{
 const f=fixture(),old=[...f.store.companionRoomTurns.values()][0];
 acceptRoomInput(f.store,{...f,clientActionId:'new',text:'new user turn'});let calls=0;
 assert.equal(await executeRoomTurn({...f,turnId:old.turn_id,generator:async()=>{calls++;return {text:'wrong'};},moderator:async()=>({allowed:true})}),null);assert.equal(calls,0);
});
test('duplicate in-flight execute does not generate or reserve a second attempt',async()=>{
 const f=fixture();let release,started;const entered=new Promise(r=>started=r),wait=new Promise(r=>release=r);let calls=0;
 const options={...f,generator:async()=>{calls++;started();await wait;return {text:'one',usage:{input_tokens:1}};},moderator:async()=>({allowed:true})};
 const running=executeRoomTurn(options);await entered;await assert.rejects(executeRoomTurn(options),/ROOM_USAGE_RECONCILIATION_REQUIRED/);release();await running;assert.equal(calls,1);assert.equal(currentDailyChatUsage(f.store,f.accountId).chat_rounds,1);
});

test('room persona freezes approved profile across updates but revoked snapshots cannot commit',async()=>{
 for(const revoke of [false,true]){
  const f=fixture();const c=f.store.characters.get('a');c.persona_history[0].persona.relationship_to_user='secret-private';
  const task=executeRoomTurn({...f,generator:async input=>{assert.equal(input.speaker.persona.personality,'calm');assert.equal(input.speaker.persona_version,1);assert.equal(JSON.stringify(input).includes('secret-private'),false);c.persona_history[0].state=revoke?'REJECTED':'RETIRED';c.active_persona_version=2;c.persona_history.push({version:2,state:'STABLE',persona:{personality:'new'}});return {text:'snapshot reply',usage:{input_tokens:1}};},moderator:async()=>({allowed:true})});
  if(revoke)await assert.rejects(task,/ROOM_PERSONA_UNAVAILABLE/);else assert.equal((await task).text,'snapshot reply');
  assert.equal(currentDailyChatUsage(f.store,f.accountId).reserved_input_tokens,0);
 }
});
test('real room streaming publishes moderated preview before final commit and stop rejects next delta',async()=>{
 for(const stop of [false,true]){const f=fixture(),{RoomReplyStreams}=require('../src/domain/room-reply-stream'),streams=new RoomReplyStreams();let saw=false;
 const operation=executeRoomTurn({...f,replyStreams:streams,generator:async()=>assert.fail('not real streaming'),moderator:async()=>({allowed:true}),streamingGenerator:async(input,push)=>{await push('先说一句。');const row=[...streams.streams.values()][0];assert.equal(streams.read(row.stream_id,f.accountId).events[0].payload.text,'先说一句。');assert.equal([...f.store.companionRoomMessages.values()].filter(m=>m.actor==='CHARACTER').length,0);saw=true;if(stop)stopRoom(f.store,f);await push('再说一句。');return{text:'先说一句。再说一句。'};}});
 if(stop)await assert.rejects(operation);else assert.equal((await operation).text,'先说一句。再说一句。');assert.ok(saw);assert.equal(streams.streams.size,0);
 }
});
test('stream capacity rejection cancels the turn without charging or leaving a reservation',async()=>{
 const f=fixture(),{RoomReplyStreams}=require('../src/domain/room-reply-stream');const streams=new RoomReplyStreams({maxStreams:0});let calls=0;
 await assert.rejects(executeRoomTurn({...f,replyStreams:streams,generator:async()=>{calls++;},streamingGenerator:async()=>{calls++;},moderator:async()=>({allowed:true})}),/ROOM_GENERATION_FAILED/);
 const turn=[...f.store.companionRoomTurns.values()][0],usage=currentDailyChatUsage(f.store,f.accountId);
 assert.equal(calls,0);assert.equal(turn.state,'CANCELLED');assert.equal(usage.reserved_input_tokens,0);assert.equal(usage.billed_input_tokens,0);assert.equal(usage.chat_rounds,0);
});
test('failed final transaction discards temporary preview and preserves reconciliation receipt',async()=>{
 const f=fixture(),{RoomReplyStreams}=require('../src/domain/room-reply-stream'),streams=new RoomReplyStreams();let failCommit=false,moderations=0;
 f.store.withAccountTransaction=async(_account,operation)=>{if(failCommit)throw Error('DATABASE_UNAVAILABLE');return operation(f.store);};
 await assert.rejects(executeRoomTurn({...f,replyStreams:streams,generator:async()=>assert.fail('stream expected'),streamingGenerator:async(_input,push)=>{await push('临时回复');return{text:'临时回复',usage:{input_tokens:1}};},moderator:async()=>{if(++moderations===2)failCommit=true;return{allowed:true};}}),/DATABASE_UNAVAILABLE/);
 assert.equal(streams.streams.size,0);const turn=[...f.store.companionRoomTurns.values()][0];assert.equal(Object.values(turn.usage_receipts)[0].state,'RESERVED');assert.equal([...f.store.companionRoomMessages.values()].filter(m=>m.actor==='CHARACTER').length,0);
});
test('input moderation denial prevents model invocation and releases reservation',async()=>{
 const f=fixture();let calls=0;
 await assert.rejects(executeRoomTurn({...f,inputModerator:async(_input,meta)=>{assert.equal(meta.accountId,f.accountId);return{allowed:false};},generator:async()=>{calls++;},moderator:async()=>({allowed:true})}),/ROOM_INPUT_REJECTED/);
 assert.equal(calls,0);const usage=currentDailyChatUsage(f.store,f.accountId);assert.equal(usage.reserved_input_tokens,0);assert.equal(usage.chat_rounds,0);
});
test('input REVIEW metadata is recorded before generation without message text',async()=>{
 const f=fixture(),reviews=[{decision:'REVIEW',provider_request_id:'safe-id',policy_version:'v1'}];
 const message=await executeRoomTurn({...f,inputModerator:async()=>({allowed:true,reviews}),generator:async()=>{const turn=[...f.store.companionRoomTurns.values()][0];assert.deepEqual(turn.input_moderation_reviews,reviews);assert.doesNotMatch(JSON.stringify(turn.input_moderation_reviews),/周末/);return{text:'ok'};},moderator:async()=>({allowed:true})});assert.equal(message.text,'ok');
});
test('stopping while input moderation runs prevents a late model call',async()=>{
 const f=fixture();let calls=0;
 await assert.rejects(executeRoomTurn({...f,inputModerator:async()=>{stopRoom(f.store,f);return{allowed:true};},generator:async()=>{calls++;},moderator:async()=>({allowed:true})}));
 assert.equal(calls,0);const usage=currentDailyChatUsage(f.store,f.accountId);assert.equal(usage.reserved_input_tokens,0);assert.equal(usage.chat_rounds,0);
});
