'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{Pool}=require('pg');
const {purgeRoomModeration}=require('../src/persistence/postgres-room-moderation-cleanup');
const url=process.env.QIYU_ROOM_UNKNOWN_ADMIN_URL;
test('review retention blocks cleanup and transaction rolls back alias and clearance',{skip:!url&&'isolated PostgreSQL required'},async()=>{
 const u=new URL(url);assert.equal(u.hostname,'127.0.0.1');assert.equal(u.port,'54381');assert.equal(u.pathname,'/qiyu_ledger_worker_synthetic2');
 const pool=new Pool({connectionString:url}),accountId='00000000-0000-7000-8000-0000000000a1',key=randomUUID();let client;
 try{
  const room=(await pool.query('SELECT room_id FROM companion_rooms WHERE account_id=$1 LIMIT 1',[accountId])).rows[0];assert.ok(room);
  await pool.query("INSERT INTO companion_room_input_moderation(account_id,room_id,request_key,request_hash,room_epoch,revocation_epoch,state,decision,client_action_id,created_at,updated_at) VALUES($1,$2,$3,$4,1,1,'APPROVED','PASS',$5,now()-interval '31 days',now()-interval '31 days')",[accountId,room.room_id,key,'c'.repeat(64),randomUUID()]);
  await pool.query("INSERT INTO companion_room_input_moderation_key_alias(account_id,room_id,request_key,canonical_key,created_at) VALUES($1,$2,$3,$3,now()-interval '31 days')",[accountId,room.room_id,key]);
  await pool.query("INSERT INTO companion_room_moderation_retention_clearance(account_id,room_id,request_key,state,reviewer) VALUES($1,$2,$3,'CLEARED','synthetic')",[accountId,room.room_id,key]);
  await pool.query("INSERT INTO companion_room_moderation_unknown_review(review_id,account_id,room_id,request_key,reviewer,reason,next_review_at) VALUES($1,$2,$3,$4,'synthetic','NO_PROVIDER_RECEIPT',now()+interval '1 day')",[randomUUID(),accountId,room.room_id,key]);
  client=await pool.connect();await client.query('BEGIN');await assert.rejects(purgeRoomModeration(client,{accountId,roomId:room.room_id,requestKey:key}),e=>e.code==='ROOM_CLEANUP_REVIEW_RETENTION_PENDING');await client.query('ROLLBACK');
  assert.equal((await pool.query('SELECT count(*) n FROM companion_room_input_moderation_key_alias WHERE account_id=$1 AND room_id=$2 AND request_key=$3',[accountId,room.room_id,key])).rows[0].n,'1');
  assert.equal((await pool.query('SELECT count(*) n FROM companion_room_moderation_retention_clearance WHERE account_id=$1 AND room_id=$2 AND request_key=$3',[accountId,room.room_id,key])).rows[0].n,'1');
 }finally{if(client)client.release();await pool.end();}
});
