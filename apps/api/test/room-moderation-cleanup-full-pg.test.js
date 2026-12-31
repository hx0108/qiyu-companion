'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto'),{Pool}=require('pg');
const {PostgresStore}=require('../src/persistence/postgres-store');
const {processRoomInputRequest}=require('../src/persistence/postgres-room-input-service');
const {makeRoomInputRouteAdapter}=require('../src/domain/room-input-route-adapter');
const {executeRoomMessage,idempotent}=require('../src/app');
const {purgeRoomModeration,reviewRoomModerationRetention}=require('../src/persistence/postgres-room-moderation-cleanup');
const url=process.env.QIYU_LEDGER_FULL_SYNTHETIC_URL;
test('full migration and real reservation serialize with cleanup and permit reuse after expiry',{skip:!url&&'dedicated synthetic PostgreSQL required'},async()=>{
 const p=new URL(url);assert.equal(p.hostname,'127.0.0.1');assert.equal(p.port,'54381');assert.match(p.pathname,/^\/qiyu_ledger_full_synthetic[0-9]*$/);
 const pool=new Pool({connectionString:url});
 try{
  assert.equal((await pool.query("SELECT count(*)::int n FROM pg_tables WHERE schemaname='public'")).rows[0].n,0);
  const root=path.join(__dirname,'../../../infra/postgres');
  await pool.query(fs.readFileSync(path.join(root,'init/00-extensions-and-roles.sql'),'utf8'));
  for(const f of fs.readdirSync(path.join(root,'migrations')).filter(x=>x.endsWith('.sql')).sort())await pool.query(fs.readFileSync(path.join(root,'migrations',f),'utf8'));
  const accountId=randomUUID(),roomId=randomUUID(),chars=[randomUUID(),randomUUID()],clientActionId=randomUUID();
  await pool.query("INSERT INTO accounts(account_id,age_status) VALUES($1,'AGE_PASS')",[accountId]);
  await pool.query('INSERT INTO account_interaction_controls(account_id) VALUES($1)',[accountId]);
  await pool.query("INSERT INTO required_notices(account_id,type,notice_version,displayed_at) VALUES($1,'AI_IDENTITY','test',now())",[accountId]);
  for(const id of chars)await pool.query('INSERT INTO characters(character_id,account_id) VALUES($1,$2)',[id,accountId]);
  const room={room_id:roomId,account_id:accountId,domain:'ROOM_REAL',state:'ACTIVE',epoch:1,version:1,next_seq:1,rotation:0,participant_ids:chars};
  await pool.query("INSERT INTO companion_rooms(room_id,account_id,domain,state,epoch,version,payload_json) VALUES($1,$2,'ROOM_REAL','ACTIVE',1,1,$3)",[roomId,accountId,room]);
  for(let i=0;i<chars.length;i++)await pool.query('INSERT INTO companion_room_members(room_id,account_id,character_id,slot) VALUES($1,$2,$3,$4)',[roomId,accountId,chars[i],i+1]);
  const store=new PostgresStore({pool});let account;await store.withAccountTransaction(accountId,s=>{account=s.accounts.get(accountId);},{roomScope:{roomId,clientActionId}});
  const body={client_message_id:clientActionId,text:'synthetic message'},context={req:{method:'POST',headers:{}},url:{pathname:`/api/v1/rooms/${roomId}/messages`},interactionRuntime:{schedule:()=>{}}};
  const execute=makeRoomInputRouteAdapter({context,account,roomId,body,requestKey:'key',idempotent,executeRoomMessage});let calls=0;
  const args={store,accountId,roomId,body,requestKey:'key',execute,authorizeReplay:async()=>{},moderate:async()=>{calls++;return {decision:'PASS'};}};
  assert.equal((await processRoomInputRequest(args)).status,202);
  assert.equal((await processRoomInputRequest({...args,requestKey:'alias'})).status,202);assert.equal(calls,1);
  await pool.query("UPDATE companion_room_input_moderation SET updated_at=now()-interval '31 days' WHERE account_id=$1",[accountId]);
  await pool.query("UPDATE companion_room_input_moderation_key_alias SET created_at=now()-interval '31 days' WHERE account_id=$1",[accountId]);
  // The real table has an updated_at trigger. Disable triggers only while
  // backdating this synthetic fixture, then restore them before exercising it.
  const seed=await pool.connect();try{await seed.query('BEGIN');await seed.query('SET LOCAL session_replication_role=replica');await seed.query("UPDATE idempotency_keys SET updated_at=now()-interval '31 days' WHERE account_id=$1",[accountId]);await seed.query('COMMIT');}finally{seed.release();}
  const target={accountId,roomId,requestKey:'key'},c=await pool.connect();
  try{
   await c.query('BEGIN');await reviewRoomModerationRetention(c,{...target,state:'CLEARED',reviewer:'synthetic'});
   assert.equal(await purgeRoomModeration(c,target),true);
   let settled=false;const replay=processRoomInputRequest(args).then(x=>{settled=true;return x;});
   await new Promise(r=>setTimeout(r,150));assert.equal(settled,false);
   await c.query('COMMIT');assert.equal((await replay).status,202);
  }finally{c.release();}
  assert.equal(calls,2);
  assert.equal((await pool.query('SELECT count(*)::int n FROM companion_room_messages WHERE account_id=$1',[accountId])).rows[0].n,2);
  assert.equal((await pool.query('SELECT count(*)::int n FROM companion_room_actions WHERE account_id=$1',[accountId])).rows[0].n,1);
  assert.equal((await pool.query("SELECT count(*)::int n FROM companion_room_input_moderation_key_alias WHERE account_id=$1 AND request_key='alias'",[accountId])).rows[0].n,0);
 }finally{await pool.end();}
});
