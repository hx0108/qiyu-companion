'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{Pool}=require('pg');
const {PostgresStore}=require('../src/persistence/postgres-store');
const {reserveRoomInputModeration}=require('../src/persistence/postgres-room-input-moderation');
const {finalizeRoomInput}=require('../src/persistence/postgres-room-input-finalize');
const {acceptRoomInput}=require('../src/domain/room-service');
const url=process.env.QIYU_ROOM_MODERATION_PG_URL;
test('PG finalize commits moderation, message and idempotency atomically',{skip:!url&&'isolated PostgreSQL required'},async()=>{
 const parsed=new URL(url);assert.equal(parsed.hostname,'127.0.0.1');assert.equal(parsed.pathname,'/qiyu_room_moderation_test');
 const pool=new Pool({connectionString:url}),accountId=randomUUID(),roomId=randomUUID(),chars=[randomUUID(),randomUUID()],requestHash='a'.repeat(64),clientActionId=randomUUID();
 try{
  await pool.query("INSERT INTO accounts(account_id,age_status) VALUES($1,'AGE_PASS')",[accountId]);
  await pool.query('INSERT INTO account_interaction_controls(account_id) VALUES($1)',[accountId]);
  await pool.query("INSERT INTO required_notices(account_id,type,notice_version,displayed_at) VALUES($1,'AI_IDENTITY','test',now())",[accountId]);
  for(const id of chars)await pool.query('INSERT INTO characters(character_id,account_id) VALUES($1,$2)',[id,accountId]);
  const room={room_id:roomId,account_id:accountId,domain:'ROOM_REAL',state:'ACTIVE',epoch:1,version:1,next_seq:1,rotation:0,participant_ids:chars};
  await pool.query("INSERT INTO companion_rooms(room_id,account_id,domain,state,epoch,version,payload_json) VALUES($1,$2,'ROOM_REAL','ACTIVE',1,1,$3)",[roomId,accountId,room]);
  for(let i=0;i<chars.length;i++)await pool.query('INSERT INTO companion_room_members(room_id,account_id,character_id,slot) VALUES($1,$2,$3,$4)',[roomId,accountId,chars[i],i+1]);
  const store=new PostgresStore({pool}),scope={accountId,roomId,requestKey:'key',requestHash,clientActionId,roomEpoch:1,revocationEpoch:0};
  await store.withAccountTransaction(accountId,s=>reserveRoomInputModeration(s.client,scope),{roomScope:{roomId,clientActionId}});
  const execute=async s=>{const result=acceptRoomInput(s,{accountId,roomId,clientActionId,text:'synthetic'});const response={status:202,body:{message_id:result.message.message_id,message:result.message}};s.idempotency.set(s.idempotencyKey(accountId,'POST',`/api/v1/rooms/${roomId}/messages`,'key'),{bodyHash:requestHash,result:response});return response;};
  const args={store,...scope,result:{decision:'REVIEW'},authorizeReplay:async()=>{},execute};
  await assert.rejects(finalizeRoomInput({...args,execute:async s=>{await execute(s);throw Error('synthetic-failure');}}),/synthetic-failure/);
  assert.equal((await pool.query('SELECT state FROM companion_room_input_moderation WHERE account_id=$1 AND room_id=$2',[accountId,roomId])).rows[0].state,'RESERVED');
  assert.equal(Number((await pool.query('SELECT count(*) n FROM companion_room_messages WHERE account_id=$1 AND room_id=$2',[accountId,roomId])).rows[0].n),0);
  assert.equal(Number((await pool.query('SELECT count(*) n FROM idempotency_keys WHERE account_id=$1 AND idempotency_key=$2',[accountId,'key'])).rows[0].n),0);
  const response=await finalizeRoomInput(args);assert.equal(response.status,202);
  assert.equal((await pool.query('SELECT state FROM companion_room_input_moderation WHERE account_id=$1 AND room_id=$2',[accountId,roomId])).rows[0].state,'APPROVED');
  assert.equal(Number((await pool.query('SELECT count(*) n FROM companion_room_messages WHERE account_id=$1 AND room_id=$2',[accountId,roomId])).rows[0].n),1);
  assert.equal(Number((await pool.query('SELECT count(*) n FROM idempotency_keys WHERE account_id=$1 AND idempotency_key=$2',[accountId,'key'])).rows[0].n),1);
  await store.withAccountTransaction(accountId,s=>reserveRoomInputModeration(s.client,{...scope,requestKey:'alias'}),{roomScope:{roomId,clientActionId}});
  assert.deepEqual(await finalizeRoomInput({...args,requestKey:'alias',result:null,execute:()=>{throw Error('duplicate');}}),response);
  await assert.rejects(finalizeRoomInput({...args,result:null,authorizeReplay:async()=>{throw Error('permission-revoked');}}),/permission-revoked/);
  await pool.query("UPDATE idempotency_keys SET response_status=410,response_body='{}'::jsonb WHERE account_id=$1 AND idempotency_key='key'",[accountId]);
  assert.deepEqual(await finalizeRoomInput({...args,requestKey:'alias',result:null}),{status:410,body:{}});
 }finally{await pool.end();}
});
