'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{Pool}=require('pg');
const {PostgresStore}=require('../src/persistence/postgres-store');
const {createRoom}=require('../src/domain/room-service');
const {createRoomCall}=require('../src/domain/room-call');
const {createCall}=require('../src/domain/call-session');
const {changeCharacterState}=require('../src/domain/character-lifecycle');
const url=process.env.QIYU_ROOMS_PG_URL;
test('089 real PG archive room member ends shared call and releases single-call slot',{skip:!url&&'dedicated local PG required'},async()=>{
 const parsed=new URL(url);assert.equal(parsed.hostname,'127.0.0.1');assert.equal(parsed.pathname,'/qiyu_activities_test_rooms');
 const pool=new Pool({connectionString:url}),store=new PostgresStore({pool}),accountId=randomUUID(),ids=[randomUUID(),randomUUID()],conversationId=randomUUID();
 try{
 await pool.query('INSERT INTO accounts(account_id) VALUES($1)',[accountId]);await pool.query('INSERT INTO account_interaction_controls(account_id) VALUES($1)',[accountId]);await pool.query("INSERT INTO required_notices(account_id,type,notice_version,displayed_at) VALUES($1,'AI_IDENTITY','test',now())",[accountId]);
 for(const id of ids)await pool.query('INSERT INTO characters(character_id,account_id) VALUES($1,$2)',[id,accountId]);
 await pool.query("INSERT INTO conversations(conversation_id,account_id,character_id,retention_expires_at) VALUES($1,$2,$3,now()+interval '1 day')",[conversationId,accountId,ids[1]]);
 const room=await store.withAccountTransaction(accountId,s=>createRoom(s,{accountId,characterIds:ids}),{lockMemory:true});
 const call=await store.withAccountTransaction(accountId,s=>createRoomCall(s,{accountId,roomId:room.room_id,voices:ids.map(id=>({speaker_id:id,voice_id:`synthetic-${id}`}))}),{lockMemory:true,roomScope:{roomId:room.room_id}});
 await assert.rejects(store.withAccountTransaction(accountId,s=>createCall(s,{accountId,conversationId,characterId:ids[1]}),{lockMemory:true}),{code:'CALL_ALREADY_ACTIVE'});
 await store.withAccountTransaction(accountId,s=>changeCharacterState(s,accountId,ids[0],'archive',s.characters.get(ids[0]).version),{lockMemory:true});
 const ended=(await pool.query('SELECT state,room_payload_json,room_version FROM call_sessions WHERE call_id=$1',[call.call_id])).rows[0];assert.equal(ended.state,'ENDED');assert.equal(ended.room_payload_json.epoch,call.epoch+1);assert.equal(ended.room_payload_json.current,null);assert.equal(ended.room_payload_json.playback_state,'ENDED');
 assert.equal((await pool.query('SELECT state FROM companion_rooms WHERE room_id=$1',[room.room_id])).rows[0].state,'CANCELLED');
 const single=await store.withAccountTransaction(accountId,s=>createCall(s,{accountId,conversationId,characterId:ids[1]}),{lockMemory:true});
 const active=(await pool.query("SELECT call_id,kind FROM call_sessions WHERE account_id=$1 AND state='ACTIVE'",[accountId])).rows;assert.equal(active.length,1);assert.equal(active[0].call_id,single.call_id);assert.equal(active[0].kind,'SINGLE');
 }finally{await pool.end();}
});
