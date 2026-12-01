'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{Pool}=require('pg');
const {persistRoomCall,decodeRoomCall}=require('../src/persistence/postgres-room-calls');
const url=process.env.QIYU_JOURNAL_PG_URL;
test('089 shares one database slot between single and room calls, with RLS and room CAS',{skip:!url&&'dedicated PG absent'},async()=>{
 const parsed=new URL(url);assert.equal(parsed.hostname,'127.0.0.1');assert.match(parsed.pathname,/^\/qiyu_activities_test_journal/);const pool=new Pool({connectionString:url});
 try{
 await pool.query('SELECT kind,room_version FROM call_sessions LIMIT 0');
 const account=randomUUID(),character=randomUUID(),conversation=randomUUID(),roomId=randomUUID();
 await pool.query('INSERT INTO accounts(account_id) VALUES($1)',[account]);await pool.query('INSERT INTO characters(character_id,account_id) VALUES($1,$2)',[character,account]);
 await pool.query('INSERT INTO account_interaction_controls(account_id) VALUES($1)',[account]);
 await pool.query("INSERT INTO required_notices(account_id,type,notice_version,displayed_at) VALUES($1,'AI_IDENTITY','test',now())",[account]);
 await pool.query("INSERT INTO conversations(conversation_id,account_id,character_id,retention_expires_at) VALUES($1,$2,$3,now()+interval '1 day')",[conversation,account,character]);
 await pool.query("INSERT INTO companion_rooms(room_id,account_id,state,epoch,version,payload_json) VALUES($1,$2,'ACTIVE',1,1,'{}')",[roomId,account]);
 const makeRoom=()=>({call_id:randomUUID(),account_id:account,room_id:roomId,kind:'ROOM',state:'ACTIVE',end_reason:null,started_at:new Date().toISOString(),ended_at:null,last_activity_at:new Date().toISOString(),turn_count:0,interrupted_turn_count:0,asr_seconds_used:0,tts_seconds_used:0,epoch:1,members:[],current:null});
 const transact=async fn=>{const c=await pool.connect();try{await c.query('BEGIN');await c.query('SET LOCAL ROLE qiyu_app');await c.query("SELECT set_config('app.account_id',$1,true)",[account]);await c.query('SELECT account_id FROM accounts WHERE account_id=$1 FOR UPDATE',[account]);const value=await fn(c);await c.query('COMMIT');return value;}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}};
 const single=c=>c.query("INSERT INTO call_sessions(call_id,account_id,conversation_id,character_id,state) VALUES($1,$2,$3,$4,'ACTIVE')",[randomUUID(),account,conversation,character]);
 // Both transactions start concurrently and use the same account lock; the
 // original partial unique index remains the last line of defense.
 const attempts=await Promise.allSettled([transact(single),transact(c=>persistRoomCall(c,makeRoom()))]);
 assert.equal(attempts.filter(r=>r.status==='fulfilled').length,1);assert.match(attempts.find(r=>r.status==='rejected').reason.code,/23505|CALL_ALREADY_ACTIVE/);
 assert.equal((await pool.query("SELECT count(*)::int n FROM call_sessions WHERE account_id=$1 AND state='ACTIVE'",[account])).rows[0].n,1);
 await pool.query("UPDATE call_sessions SET state='ENDED',ended_at=now(),end_reason='USER_HANGUP' WHERE account_id=$1",[account]);
 const room=makeRoom();await transact(c=>persistRoomCall(c,room));
 await assert.rejects(transact(single),e=>e.code==='23505');
 const previous=decodeRoomCall((await pool.query('SELECT * FROM call_sessions WHERE call_id=$1',[room.call_id])).rows[0]);assert.equal(previous.kind,'ROOM');assert.equal(previous.room_version,1);
 room.epoch=2;await transact(c=>persistRoomCall(c,room,previous));await assert.rejects(transact(c=>persistRoomCall(c,room,previous)),/VERSION_CONFLICT/);
 const {PostgresStore}=require('../src/persistence/postgres-store');
 const store=new PostgresStore({pool});
 await store.withAccountTransaction(account,s=>{const loaded=s.callSessions.get(room.call_id);assert.equal(loaded.kind,'ROOM');assert.equal(loaded.epoch,2);loaded.epoch=3;},{lockMemory:true});
 const updated=(await pool.query('SELECT * FROM call_sessions WHERE call_id=$1',[room.call_id])).rows[0];assert.equal(updated.room_payload_json.epoch,3);assert.equal(Number(updated.room_version),3);
 const other=await pool.connect();try{await other.query('BEGIN');await other.query('SET LOCAL ROLE qiyu_app');await other.query("SELECT set_config('app.account_id',$1,true)",[randomUUID()]);assert.equal((await other.query('SELECT * FROM call_sessions WHERE call_id=$1',[room.call_id])).rows.length,0);await other.query('ROLLBACK');}finally{other.release();}
 await assert.rejects(transact(c=>c.query("INSERT INTO call_sessions(call_id,account_id,state) VALUES($1,$2,'ACTIVE')",[randomUUID(),account])),e=>e.code==='23514');
 await transact(c=>c.query('DELETE FROM companion_rooms WHERE room_id=$1 AND account_id=$2',[roomId,account]));
 assert.equal((await pool.query('SELECT * FROM call_sessions WHERE call_id=$1',[room.call_id])).rows.length,0);
 }finally{await pool.end();}
});
