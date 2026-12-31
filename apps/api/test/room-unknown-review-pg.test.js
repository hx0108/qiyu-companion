'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{Pool}=require('pg');
const {main}=require('../scripts/review-room-moderation-unknown-isolated');
const adminUrl=process.env.QIYU_ROOM_UNKNOWN_ADMIN_URL;
test('isolated independent reviewer records unresolved case without resolving or deleting it',{skip:!adminUrl&&'isolated PostgreSQL required'},async()=>{
 const u=new URL(adminUrl);assert.equal(u.hostname,'127.0.0.1');assert.equal(u.port,'54381');assert.equal(u.pathname,'/qiyu_ledger_worker_synthetic2');
 const pool=new Pool({connectionString:adminUrl}),accountId='00000000-0000-7000-8000-0000000000a1',key=randomUUID();
 try{
  const room=(await pool.query('SELECT room_id FROM companion_rooms WHERE account_id=$1 LIMIT 1',[accountId])).rows[0];assert.ok(room);
  await pool.query("INSERT INTO companion_room_input_moderation(account_id,room_id,request_key,request_hash,room_epoch,revocation_epoch,state,client_action_id,created_at,updated_at) VALUES($1,$2,$3,$4,1,1,'UNKNOWN',$5,now()-interval '8 days',now()-interval '8 days')",[accountId,room.room_id,key,'b'.repeat(64),randomUUID()]);
  const env={NODE_ENV:'development',QIYU_ROOM_UNKNOWN_REVIEW_ISOLATED:'true',QIYU_ROOM_UNKNOWN_REVIEW_URL:'postgresql://qiyu_ledger_reviewer_synthetic:synthetic@127.0.0.1:54381/qiyu_ledger_worker_synthetic2',QIYU_ROOM_UNKNOWN_REVIEW_ACCOUNT:accountId,QIYU_ROOM_UNKNOWN_REVIEW_ROOM:room.room_id,QIYU_ROOM_UNKNOWN_REVIEW_KEY:key,QIYU_ROOM_UNKNOWN_REVIEW_REASON:'NO_PROVIDER_RECEIPT',QIYU_ROOM_UNKNOWN_REVIEW_NEXT:new Date(Date.now()+86400000).toISOString()};
  const result=await main({env,args:['--once']});assert.equal(result.state,'UNKNOWN');
  const stored=await pool.query('SELECT reviewer,reason FROM companion_room_moderation_unknown_review WHERE review_id=$1',[result.review_id]);assert.equal(stored.rows[0].reviewer,'qiyu_ledger_reviewer_synthetic');assert.equal(stored.rows[0].reason,'NO_PROVIDER_RECEIPT');
  assert.equal((await pool.query('SELECT state FROM companion_room_input_moderation WHERE account_id=$1 AND room_id=$2 AND request_key=$3',[accountId,room.room_id,key])).rows[0].state,'UNKNOWN');
  await assert.rejects(main({env:{...env,QIYU_ROOM_UNKNOWN_REVIEW_ACCOUNT:randomUUID()},args:['--once']}),/UNKNOWN_REVIEW_NOT_FOUND/);
  const permissions=await pool.query("SELECT has_table_privilege('qiyu_app','companion_room_moderation_unknown_review','SELECT') AS app_reads,has_any_column_privilege('qiyu_ledger_reviewer_synthetic','companion_room_input_moderation','UPDATE') AS reviewer_updates");
  assert.equal(permissions.rows[0].app_reads,false);assert.equal(permissions.rows[0].reviewer_updates,false);
 }finally{await pool.end();}
});
