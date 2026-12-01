'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{Pool}=require('pg');
const {main}=require('../scripts/list-room-moderation-unknown-isolated');
const adminUrl=process.env.QIYU_ROOM_UNKNOWN_ADMIN_URL;
test('isolated unknown queue shows 7 day verification and 90 day manual review without changing data',{skip:!adminUrl&&'isolated PostgreSQL required'},async()=>{
 const u=new URL(adminUrl);assert.equal(u.hostname,'127.0.0.1');assert.equal(u.port,'54381');assert.equal(u.pathname,'/qiyu_ledger_worker_synthetic2');
 const pool=new Pool({connectionString:adminUrl}),accountId='00000000-0000-7000-8000-0000000000a1',prefix=randomUUID();
 try{
  const room=await pool.query('SELECT room_id FROM companion_rooms WHERE account_id=$1 LIMIT 1',[accountId]);assert.equal(room.rowCount,1);
  for(const [suffix,days] of [['fresh',2],['week',8],['old',91]])await pool.query(`INSERT INTO companion_room_input_moderation(account_id,room_id,request_key,request_hash,room_epoch,revocation_epoch,state,client_action_id,created_at,updated_at) VALUES($1,$2,$3,$4,1,1,'UNKNOWN',$5,now()-($6::int*interval '1 day'),now()-($6::int*interval '1 day'))`,[accountId,room.rows[0].room_id,`${prefix}-${suffix}`,'a'.repeat(64),randomUUID(),days]);
  const env={NODE_ENV:'development',QIYU_ROOM_UNKNOWN_ISOLATED:'true',QIYU_ROOM_UNKNOWN_URL:'postgresql://qiyu_app:synthetic@127.0.0.1:54381/qiyu_ledger_worker_synthetic2',QIYU_ROOM_UNKNOWN_ACCOUNT:accountId,QIYU_ROOM_UNKNOWN_LIMIT:'100'};
  const result=await main({env,args:['--once']});const items=result.items.filter(x=>x.request_key.startsWith(prefix));
  assert.equal(items.length,2);assert.equal(items.find(x=>x.request_key.endsWith('-week')).review_due,'VERIFY');assert.equal(items.find(x=>x.request_key.endsWith('-old')).review_due,'MANUAL_REVIEW');
  assert.equal(Number((await pool.query("SELECT count(*) n FROM companion_room_input_moderation WHERE account_id=$1 AND request_key LIKE $2 AND state='UNKNOWN'",[accountId,`${prefix}%`])).rows[0].n),3);
 }finally{await pool.end();}
});
