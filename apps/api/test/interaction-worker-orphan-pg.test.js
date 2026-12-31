'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{Pool}=require('pg');
const {PostgresStore}=require('../src/persistence/postgres-store');
const {createRoom,acceptRoomInput,claimRoomTurn,stopRoom}=require('../src/domain/room-service');
const {reserveDailyChatUsage}=require('../src/domain/daily-chat-usage');
const {runInteractionWorkerOnce}=require('../src/domain/interaction-worker');
const url=process.env.QIYU_ROOMS_PG_URL;
for(const interruption of ['stop','archive'])test(`real PG worker reconciles ${interruption} orphan reservation exactly once without generation`,{skip:!url&&'dedicated local PG required'},async()=>{
 const parsed=new URL(url);assert.equal(parsed.hostname,'127.0.0.1');assert.equal(parsed.pathname,'/qiyu_activities_test_rooms');
 const pool=new Pool({connectionString:url}),store=new PostgresStore({pool}),accountId=randomUUID(),ids=[randomUUID(),randomUUID()],now=Date.now();
 try{
 await pool.query('INSERT INTO accounts(account_id) VALUES($1)',[accountId]);await pool.query('INSERT INTO account_interaction_controls(account_id) VALUES($1)',[accountId]);await pool.query("INSERT INTO required_notices(account_id,type,notice_version,displayed_at) VALUES($1,'AI_IDENTITY','test',now())",[accountId]);
 for(const id of ids){await pool.query('INSERT INTO characters(character_id,account_id,active_persona_version) VALUES($1,$2,1)',[id,accountId]);await pool.query("INSERT INTO persona_versions(character_id,account_id,version,state,persona_json) VALUES($1,$2,1,'STABLE','{}')",[id,accountId]);}
 const room=await store.withAccountTransaction(accountId,s=>{const r=createRoom(s,{accountId,characterIds:ids});acceptRoomInput(s,{accountId,roomId:r.room_id,clientActionId:'input',text:'synthetic input'});return r;},{lockMemory:true});
 await store.withAccountTransaction(accountId,s=>{
  const lease=claimRoomTurn(s,{accountId,roomId:room.room_id,workerId:'crashed-worker',now,leaseMs:1000});
  const reservation=reserveDailyChatUsage(s,{accountId,estimatedInputTokens:100});
  s.companionRoomTurns.get(lease.turn_id).usage_receipts={[lease.lease_token]:{state:'RESERVED',reservation,expires_at:lease.lease_until}};
 },{lockMemory:true,lockDailyUsage:true,roomScope:{roomId:room.room_id}});
 await store.withAccountTransaction(accountId,s=>{
  if(interruption==='stop')stopRoom(s,{accountId,roomId:room.room_id});
  else{const c=s.characters.get(ids[0]);c.status='ARCHIVED';c.active_slot=null;c.version++;}
 },{lockMemory:true,roomScope:{roomId:room.room_id}});
 let calls=0;const options={pool,store,config:{enabled:true,environment:'development',accountIds:[accountId],batch:1},providers:{room:{generator:async()=>{calls++;throw Error('must not generate');},moderator:async()=>({allowed:true})}},now:now+2000};
 const first=await runInteractionWorkerOnce(options);assert.equal(first.receipts.length,1);assert.equal(first.receipts[0].kind,'ROOM_RECONCILE');assert.equal(first.receipts[0].state,'RECONCILED');
 const second=await runInteractionWorkerOnce(options);assert.equal(second.receipts.length,0);assert.equal(calls,0);
 await store.withAccountTransaction(accountId,s=>{const usage=[...s.dailyChatUsage.values()][0];assert.equal(usage.chat_rounds,1);assert.equal(usage.billed_input_tokens,100);assert.equal(usage.reserved_input_tokens,0);},{lockDailyUsage:true});
 const turn=(await pool.query('SELECT payload_json FROM companion_room_turns WHERE room_id=$1',[room.room_id])).rows[0].payload_json;assert.equal(turn.state,'CANCELLED');assert.equal(Object.values(turn.usage_receipts)[0].state,'SETTLED');
 assert.equal(Number((await pool.query('SELECT count(*) AS n FROM companion_room_messages WHERE room_id=$1',[room.room_id])).rows[0].n),1);
 }finally{await pool.end();}
});
