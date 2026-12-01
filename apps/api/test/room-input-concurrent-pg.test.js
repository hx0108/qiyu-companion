'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{Pool}=require('pg');
const {PostgresStore}=require('../src/persistence/postgres-store');
const {processRoomInputRequest}=require('../src/persistence/postgres-room-input-service');
const {makeRoomInputRouteAdapter}=require('../src/domain/room-input-route-adapter');
const {executeRoomMessage,idempotent}=require('../src/app');
const url=process.env.QIYU_ROOM_CONCURRENT_PG_URL;
test('PG reservations prevent duplicate moderation and reject changed room epoch',{skip:!url&&'isolated PostgreSQL required'},async()=>{
 const p=new URL(url);assert.equal(p.hostname,'127.0.0.1');assert.equal(p.port,'54373');assert.equal(p.pathname,'/qiyu_room_moderation_test');
 const pool=new Pool({connectionString:url}),accountId=randomUUID(),roomId=randomUUID(),chars=[randomUUID(),randomUUID()];
 try {
  await pool.query("INSERT INTO accounts(account_id,age_status) VALUES($1,'AGE_PASS')",[accountId]);
  await pool.query('INSERT INTO account_interaction_controls(account_id) VALUES($1)',[accountId]);
  await pool.query("INSERT INTO required_notices(account_id,type,notice_version,displayed_at) VALUES($1,'AI_IDENTITY','test',now())",[accountId]);
  for(const id of chars)await pool.query('INSERT INTO characters(character_id,account_id) VALUES($1,$2)',[id,accountId]);
  const room={room_id:roomId,account_id:accountId,domain:'ROOM_REAL',state:'ACTIVE',epoch:1,version:1,next_seq:1,rotation:0,participant_ids:chars};
  await pool.query("INSERT INTO companion_rooms(room_id,account_id,domain,state,epoch,version,payload_json) VALUES($1,$2,'ROOM_REAL','ACTIVE',1,1,$3)",[roomId,accountId,room]);
  for(let i=0;i<chars.length;i++)await pool.query('INSERT INTO companion_room_members(room_id,account_id,character_id,slot) VALUES($1,$2,$3,$4)',[roomId,accountId,chars[i],i+1]);
  const store=new PostgresStore({pool});let account;await store.withAccountTransaction(accountId,s=>{account=s.accounts.get(accountId);},{roomScope:{roomId}});
  const body={client_message_id:randomUUID(),text:'synthetic concurrent'},context={req:{method:'POST',headers:{}},url:{pathname:`/api/v1/rooms/${roomId}/messages`},interactionRuntime:{schedule:()=>{}}};
  const execute=makeRoomInputRouteAdapter({context,account,roomId,body,requestKey:'key',idempotent,executeRoomMessage});
  let release,started;const gate=new Promise(r=>release=r),entered=new Promise(r=>started=r);let calls=0;
  const args={store,accountId,roomId,requestKey:'key',body,execute,authorizeReplay:async()=>{},moderate:async()=>{calls++;started();await gate;return {decision:'PASS'};}};
  const first=processRoomInputRequest(args);await entered;
  await assert.rejects(processRoomInputRequest(args),/ROOM_MODERATION_OUTCOME_PENDING/);
  await assert.rejects(processRoomInputRequest({...args,requestKey:'alias'}),/ROOM_MODERATION_OUTCOME_PENDING/);
  await assert.rejects(processRoomInputRequest({...args,body:{client_message_id:randomUUID(),text:'different'}}),/IDEMPOTENCY_CONFLICT/);
  assert.equal(calls,1);release();assert.equal((await first).status,202);
  assert.equal(Number((await pool.query('SELECT count(*) n FROM companion_room_messages WHERE account_id=$1 AND room_id=$2',[accountId,roomId])).rows[0].n),1);
  const changedBody={client_message_id:randomUUID(),text:'synthetic version change'};let release2,started2;const gate2=new Promise(r=>release2=r),entered2=new Promise(r=>started2=r);
  const execute2=makeRoomInputRouteAdapter({context,account,roomId,body:changedBody,requestKey:'changed',idempotent,executeRoomMessage});
  const second=processRoomInputRequest({...args,requestKey:'changed',body:changedBody,execute:execute2,moderate:async()=>{started2();await gate2;return {decision:'REVIEW'};}});await entered2;
  await pool.query('UPDATE companion_rooms SET epoch=epoch+1 WHERE account_id=$1 AND room_id=$2',[accountId,roomId]);release2();await assert.rejects(second,/ROOM_MODERATION_CONTEXT_CHANGED/);
  assert.equal((await pool.query("SELECT state FROM companion_room_input_moderation WHERE account_id=$1 AND request_key='changed'",[accountId])).rows[0].state,'STALE');
  let retried=0;await assert.rejects(processRoomInputRequest({...args,requestKey:'changed',body:changedBody,execute:execute2,moderate:async()=>{retried++;return {decision:'PASS'};}}),/ROOM_MODERATION_CONTEXT_CHANGED/);assert.equal(retried,0);
  const ageBody={client_message_id:randomUUID(),text:'synthetic access change'};let release3,started3;const gate3=new Promise(r=>release3=r),entered3=new Promise(r=>started3=r);
  const execute3=makeRoomInputRouteAdapter({context,account,roomId,body:ageBody,requestKey:'age',idempotent,executeRoomMessage});
  const third=processRoomInputRequest({...args,requestKey:'age',body:ageBody,execute:execute3,moderate:async()=>{started3();await gate3;return {decision:'REVIEW'};}});await entered3;
  await pool.query("UPDATE accounts SET age_status='AGE_REVIEW' WHERE account_id=$1",[accountId]);release3();await assert.rejects(third,e=>e.code==='AGE_NOT_PASSED');
  assert.equal((await pool.query("SELECT state FROM companion_room_input_moderation WHERE account_id=$1 AND request_key='age'",[accountId])).rows[0].state,'STALE');
  await pool.query("UPDATE accounts SET age_status='AGE_PASS' WHERE account_id=$1",[accountId]);let ageRetries=0;
  await assert.rejects(processRoomInputRequest({...args,requestKey:'age',body:ageBody,execute:execute3,moderate:async()=>{ageRetries++;return {decision:'PASS'};}}),/ROOM_MODERATION_CONTEXT_CHANGED/);assert.equal(ageRetries,0);
  const variants=[
   ['pause',"UPDATE account_interaction_controls SET user_pause_state='USER_PAUSED' WHERE account_id=$1","UPDATE account_interaction_controls SET user_pause_state='ACTIVE' WHERE account_id=$1",'USER_PAUSED'],
   ['service',"UPDATE account_interaction_controls SET service_mode='TEXT_DEGRADED' WHERE account_id=$1","UPDATE account_interaction_controls SET service_mode='FULL' WHERE account_id=$1",'SERVICE_LIMITED'],
   ['safety',"UPDATE account_interaction_controls SET safety_mode='R2_CRISIS' WHERE account_id=$1","UPDATE account_interaction_controls SET safety_mode='R0_NORMAL' WHERE account_id=$1",'SAFETY_RESTRICTED'],
   ['notice',"UPDATE required_notices SET displayed_at=NULL WHERE account_id=$1 AND type='AI_IDENTITY'","UPDATE required_notices SET displayed_at=now() WHERE account_id=$1 AND type='AI_IDENTITY'",'REQUIRED_NOTICE_PENDING'],
   ['account',"UPDATE accounts SET account_status='SUSPENDED' WHERE account_id=$1","UPDATE accounts SET account_status='OPEN' WHERE account_id=$1",'ACCOUNT_NOT_OPEN']
  ];
  for(const [key,disable,restore,code] of variants){
   const b={client_message_id:randomUUID(),text:'synthetic '+key};let release4,started4;const gate4=new Promise(r=>release4=r),entered4=new Promise(r=>started4=r);
   const exec=makeRoomInputRouteAdapter({context,account,roomId,body:b,requestKey:key,idempotent,executeRoomMessage});
   const pending=processRoomInputRequest({...args,requestKey:key,body:b,execute:exec,moderate:async()=>{started4();await gate4;return {decision:'PASS'};}});await entered4;
   await pool.query(disable,[accountId]);release4();await assert.rejects(pending,e=>e.code===code);
   assert.equal((await pool.query('SELECT state FROM companion_room_input_moderation WHERE account_id=$1 AND request_key=$2',[accountId,key])).rows[0].state,'STALE');
   await pool.query(restore,[accountId]);let again=0;await assert.rejects(processRoomInputRequest({...args,requestKey:key,body:b,execute:exec,moderate:async()=>{again++;return {decision:'PASS'};}}),/ROOM_MODERATION_CONTEXT_CHANGED/);assert.equal(again,0);
  }
 } finally {await pool.end();}
});
