'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto'),{Pool}=require('pg');
const {main}=require('../scripts/run-room-moderation-cleanup-isolated');
const url=process.env.QIYU_LEDGER_WORKER_TEST_ADMIN_URL;
test('isolated CLI enforces reviewer clearance, hold, UNKNOWN and expiry using separate login roles',{skip:!url&&'dedicated synthetic PostgreSQL required'},async()=>{
 const p=new URL(url);assert.equal(p.hostname,'127.0.0.1');assert.equal(p.port,'54381');assert.match(p.pathname,/^\/qiyu_ledger_worker_synthetic[0-9]*$/);
 const pool=new Pool({connectionString:url});
 try{
  assert.equal((await pool.query("SELECT count(*)::int n FROM pg_tables WHERE schemaname='public'")).rows[0].n,0);
  const root=path.join(__dirname,'../../../infra/postgres');await pool.query(fs.readFileSync(path.join(root,'init/00-extensions-and-roles.sql'),'utf8'));
  for(const f of fs.readdirSync(path.join(root,'migrations')).filter(x=>x.endsWith('.sql')).sort())await pool.query(fs.readFileSync(path.join(root,'migrations',f),'utf8'));
  await pool.query(`DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='qiyu_ledger_cleanup_synthetic') THEN CREATE ROLE qiyu_ledger_cleanup_synthetic LOGIN PASSWORD 'synthetic'; END IF; IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='qiyu_ledger_reviewer_synthetic') THEN CREATE ROLE qiyu_ledger_reviewer_synthetic LOGIN PASSWORD 'synthetic'; END IF; END $$;
   GRANT USAGE ON SCHEMA app,public TO qiyu_ledger_cleanup_synthetic,qiyu_ledger_reviewer_synthetic;
   GRANT SELECT,UPDATE(account_id) ON accounts TO qiyu_ledger_cleanup_synthetic;
   GRANT SELECT,DELETE ON companion_room_input_moderation,companion_room_input_moderation_key_alias,idempotency_keys,companion_room_actions,companion_room_moderation_retention_clearance TO qiyu_ledger_cleanup_synthetic;
   GRANT SELECT,DELETE ON companion_room_moderation_unknown_review,companion_room_moderation_resolution_evidence TO qiyu_ledger_cleanup_synthetic;
   GRANT UPDATE(account_id) ON companion_room_input_moderation,companion_room_input_moderation_key_alias,idempotency_keys,companion_room_moderation_retention_clearance TO qiyu_ledger_cleanup_synthetic;
   GRANT SELECT,INSERT,UPDATE ON companion_room_moderation_retention_clearance TO qiyu_ledger_reviewer_synthetic;
   CREATE POLICY ledger_test_worker ON accounts TO qiyu_ledger_cleanup_synthetic USING(account_id=app.current_account_id()) WITH CHECK(account_id=app.current_account_id());
   CREATE POLICY ledger_test_worker ON companion_room_input_moderation TO qiyu_ledger_cleanup_synthetic USING(account_id=app.current_account_id()) WITH CHECK(account_id=app.current_account_id());
   CREATE POLICY ledger_test_worker ON companion_room_input_moderation_key_alias TO qiyu_ledger_cleanup_synthetic USING(account_id=app.current_account_id()) WITH CHECK(account_id=app.current_account_id());
   CREATE POLICY ledger_test_worker ON idempotency_keys TO qiyu_ledger_cleanup_synthetic USING(account_id=app.current_account_id()) WITH CHECK(account_id=app.current_account_id());
   CREATE POLICY ledger_test_worker ON companion_room_actions TO qiyu_ledger_cleanup_synthetic USING(account_id=app.current_account_id()) WITH CHECK(account_id=app.current_account_id());
   CREATE POLICY ledger_test_worker ON companion_room_moderation_retention_clearance TO qiyu_ledger_cleanup_synthetic USING(account_id=app.current_account_id()) WITH CHECK(account_id=app.current_account_id());
   CREATE POLICY ledger_test_worker ON companion_room_moderation_unknown_review TO qiyu_ledger_cleanup_synthetic USING(account_id=app.current_account_id());
   CREATE POLICY ledger_test_worker ON companion_room_moderation_resolution_evidence TO qiyu_ledger_cleanup_synthetic USING(account_id=app.current_account_id());
   CREATE POLICY ledger_test_reviewer ON companion_room_moderation_retention_clearance TO qiyu_ledger_reviewer_synthetic USING(account_id=app.current_account_id()) WITH CHECK(account_id=app.current_account_id());`);
  const accountId=randomUUID(),roomId=randomUUID();
  await pool.query('INSERT INTO accounts(account_id) VALUES($1)',[accountId]);
  await pool.query("INSERT INTO companion_rooms(room_id,account_id,domain,state,epoch,version,payload_json) VALUES($1,$2,'ROOM_REAL','ACTIVE',1,1,'{\"domain\":\"ROOM_REAL\"}')",[roomId,accountId]);
  await pool.query("INSERT INTO companion_room_input_moderation(account_id,room_id,request_key,request_hash,room_epoch,revocation_epoch,client_action_id,state,decision,updated_at) VALUES($1,$2,'key',repeat('a',64),1,0,'action','APPROVED','PASS',now()-interval '31 days')",[accountId,roomId]);
  await pool.query("INSERT INTO companion_room_input_moderation_key_alias(account_id,room_id,request_key,canonical_key,created_at) VALUES($1,$2,'key','key',now()-interval '31 days')",[accountId,roomId]);
  const env={NODE_ENV:'development',QIYU_ROOM_CLEANUP_ISOLATED:'true',QIYU_ROOM_CLEANUP_URL:`postgres://qiyu_ledger_cleanup_synthetic:synthetic@127.0.0.1:54381${p.pathname}`,QIYU_ROOM_CLEANUP_ACCOUNT:accountId,QIYU_ROOM_CLEANUP_ROOM:roomId,QIYU_ROOM_CLEANUP_REQUEST_KEY:'key'};
  const run=()=>main({env,args:['--once']});assert.deepEqual(await run(),{removed:false});
  const reviewer=new Pool({connectionString:`postgres://qiyu_ledger_reviewer_synthetic:synthetic@127.0.0.1:54381${p.pathname}`});
  try{const c=await reviewer.connect();try{await c.query('BEGIN');await c.query("SELECT set_config('app.account_id',$1,true)",[accountId]);await c.query("INSERT INTO companion_room_moderation_retention_clearance(account_id,room_id,request_key,state,reviewer) VALUES($1,$2,'key','HELD',current_user)",[accountId,roomId]);await c.query('COMMIT');assert.deepEqual(await run(),{removed:false});await c.query('BEGIN');await c.query("SELECT set_config('app.account_id',$1,true)",[accountId]);await c.query("UPDATE companion_room_moderation_retention_clearance SET state='CLEARED' WHERE account_id=$1",[accountId]);await c.query('COMMIT');}finally{c.release();}}finally{await reviewer.end();}
  await pool.query("UPDATE companion_room_input_moderation SET state='UNKNOWN',decision=NULL WHERE account_id=$1",[accountId]);assert.deepEqual(await run(),{removed:false});
  await pool.query("UPDATE companion_room_input_moderation SET state='APPROVED',decision='PASS',updated_at=now() WHERE account_id=$1",[accountId]);assert.deepEqual(await run(),{removed:false});
  await pool.query("UPDATE companion_room_input_moderation SET updated_at=now()-interval '31 days' WHERE account_id=$1",[accountId]);
  assert.deepEqual(await run(),{removed:true});
  assert.equal((await pool.query('SELECT count(*)::int n FROM companion_room_input_moderation WHERE account_id=$1',[accountId])).rows[0].n,0);
 }finally{await pool.end();}
});
