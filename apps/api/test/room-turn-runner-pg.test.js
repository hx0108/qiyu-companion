'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{Pool}=require('pg');
const {PostgresStore}=require('../src/persistence/postgres-store');
const {createRoom,acceptRoomInput,stopRoom}=require('../src/domain/room-service');
const {executeRoomTurn}=require('../src/domain/room-turn-runner');
const url=process.env.QIYU_ROOMS_PG_URL;
test('real PG room runner persists quota and stop rejects late content',{skip:!url&&'dedicated PG required'},async()=>{
 const parsed=new URL(url);assert.equal(parsed.hostname,'127.0.0.1');assert.equal(parsed.pathname,'/qiyu_activities_test_rooms');
 const pool=new Pool({connectionString:url}),store=new PostgresStore({pool}),accountId=randomUUID(),ids=[randomUUID(),randomUUID()];
 try{
 await pool.query('INSERT INTO accounts(account_id) VALUES($1)',[accountId]);await pool.query('INSERT INTO account_interaction_controls(account_id) VALUES($1)',[accountId]);await pool.query("INSERT INTO required_notices(account_id,type,notice_version,displayed_at) VALUES($1,'AI_IDENTITY','test',now())",[accountId]);
 for(const id of ids){await pool.query('INSERT INTO characters(character_id,account_id,active_persona_version) VALUES($1,$2,1)',[id,accountId]);await pool.query("INSERT INTO persona_versions(character_id,account_id,version,state,persona_json) VALUES($1,$2,1,'STABLE','{}')",[id,accountId]);}
 const room=await store.withAccountTransaction(accountId,s=>{const r=createRoom(s,{accountId,characterIds:ids});acceptRoomInput(s,{accountId,roomId:r.room_id,clientActionId:'input',text:'synthetic input'});return r;},{lockMemory:true});
 const f={store,accountId,roomId:room.room_id,moderator:async()=>({allowed:true})};
 const first=await executeRoomTurn({...f,generator:async()=>({text:'synthetic room answer',usage:{input_tokens:10}})});assert.equal(first.actor,'CHARACTER');
 let release,announce;const entered=new Promise(r=>{announce=r;}),blocked=new Promise(r=>{release=r;});
 const running=executeRoomTurn({...f,generator:async()=>{announce();await blocked;return {text:'late',usage:{input_tokens:12}};}});await entered;
 await store.withAccountTransaction(accountId,s=>stopRoom(s,{accountId,roomId:room.room_id}),{lockMemory:true,roomScope:{roomId:room.room_id}});
 release();await assert.rejects(running,{code:'ROOM_TURN_STALE'});
 assert.equal(Number((await pool.query('SELECT count(*) AS n FROM companion_room_messages WHERE room_id=$1',[room.room_id])).rows[0].n),2);
 await store.withAccountTransaction(accountId,s=>{const rows=[...s.dailyChatUsage.values()];assert.equal(rows.length,1);assert.equal(rows[0].chat_rounds,2);assert.equal(rows[0].billed_input_tokens,22);assert.equal(rows[0].reserved_input_tokens,0);},{lockDailyUsage:true});
 const receipts=(await pool.query('SELECT payload_json FROM companion_room_turns WHERE room_id=$1',[room.room_id])).rows[0].payload_json.usage_receipts;assert.deepEqual(Object.values(receipts).map(r=>r.state),['SETTLED','SETTLED']);
 await store.withAccountTransaction(accountId,s=>acceptRoomInput(s,{accountId,roomId:room.room_id,clientActionId:'stream-capacity',text:'capacity test'}),{lockMemory:true,roomScope:{roomId:room.room_id}});
 const {RoomReplyStreams}=require('../src/domain/room-reply-stream');let capacityCalls=0;
 await assert.rejects(executeRoomTurn({...f,replyStreams:new RoomReplyStreams({maxStreams:0}),generator:async()=>{capacityCalls++;},streamingGenerator:async()=>{capacityCalls++;}}),{code:'ROOM_GENERATION_FAILED'});
 const capacityTurn=(await pool.query("SELECT payload_json FROM companion_room_turns WHERE room_id=$1 AND payload_json->>'error_code'='ROOM_GENERATION_FAILED'",[room.room_id])).rows;assert.equal(capacityTurn.length,1);assert.equal(capacityTurn[0].payload_json.state,'CANCELLED');assert.equal(Object.values(capacityTurn[0].payload_json.usage_receipts)[0].state,'SETTLED');assert.equal(capacityCalls,0);
 await store.withAccountTransaction(accountId,s=>{const usage=[...s.dailyChatUsage.values()][0];assert.equal(usage.chat_rounds,2);assert.equal(usage.billed_input_tokens,22);assert.equal(usage.reserved_input_tokens,0);},{lockDailyUsage:true});
 await store.withAccountTransaction(accountId,s=>{for(const usage of s.dailyChatUsage.values())usage.chat_rounds=100;acceptRoomInput(s,{accountId,roomId:room.room_id,clientActionId:'quota-full',text:'must not generate'});},{lockDailyUsage:true,roomScope:{roomId:room.room_id}});
 let providerCalls=0;const providers={room:{generator:async()=>{providerCalls++;return{text:'forbidden'};},moderator:async()=>({allowed:true})}};
 const {runInteractionWorkerOnce}=require('../src/domain/interaction-worker');const config={enabled:true,environment:'development',accountIds:[accountId],batch:5};
 await runInteractionWorkerOnce({pool,store,config,providers});
 const denied=(await pool.query("SELECT payload_json FROM companion_room_turns WHERE room_id=$1 AND payload_json->>'error_code'='DAILY_CHAT_LIMIT_REACHED'",[room.room_id])).rows;assert.equal(denied.length,1);assert.equal(denied[0].payload_json.state,'CANCELLED');
 assert.equal((await pool.query("SELECT count(*) FROM companion_room_events WHERE room_id=$1 AND type='turn.failed' AND payload_json->'payload'->>'error_code'='DAILY_CHAT_LIMIT_REACHED'",[room.room_id])).rows[0].count,'1');
 assert.equal(Number((await pool.query('SELECT reserved_input_tokens FROM daily_chat_usage WHERE account_id=$1',[accountId])).rows[0].reserved_input_tokens),0);assert.equal(providerCalls,0);
 assert.equal((await runInteractionWorkerOnce({pool,store,config,providers})).receipts.length,0);assert.equal(providerCalls,0);
 }finally{await pool.end();}
});
test('PG final transaction failure keeps receipt for one-time recovery and removes stream',{skip:!url&&'dedicated PG required'},async()=>{
 const parsed=new URL(url);assert.equal(parsed.hostname,'127.0.0.1');assert.equal(parsed.pathname,'/qiyu_activities_test_rooms');
 const pool=new Pool({connectionString:url}),store=new PostgresStore({pool}),accountId=randomUUID(),ids=[randomUUID(),randomUUID()];
 try{
  await pool.query('INSERT INTO accounts(account_id) VALUES($1)',[accountId]);await pool.query('INSERT INTO account_interaction_controls(account_id) VALUES($1)',[accountId]);await pool.query("INSERT INTO required_notices(account_id,type,notice_version,displayed_at) VALUES($1,'AI_IDENTITY','test',now())",[accountId]);
  for(const id of ids){await pool.query('INSERT INTO characters(character_id,account_id,active_persona_version) VALUES($1,$2,1)',[id,accountId]);await pool.query("INSERT INTO persona_versions(character_id,account_id,version,state,persona_json) VALUES($1,$2,1,'STABLE','{}')",[id,accountId]);}
  const room=await store.withAccountTransaction(accountId,s=>{const r=createRoom(s,{accountId,characterIds:ids});acceptRoomInput(s,{accountId,roomId:r.room_id,clientActionId:'failure',text:'synthetic'});return r;},{lockMemory:true});
  const turnId=(await pool.query('SELECT turn_id FROM companion_room_turns WHERE room_id=$1',[room.room_id])).rows[0].turn_id;
  let fail=false,moderations=0,calls=0;const wrapped={withAccountTransaction:(...args)=>fail?Promise.reject(Error('DATABASE_UNAVAILABLE')):store.withAccountTransaction(...args)};
  const {RoomReplyStreams}=require('../src/domain/room-reply-stream'),streams=new RoomReplyStreams();
  await assert.rejects(executeRoomTurn({store:wrapped,accountId,roomId:room.room_id,turnId,replyStreams:streams,generator:async()=>assert.fail('stream expected'),streamingGenerator:async(_input,push)=>{calls++;await push('synthetic reply');return{text:'synthetic reply',usage:{input_tokens:1}};},moderator:async()=>{if(++moderations===2)fail=true;return{allowed:true};}}),/DATABASE_UNAVAILABLE/);
  assert.equal(streams.streams.size,0);let turn=(await pool.query('SELECT payload_json FROM companion_room_turns WHERE turn_id=$1',[turnId])).rows[0].payload_json;const receipt=Object.values(turn.usage_receipts)[0];assert.equal(receipt.state,'RESERVED');assert.equal(turn.state,'LEASED');
  const {runInteractionWorkerOnce}=require('../src/domain/interaction-worker');const args={pool,store,config:{enabled:true,environment:'development',accountIds:[accountId],batch:5,reconcileRoomTurns:true},now:receipt.expires_at+1};
  const first=await runInteractionWorkerOnce(args);assert.equal(first.receipts.length,1);assert.equal(first.receipts[0].state,'RECONCILED');assert.equal((await runInteractionWorkerOnce(args)).receipts.length,0);turn=(await pool.query('SELECT payload_json FROM companion_room_turns WHERE turn_id=$1',[turnId])).rows[0].payload_json;
  assert.equal(turn.state,'CANCELLED');assert.equal(Object.values(turn.usage_receipts)[0].state,'SETTLED');assert.equal(Number((await pool.query('SELECT reserved_input_tokens FROM daily_chat_usage WHERE account_id=$1',[accountId])).rows[0].reserved_input_tokens),0);assert.equal(calls,1);
  assert.equal((await pool.query('SELECT count(*) FROM companion_room_messages WHERE room_id=$1 AND speaker_character_id IS NOT NULL',[room.room_id])).rows[0].count,'0');
 }finally{await pool.end();}
});
test('PG input moderation runs without account lock and denial releases the reservation',{skip:!url&&'dedicated PG required'},async()=>{
 const parsed=new URL(url);assert.equal(parsed.hostname,'127.0.0.1');assert.equal(parsed.pathname,'/qiyu_activities_test_rooms');
 const pool=new Pool({connectionString:url}),store=new PostgresStore({pool}),accountId=randomUUID(),ids=[randomUUID(),randomUUID()];
 try{
  await pool.query('INSERT INTO accounts(account_id) VALUES($1)',[accountId]);await pool.query('INSERT INTO account_interaction_controls(account_id) VALUES($1)',[accountId]);await pool.query("INSERT INTO required_notices(account_id,type,notice_version,displayed_at) VALUES($1,'AI_IDENTITY','test',now())",[accountId]);
  for(const id of ids){await pool.query('INSERT INTO characters(character_id,account_id,active_persona_version) VALUES($1,$2,1)',[id,accountId]);await pool.query("INSERT INTO persona_versions(character_id,account_id,version,state,persona_json) VALUES($1,$2,1,'STABLE','{}')",[id,accountId]);}
  const room=await store.withAccountTransaction(accountId,s=>{const r=createRoom(s,{accountId,characterIds:ids});acceptRoomInput(s,{accountId,roomId:r.room_id,clientActionId:'review',text:'synthetic'});return r;},{lockMemory:true});let calls=0;
  await assert.rejects(executeRoomTurn({store,accountId,roomId:room.room_id,inputModerator:async(_input,meta)=>{assert.equal(meta.accountId,accountId);const client=await pool.connect();try{await client.query('BEGIN');await client.query('SET LOCAL ROLE qiyu_app');await client.query("SELECT set_config('app.account_id',$1,true)",[accountId]);await client.query('SELECT account_id FROM accounts WHERE account_id=$1 FOR UPDATE NOWAIT',[accountId]);await client.query('ROLLBACK');}finally{client.release();}return{allowed:false};},generator:async()=>{calls++;},moderator:async()=>({allowed:true})}),{code:'ROOM_INPUT_REJECTED'});
  assert.equal(calls,0);const usage=(await pool.query('SELECT chat_rounds,reserved_input_tokens,billed_input_tokens FROM daily_chat_usage WHERE account_id=$1',[accountId])).rows[0];assert.equal(Number(usage.chat_rounds),0);assert.equal(Number(usage.reserved_input_tokens),0);assert.equal(Number(usage.billed_input_tokens),0);
 }finally{await pool.end();}
});
test('PG input REVIEW is persisted without text before model invocation',{skip:!url&&'dedicated PG required'},async()=>{
 const parsed=new URL(url);assert.equal(parsed.hostname,'127.0.0.1');assert.equal(parsed.pathname,'/qiyu_activities_test_rooms');const pool=new Pool({connectionString:url}),store=new PostgresStore({pool}),accountId=randomUUID(),ids=[randomUUID(),randomUUID()];
 try{
  await pool.query('INSERT INTO accounts(account_id) VALUES($1)',[accountId]);await pool.query('INSERT INTO account_interaction_controls(account_id) VALUES($1)',[accountId]);await pool.query("INSERT INTO required_notices(account_id,type,notice_version,displayed_at) VALUES($1,'AI_IDENTITY','test',now())",[accountId]);
  for(const id of ids){await pool.query('INSERT INTO characters(character_id,account_id,active_persona_version) VALUES($1,$2,1)',[id,accountId]);await pool.query("INSERT INTO persona_versions(character_id,account_id,version,state,persona_json) VALUES($1,$2,1,'STABLE','{}')",[id,accountId]);}
  const room=await store.withAccountTransaction(accountId,s=>{const r=createRoom(s,{accountId,characterIds:ids});acceptRoomInput(s,{accountId,roomId:r.room_id,clientActionId:'review',text:'synthetic review source'});return r;},{lockMemory:true});
  const reviews=[{decision:'REVIEW',provider_request_id:'synthetic-request',policy_version:'test-v1'}];let calls=0;
  await executeRoomTurn({store,accountId,roomId:room.room_id,inputModerator:async()=>({allowed:true,reviews}),generator:async()=>{calls++;const row=(await pool.query('SELECT payload_json FROM companion_room_turns WHERE room_id=$1',[room.room_id])).rows[0].payload_json;assert.deepEqual(row.input_moderation_reviews,reviews);assert.doesNotMatch(JSON.stringify(row.input_moderation_reviews),/synthetic review source/);return{text:'synthetic reply',usage:{input_tokens:1}};},moderator:async()=>({allowed:true})});assert.equal(calls,1);
 }finally{await pool.end();}
});

