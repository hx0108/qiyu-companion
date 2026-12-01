'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{Pool}=require('pg');const {PostgresStore}=require('../src/persistence/postgres-store');const {createRoom,acceptRoomInput,stopRoom}=require('../src/domain/room-service');const {readRoomEvents}=require('../src/domain/room-events');const url=process.env.QIYU_JOURNAL_PG_URL;
test('090 real PG replays only scoped public events and commits messages/events atomically',{skip:!url&&'dedicated PG absent'},async()=>{
 const parsed=new URL(url);assert.equal(parsed.hostname,'127.0.0.1');assert.match(parsed.pathname,/^\/qiyu_activities_test_journal/);const pool=new Pool({connectionString:url}),store=new PostgresStore({pool});
 try{const accountId=randomUUID(),ids=[randomUUID(),randomUUID()];await pool.query('INSERT INTO accounts(account_id) VALUES($1)',[accountId]);await pool.query('INSERT INTO account_interaction_controls(account_id) VALUES($1)',[accountId]);await pool.query("INSERT INTO required_notices(account_id,type,notice_version,displayed_at) VALUES($1,'AI_IDENTITY','test',now())",[accountId]);for(const id of ids)await pool.query('INSERT INTO characters(character_id,account_id) VALUES($1,$2)',[id,accountId]);
 const room=await store.withAccountTransaction(accountId,s=>createRoom(s,{accountId,characterIds:ids}),{lockMemory:true});const command={accountId,roomId:room.room_id,clientActionId:'event-input',text:'synthetic secret'};
 for(let i=0;i<2;i++)await store.withAccountTransaction(accountId,s=>acceptRoomInput(s,command),{lockMemory:true,roomScope:{roomId:room.room_id,clientActionId:'event-input'}});
 const replay=()=>store.withAccountTransaction(accountId,s=>readRoomEvents(s,{accountId,roomId:room.room_id,afterSeq:0,limit:100}),{roomEventScope:{roomId:room.room_id,afterSeq:0,limit:100}});
 const page=await replay();assert.deepEqual(page.events.map(e=>e.event_seq),[1,2,3]);assert.equal(page.events.at(-1).type,'message.committed');assert.doesNotMatch(JSON.stringify(page),/synthetic secret|lease_token/);
 await assert.rejects(store.withAccountTransaction(accountId,s=>{stopRoom(s,{accountId,roomId:room.room_id});throw Error('rollback');},{lockMemory:true,roomScope:{roomId:room.room_id}}),/rollback/);assert.equal((await replay()).events.length,3);
 await store.withAccountTransaction(accountId,s=>stopRoom(s,{accountId,roomId:room.room_id}),{lockMemory:true,roomScope:{roomId:room.room_id}});assert.equal((await replay()).events.at(-1).type,'room.stopped');
 const beforeArchive=(await replay()).events.length;
 await store.withAccountTransaction(accountId,s=>{const character=s.characters.get(ids[0]);character.status='ARCHIVED';character.active_slot=null;character.version++;},{lockMemory:true});
 const archived=await replay();assert.equal(archived.events.length,beforeArchive+1);assert.equal(archived.events.at(-1).payload.state,'CANCELLED');
 const c=await pool.connect();try{await c.query('BEGIN');await c.query('SET LOCAL ROLE qiyu_app');await c.query("SELECT set_config('app.account_id',$1,true)",[randomUUID()]);assert.equal((await c.query('SELECT * FROM companion_room_events WHERE room_id=$1',[room.room_id])).rows.length,0);await c.query('ROLLBACK');}finally{c.release();}
 await store.withAccountTransaction(accountId,s=>assert.equal(s.companionRoomEvents.size,0));
 }finally{await pool.end();}
});
