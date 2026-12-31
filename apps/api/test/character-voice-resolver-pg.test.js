'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{Pool}=require('pg');
const {PostgresStore}=require('../src/persistence/postgres-store'),{createRoom}=require('../src/domain/room-service'),{resolveCharacterVoice}=require('../src/domain/character-voice-resolver');
const url=process.env.QIYU_ROOMS_PG_URL;
test('PG scoped voice mapping denies foreign access, writes and stale/revoked bindings',{skip:!url&&'isolated PG required'},async()=>{
 const parsed=new URL(url);assert.equal(parsed.hostname,'127.0.0.1');assert.equal(parsed.pathname,'/qiyu_activities_test_rooms');const pool=new Pool({connectionString:url}),store=new PostgresStore({pool}),account=randomUUID(),foreign=randomUUID(),ids=[randomUUID(),randomUUID()];
 try{
  for(const a of [account,foreign]){await pool.query('INSERT INTO accounts(account_id) VALUES($1)',[a]);await pool.query('INSERT INTO account_interaction_controls(account_id) VALUES($1)',[a]);await pool.query("INSERT INTO required_notices(account_id,type,notice_version,displayed_at) VALUES($1,'AI_IDENTITY','test',now())",[a]);}
  for(const id of ids)await pool.query('INSERT INTO characters(character_id,account_id) VALUES($1,$2)',[id,account]);
  const room=await store.withAccountTransaction(account,s=>createRoom(s,{accountId:account,characterIds:ids}),{lockMemory:true});
  const read=()=>store.withAccountTransaction(account,s=>resolveCharacterVoice({scopedStore:s,accountId:account,characterId:ids[0],voiceId:'synthetic',authorizationVersion:1}),{roomScope:{roomId:room.room_id}});
  assert.equal(await read(),null);
  await pool.query("INSERT INTO character_voice_bindings(account_id,character_id,voice_id,authorization_version,authorization_record_id,rights_review_id,state) VALUES($1,$2,'synthetic',1,'synthetic-auth','synthetic-review','APPROVED')",[account,ids[0]]);
  assert.equal((await read()).voice_id,'synthetic');
  await assert.rejects(store.withAccountTransaction(account,s=>require('../src/domain/deletion-orchestration').runAccountDeletionCleanup(s,{account_id:account,account_status:'CLOSING'},{scope:'ACCOUNT',state:'ONLINE_DISABLED'})),{code:'ACCOUNT_CLEANUP_VOICE_BINDING_REQUIRED'});
  await assert.rejects(store.withAccountTransaction(account,s=>require('../src/domain/character-deletion').runCharacterDeletionCleanup(s,{account_id:account},{scope:'CHARACTER',state:'ONLINE_DISABLED',account_id:account,character_id:ids[0]}),{characterDeletionScope:{characterId:ids[0]}}),{code:'CHARACTER_CLEANUP_VOICE_BINDING_REQUIRED'});
  const client=await pool.connect();try{await client.query('BEGIN');await client.query('SET LOCAL ROLE qiyu_app');await client.query("SELECT set_config('app.account_id',$1,true)",[foreign]);assert.equal((await client.query('SELECT count(*)::int n FROM character_voice_bindings')).rows[0].n,0);await assert.rejects(client.query("UPDATE character_voice_bindings SET state='REVOKED'"),e=>e.code==='42501');await client.query('ROLLBACK');}finally{client.release();}
  await assert.rejects(pool.query("UPDATE character_voice_bindings SET state='REVOKED',revoked_at=now() WHERE account_id=$1 AND character_id=$2",[account,ids[0]]),e=>e.code==='23514');
  await pool.query("UPDATE character_voice_bindings SET state='REVOKED',revoked_at=now(),authorization_version=2 WHERE account_id=$1 AND character_id=$2",[account,ids[0]]);assert.equal(await read(),null);
 }finally{await pool.end();}
});
