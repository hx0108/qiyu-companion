'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{Pool}=require('pg');
const {PostgresStore}=require('../src/persistence/postgres-store'),{createRoom,acceptRoomInput}=require('../src/domain/room-service');
const url=process.env.QIYU_ROOMS_PG_URL;
test('PG scoped temporary room stream disappears after stop',{skip:!url&&'dedicated PG required'},async t=>{
 const parsed=new URL(url);assert.equal(parsed.hostname,'127.0.0.1');assert.equal(parsed.pathname,'/qiyu_activities_test_rooms');
 const pool=new Pool({connectionString:url}),store=new PostgresStore({pool}),accountId=randomUUID(),ids=[randomUUID(),randomUUID()];
 let release,started;const blocked=new Promise(r=>{release=r;}),ready=new Promise(r=>{started=r;});
 t.after(async()=>{release();await pool.end();});
 await pool.query('INSERT INTO accounts(account_id) VALUES($1)',[accountId]);await pool.query('INSERT INTO account_interaction_controls(account_id) VALUES($1)',[accountId]);
 await pool.query("INSERT INTO required_notices(account_id,type,notice_version,displayed_at) VALUES($1,'AI_IDENTITY','test',now())",[accountId]);
 for(const id of ids){await pool.query('INSERT INTO characters(character_id,account_id,active_persona_version) VALUES($1,$2,1)',[id,accountId]);await pool.query("INSERT INTO persona_versions(character_id,account_id,version,state,persona_json) VALUES($1,$2,1,'STABLE','{}')",[id,accountId]);}
 const room=await store.withAccountTransaction(accountId,s=>{const r=createRoom(s,{accountId,characterIds:ids});acceptRoomInput(s,{accountId,roomId:r.room_id,clientActionId:'stream',text:'synthetic'});return r;},{lockMemory:true});
 const {createInteractionRuntime}=require('../src/domain/interaction-runtime');
 const runtime=createInteractionRuntime({store,providers:{room:{generator:async()=>({text:'unused'}),moderator:async()=>({allowed:true}),streamingGenerator:async(_input,push)=>{await push('PG 临时片段');started();await blocked;return{text:'PG 临时片段'};}}}});
 t.after(async()=>{release();await runtime.drain();runtime.close();});
 const turn=(await pool.query('SELECT turn_id FROM companion_room_turns WHERE room_id=$1',[room.room_id])).rows[0].turn_id;
 runtime.schedule('room',{accountId,roomId:room.room_id,turnId:turn});let timer;try{await Promise.race([ready,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('stream did not start')),5000);})]);}finally{clearTimeout(timer);}
 const streams=await store.withAccountTransaction(accountId,s=>runtime.readReplyStreams(s,{accountId,roomId:room.room_id}),{roomScope:{roomId:room.room_id}});
 assert.equal(streams[0].events[0].payload.text,'PG 临时片段');
 await store.withAccountTransaction(accountId,s=>require('../src/domain/room-service').stopRoom(s,{accountId,roomId:room.room_id}),{lockMemory:true,roomScope:{roomId:room.room_id}});
 assert.deepEqual(await store.withAccountTransaction(accountId,s=>runtime.readReplyStreams(s,{accountId,roomId:room.room_id}),{roomScope:{roomId:room.room_id}}),[]);
 release();await runtime.drain();assert.equal((await pool.query("SELECT count(*) FROM companion_room_messages WHERE room_id=$1 AND speaker_character_id IS NOT NULL",[room.room_id])).rows[0].count,'0');
});
test('PG HTTP exposes only active room previews to the owner',{skip:!url&&'dedicated PG required'},async t=>{
 const parsed=new URL(url);assert.equal(parsed.hostname,'127.0.0.1');assert.equal(parsed.pathname,'/qiyu_activities_test_rooms');
 const pool=new Pool({connectionString:url}),store=new PostgresStore({pool}),ids=[randomUUID(),randomUUID()];let release,started;
 const blocked=new Promise(r=>{release=r;}),ready=new Promise(r=>{started=r;});
 const {createApp}=require('../src/app');const server=createApp({store,interactionProviders:{room:{generator:async()=>({text:'unused'}),moderator:async()=>({allowed:true}),streamingGenerator:async(_input,push)=>{await push('PG HTTP 片段');started();await blocked;return{text:'PG HTTP 片段'};}}}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(async()=>{release();await server.interactionRuntime.drain();server.closeAllConnections();await new Promise(r=>server.close(r));await pool.end();});
 const request=async(path,body,token='dev-alice-token')=>{const r=await fetch(`http://127.0.0.1:${server.address().port}/api/v1${path}`,{method:body?'POST':'GET',headers:{authorization:`Bearer ${token}`,'content-type':'application/json','idempotency-key':randomUUID()},body:body?JSON.stringify(body):undefined});return{status:r.status,body:await r.json()};};
 const notices=(await request('/required-notices')).body.notices;for(const n of notices)await request(`/required-notices/${n.notice_id}/displayed`,{notice_version:n.notice_version});await request('/age/declarations',{date_of_birth:'1990-01-01',confirmed_18_plus:true});
 const accountId=store.resolveAccountId('acct_dev_alice');
 for(const id of ids){await pool.query('INSERT INTO characters(character_id,account_id,active_persona_version) VALUES($1,$2,1)',[id,accountId]);await pool.query("INSERT INTO persona_versions(character_id,account_id,version,state,persona_json) VALUES($1,$2,1,'STABLE','{}')",[id,accountId]);}
 const room=await store.withAccountTransaction(accountId,s=>{const r=createRoom(s,{accountId,characterIds:ids});acceptRoomInput(s,{accountId,roomId:r.room_id,clientActionId:randomUUID(),text:'synthetic'});return r;},{lockMemory:true});
 const turn=(await pool.query('SELECT turn_id FROM companion_room_turns WHERE room_id=$1',[room.room_id])).rows[0].turn_id;server.interactionRuntime.schedule('room',{accountId,roomId:room.room_id,turnId:turn});
 let timer;try{await Promise.race([ready,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('stream did not start')),5000);})]);}finally{clearTimeout(timer);}
 const preview=await request(`/rooms/${room.room_id}/reply-streams`);assert.equal(preview.status,200,JSON.stringify(preview));assert.equal(preview.body.streams[0].events[0].payload.text,'PG HTTP 片段');
 assert.equal((await request(`/rooms/${room.room_id}/reply-streams`,undefined,'dev-bob-token')).status,404);
 const current=(await request(`/rooms/${room.room_id}`)).body.room;assert.equal((await request(`/rooms/${room.room_id}/stop`,{expected_epoch:current.epoch})).status,200);assert.deepEqual((await request(`/rooms/${room.room_id}/reply-streams`)).body.streams,[]);
 release();await server.interactionRuntime.drain();assert.equal((await pool.query('SELECT count(*) FROM companion_room_messages WHERE room_id=$1 AND speaker_character_id IS NOT NULL',[room.room_id])).rows[0].count,'0');
});
