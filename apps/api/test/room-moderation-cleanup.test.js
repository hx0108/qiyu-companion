'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {purgeRoomModeration} = require('../src/persistence/postgres-room-moderation-cleanup');

function fixture({cleared=true, expired=true, alias=true, aliasExpired=true} = {}) {
 const calls=[];
 return {calls, async query(sql, args) {
  calls.push({sql,args});
  if (sql.startsWith('SELECT account_id')) return {rowCount:1,rows:[{}]};
  if (sql.includes('JOIN companion_room_moderation_retention_clearance')) return {rowCount:cleared?1:0,rows:cleared?[{state:'APPROVED',client_action_id:'action'}]:[]};
  if (sql.startsWith('SELECT request_key')) return {rows:alias?[{request_key:'key',expired:aliasExpired},{request_key:'alias',expired:aliasExpired}]:[]};
  if (sql.startsWith('SELECT idempotency_key')) return {rows:[{idempotency_key:'alias',expired}]};
  return {rowCount:1,rows:[]};
 }};
}
const target={accountId:'account',roomId:'room',requestKey:'key'};
test('requires explicit clearance and all related HTTP caches to be expired', async()=>{
 for(const options of [{cleared:false},{expired:false},{aliasExpired:false}]) {
  const db=fixture(options);
  assert.equal(await purgeRoomModeration(db,target),false);
  assert.equal(db.calls.some(x=>x.sql.startsWith('DELETE')),false);
 }
});
test('removes all alias caches and related records in one caller-owned transaction', async()=>{
 const db=fixture();
 assert.equal(await purgeRoomModeration(db,target),true);
 const deletes=db.calls.filter(x=>x.sql.startsWith('DELETE'));
 assert.equal(deletes.length,5);
 assert.deepEqual(deletes[0].args,['account','room','action']);
 assert.deepEqual(deletes[1].args,['account','/api/v1/rooms/room/messages',['key','alias']]);
 assert.match(deletes[4].sql,/DELETE FROM companion_room_input_moderation WHERE/);
});
test('missing canonical alias aborts rather than partially cleaning',async()=>{
 const db=fixture({alias:false});
 await assert.rejects(purgeRoomModeration(db,target),/ROOM_CLEANUP_ALIAS_MISSING/);
 assert.equal(db.calls.some(x=>x.sql.startsWith('DELETE')),false);
});
test('unresolved review retention blocks cleanup with an explicit error',async()=>{
 const db=fixture(),query=db.query.bind(db);
 db.query=async(sql,args)=>{if(sql.startsWith('DELETE FROM companion_room_input_moderation WHERE'))throw Object.assign(new Error('foreign key'),{code:'23503',constraint:'companion_room_moderation_unk_account_id_room_id_request_k_fkey'});return query(sql,args);};
 await assert.rejects(purgeRoomModeration(db,target),error=>error.code==='ROOM_CLEANUP_REVIEW_RETENTION_PENDING');
});
test('review cleanup requires every review expired and matching verified evidence',async()=>{
 for(const scenario of ['fresh','missing','mismatch','valid']){
  const db=fixture(),query=db.query.bind(db);
  db.query=async(sql,args)=>{
   if(sql.includes('SELECT m.state')){const result=await query(sql,args);result.rows[0].decision='PASS';return result;}
   if(sql.includes('FROM companion_room_moderation_unknown_review WHERE'))return {rows:[{expired:scenario!=='fresh'}]};
   if(sql.includes('SELECT resolution FROM'))return scenario==='missing'?{rowCount:0,rows:[]}:{rowCount:1,rows:[{resolution:scenario==='mismatch'?'BLOCK':'PASS'}]};
   return query(sql,args);
  };
  assert.equal(await purgeRoomModeration(db,target),scenario==='valid');
  if(scenario!=='valid')assert.equal(db.calls.some(x=>x.sql.startsWith('DELETE')),false);
 }
});
