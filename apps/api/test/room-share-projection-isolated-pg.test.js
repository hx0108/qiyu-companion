'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{Pool}=require('pg');
const {PostgresStore}=require('../src/persistence/postgres-store');
const {createRoom,acceptRoomInput}=require('../src/domain/room-service');
const {createShareGrant,revokeShareGrant}=require('../src/domain/companion-share-grants');
const {sharedHistoryProjection}=require('../src/domain/shared-history-projection');
const url=process.env.QIYU_SHARE_REPLAY_PG_URL;
test('cross-room history keeps revoked grants but hides deleted or revised sources',{skip:!url},async()=>{
 const u=new URL(url);assert.equal(u.hostname,'127.0.0.1');assert.equal(u.port,'54378');assert.equal(u.pathname,'/qiyu_room_moderation_test');
 const pool=new Pool({connectionString:url}),store=new PostgresStore({pool}),accountId=randomUUID(),ids=[randomUUID(),randomUUID()];
 try{
  await pool.query("INSERT INTO accounts(account_id,age_status) VALUES($1,'AGE_PASS')",[accountId]);
  await pool.query('INSERT INTO account_interaction_controls(account_id) VALUES($1)',[accountId]);
  await pool.query("INSERT INTO required_notices(account_id,type,notice_version,displayed_at) VALUES($1,'AI_IDENTITY','test',now())",[accountId]);
  for(const id of ids)await pool.query('INSERT INTO characters(character_id,account_id) VALUES($1,$2)',[id,accountId]);
  const origin=await store.withAccountTransaction(accountId,s=>createRoom(s,{accountId,characterIds:ids}),{lockMemory:true});
  const target=await store.withAccountTransaction(accountId,s=>createRoom(s,{accountId,characterIds:ids}),{lockMemory:true});
  const source=await store.withAccountTransaction(accountId,s=>acceptRoomInput(s,{accountId,roomId:origin.room_id,clientActionId:'source',text:'synthetic origin'}).message,{roomScope:{roomId:origin.room_id}});
  const ref={source_type:'ROOM_MESSAGE',source_id:source.message_id,source_version:1};
  const grant=await store.withAccountTransaction(accountId,s=>createShareGrant(s,{accountId,sourceType:'ROOM_MESSAGE',sourceId:source.message_id,expectedSourceVersion:1,targetRoomId:target.room_id}),{shareGrantScope:{targetRoomId:target.room_id,sourceRefs:[ref]}});
  const ownInput={accountId,roomId:target.room_id,clientActionId:'own-action',text:'own synthetic input'};
  const own=await store.withAccountTransaction(accountId,s=>acceptRoomInput(s,ownInput),{roomScope:{roomId:target.room_id,clientActionId:'own-action'}});
  const derived={text:'synthetic derived',shared_dependencies:[ref]};
  const project=()=>store.withAccountTransaction(accountId,s=>sharedHistoryProjection(s,accountId,derived),{shareGrantScope:{targetRoomId:target.room_id,sourceRefs:[ref]}});
  assert.equal((await project()).text,'synthetic derived');
  await store.withAccountTransaction(accountId,s=>revokeShareGrant(s,{accountId,grantId:grant.grant_id,expectedVersion:1}),{shareGrantScope:{grantId:grant.grant_id}});
  assert.equal((await project()).text,'synthetic derived');
  await pool.query("UPDATE companion_room_messages SET payload_json=jsonb_set(payload_json,'{version}','2'::jsonb) WHERE message_id=$1",[source.message_id]);
  assert.equal((await project()).source_invalidated,true);
  await pool.query('DELETE FROM companion_room_messages WHERE message_id=$1',[source.message_id]);
  assert.equal((await project()).source_invalidated,true);
  const replay=await store.withAccountTransaction(accountId,s=>acceptRoomInput(s,ownInput),{roomScope:{roomId:target.room_id,clientActionId:'own-action'}});
  assert.deepEqual(replay,own);
  const damaged={text:'synthetic derived',shared_dependencies:[{source_type:'ROOM_MESSAGE'}]};
  assert.equal((await store.withAccountTransaction(accountId,s=>sharedHistoryProjection(s,accountId,damaged),{roomScope:{roomId:target.room_id}})).source_invalidated,true);
 }finally{await pool.end();}
});
