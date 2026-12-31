'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{Pool}=require('pg');
const {PostgresStore}=require('../src/persistence/postgres-store');
const {createRoom,acceptRoomInput,claimRoomTurn}=require('../src/domain/room-service');
const {reserveDailyChatUsage}=require('../src/domain/daily-chat-usage');
const {reconcileRoomTurnUsage}=require('../src/domain/room-turn-runner');
const url=process.env.QIYU_JOURNAL_PG_URL;
test('real PG reconciles yesterday room reservation without charging today or double settlement',{skip:!url&&'dedicated PG absent'},async()=>{
 const parsed=new URL(url);assert.equal(parsed.hostname,'127.0.0.1');assert.match(parsed.pathname,/^\/qiyu_activities_test_journal/);const pool=new Pool({connectionString:url}),store=new PostgresStore({pool});
 try{const accountId=randomUUID(),ids=[randomUUID(),randomUUID()];await pool.query('INSERT INTO accounts(account_id) VALUES($1)',[accountId]);await pool.query('INSERT INTO account_interaction_controls(account_id) VALUES($1)',[accountId]);await pool.query("INSERT INTO required_notices(account_id,type,notice_version,displayed_at) VALUES($1,'AI_IDENTITY','test',now())",[accountId]);for(const id of ids)await pool.query('INSERT INTO characters(character_id,account_id) VALUES($1,$2)',[id,accountId]);
 const yesterday=new Date(Date.now()-86400000);
 const fixture=await store.withAccountTransaction(accountId,s=>{
 const room=createRoom(s,{accountId,characterIds:ids});acceptRoomInput(s,{accountId,roomId:room.room_id,clientActionId:'midnight',text:'synthetic'});
 const lease=claimRoomTurn(s,{accountId,roomId:room.room_id,workerId:'midnight',now:yesterday.getTime()});
 const reservation=reserveDailyChatUsage(s,{accountId,now:yesterday});const turn=s.companionRoomTurns.get(lease.turn_id);turn.usage_receipts={[lease.lease_token]:{state:'RESERVED',reservation,expires_at:lease.lease_until}};
 return {roomId:room.room_id,turnId:turn.turn_id,reservation};},{lockMemory:true,lockDailyUsage:true});
 const options={store,accountId,roomId:fixture.roomId,turnId:fixture.turnId};assert.equal((await reconcileRoomTurnUsage(options)).settled,1);assert.equal((await reconcileRoomTurnUsage(options)).settled,0);
 const rows=(await pool.query('SELECT usage_date::text,chat_rounds,reserved_input_tokens,billed_input_tokens FROM daily_chat_usage WHERE account_id=$1',[accountId])).rows;
 const old=rows.find(r=>r.usage_date===fixture.reservation.usage_date);assert.equal(Number(old.reserved_input_tokens),0);assert.equal(Number(old.billed_input_tokens),fixture.reservation.reservation_tokens);
 for(const row of rows.filter(r=>r!==old))assert.equal(Number(row.billed_input_tokens),0);
 }finally{await pool.end();}
});
