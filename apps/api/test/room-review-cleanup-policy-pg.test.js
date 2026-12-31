'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{Pool}=require('pg');
const {purgeRoomModeration}=require('../src/persistence/postgres-room-moderation-cleanup');
const url=process.env.QIYU_REVIEW_POLICY_PG_URL;
test('isolated cleanup requires resolved evidence, released hold and 30 days since review',{skip:!url&&'isolated database required'},async()=>{
 const u=new URL(url);assert.equal(u.hostname,'127.0.0.1');assert.equal(u.port,'54386');assert.equal(u.pathname,'/qiyu_review_policy_synthetic');
 const pool=new Pool({connectionString:url}),accountId=randomUUID(),roomId=randomUUID(),requestKey=randomUUID();let c;
 try{
  await pool.query(`CREATE ROLE review_policy_cleanup NOLOGIN;
   GRANT USAGE ON SCHEMA app,public TO review_policy_cleanup;
   GRANT SELECT,UPDATE(account_id) ON accounts TO review_policy_cleanup;
   GRANT SELECT,DELETE ON companion_room_input_moderation,companion_room_moderation_retention_clearance,companion_room_input_moderation_key_alias,idempotency_keys,companion_room_actions,companion_room_moderation_unknown_review,companion_room_moderation_resolution_evidence TO review_policy_cleanup;
   GRANT UPDATE(account_id) ON companion_room_input_moderation,companion_room_moderation_retention_clearance,companion_room_input_moderation_key_alias,idempotency_keys TO review_policy_cleanup;`);
  for(const table of ['accounts','companion_room_input_moderation','companion_room_moderation_retention_clearance','companion_room_input_moderation_key_alias','idempotency_keys','companion_room_actions','companion_room_moderation_unknown_review','companion_room_moderation_resolution_evidence'])await pool.query(`CREATE POLICY review_policy_cleanup_isolation ON ${table} TO review_policy_cleanup USING(account_id=app.current_account_id()) WITH CHECK(account_id=app.current_account_id())`);
  await pool.query('INSERT INTO accounts(account_id) VALUES($1)',[accountId]);
  await pool.query(`INSERT INTO companion_rooms(room_id,account_id,domain,state,epoch,version,payload_json) VALUES($1,$2,'ROOM_REAL','ACTIVE',1,1,'{"domain":"ROOM_REAL"}')`,[roomId,accountId]);
  await pool.query(`INSERT INTO companion_room_input_moderation(account_id,room_id,request_key,request_hash,room_epoch,revocation_epoch,state,decision,updated_at) VALUES($1,$2,$3,repeat('a',64),1,0,'APPROVED','PASS',now()-interval '31 days')`,[accountId,roomId,requestKey]);
  await pool.query(`INSERT INTO companion_room_input_moderation_key_alias(account_id,room_id,request_key,canonical_key,created_at) VALUES($1,$2,$3,$3,now()-interval '31 days')`,[accountId,roomId,requestKey]);
  await pool.query(`INSERT INTO companion_room_moderation_retention_clearance(account_id,room_id,request_key,state,reviewer) VALUES($1,$2,$3,'CLEARED','synthetic')`,[accountId,roomId,requestKey]);
  await pool.query(`INSERT INTO companion_room_moderation_unknown_review(review_id,account_id,room_id,request_key,reviewer,reason,reviewed_at,next_review_at) VALUES($1,$2,$3,$4,'synthetic','OTHER',now()-interval '31 days',now()+interval '1 day')`,[randomUUID(),accountId,roomId,requestKey]);
  c=await pool.connect();const run=async()=>{await c.query('BEGIN');try{await c.query('SET LOCAL ROLE review_policy_cleanup');await c.query("SELECT set_config('app.account_id',$1,true)",[accountId]);const result=await purgeRoomModeration(c,{accountId,roomId,requestKey});await c.query('COMMIT');return result;}catch(e){await c.query('ROLLBACK');throw e;}};
  assert.equal(await run(),false);
  await pool.query(`INSERT INTO companion_room_moderation_resolution_evidence(account_id,room_id,request_key,resolution,evidence_ref,verified_by) VALUES($1,$2,$3,'PASS','synthetic-evidence','synthetic-verifier')`,[accountId,roomId,requestKey]);
  await pool.query(`UPDATE companion_room_moderation_unknown_review SET reviewed_at=now() WHERE account_id=$1`,[accountId]);assert.equal(await run(),false);
  await pool.query(`UPDATE companion_room_moderation_unknown_review SET reviewed_at=now()-interval '31 days' WHERE account_id=$1`,[accountId]);
  await pool.query(`UPDATE companion_room_moderation_retention_clearance SET state='HELD' WHERE account_id=$1`,[accountId]);assert.equal(await run(),false);
  await pool.query(`UPDATE companion_room_moderation_retention_clearance SET state='CLEARED' WHERE account_id=$1`,[accountId]);assert.equal(await run(),true);
  assert.equal((await pool.query('SELECT count(*)::int n FROM companion_room_moderation_unknown_review WHERE account_id=$1',[accountId])).rows[0].n,0);
  assert.equal((await pool.query("SELECT has_table_privilege('qiyu_app','companion_room_moderation_resolution_evidence','INSERT') AS allowed")).rows[0].allowed,false);
  assert.equal((await pool.query("SELECT has_table_privilege('review_policy_cleanup','companion_room_moderation_resolution_evidence','INSERT') AS allowed")).rows[0].allowed,false);
 }finally{c?.release();await pool.end();}
});
