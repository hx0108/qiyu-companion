'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{Pool}=require('pg');
const {PostgresStore}=require('../src/persistence/postgres-store');
const {createRoom,acceptRoomInput}=require('../src/domain/room-service');
const {createShareGrant,revokeShareGrant,sharedSourcesFor}=require('../src/domain/companion-share-grants');
const {persistShareGrant}=require('../src/persistence/postgres-share-grants');
const url=process.env.QIYU_ROOMS_PG_URL;
test('094 PG exact room source, automatic target load, RLS, CAS, revoke and metadata export',{skip:!url},async()=>{
 assert.equal(new URL(url).pathname,'/qiyu_activities_test_rooms');const pool=new Pool({connectionString:url}),store=new PostgresStore({pool}),accountId=randomUUID(),other=randomUUID(),ids=[randomUUID(),randomUUID()];
 try{
 await pool.query('INSERT INTO accounts(account_id) VALUES($1),($2)',[accountId,other]);
 await pool.query('INSERT INTO account_interaction_controls(account_id) VALUES($1)',[accountId]);
 await pool.query("INSERT INTO required_notices(account_id,type,notice_version,displayed_at) VALUES($1,'AI_IDENTITY','test',now())",[accountId]);
 for(const id of ids)await pool.query('INSERT INTO characters(character_id,account_id) VALUES($1,$2)',[id,accountId]);
 const origin=await store.withAccountTransaction(accountId,s=>createRoom(s,{accountId,characterIds:ids}),{lockMemory:true});
 const target=await store.withAccountTransaction(accountId,s=>createRoom(s,{accountId,characterIds:ids}),{lockMemory:true});
 const source=await store.withAccountTransaction(accountId,s=>acceptRoomInput(s,{accountId,roomId:origin.room_id,clientActionId:'source',text:'synthetic secret original'}).message,{roomScope:{roomId:origin.room_id}});
 const grant=await store.withAccountTransaction(accountId,s=>createShareGrant(s,{accountId,sourceType:'ROOM_MESSAGE',sourceId:source.message_id,expectedSourceVersion:1,targetRoomId:target.room_id}),{shareGrantScope:{targetRoomId:target.room_id,sourceRefs:[{source_type:'ROOM_MESSAGE',source_id:source.message_id}]}});
 await store.withAccountTransaction(accountId,s=>{assert.equal(sharedSourcesFor(s,{accountId,targetRoomId:target.room_id})[0].text,'synthetic secret original');acceptRoomInput(s,{accountId,roomId:target.room_id,clientActionId:'pending',text:'question'});},{roomScope:{roomId:target.room_id}});
 await store.withAccountTransaction(accountId,s=>{assert.equal(s.companionShareGrants.size,1);assert.equal(JSON.stringify([...s.companionShareGrants.values()]).includes('synthetic secret'),false);},{interactionExportScope:true});
 const c=await pool.connect();try{await c.query('BEGIN');await c.query('SET LOCAL ROLE qiyu_app');await c.query("SELECT set_config('app.account_id',$1,true)",[other]);assert.equal((await c.query('SELECT * FROM companion_share_grants WHERE grant_id=$1',[grant.grant_id])).rowCount,0);await c.query('ROLLBACK');}finally{c.release();}
 await pool.query("UPDATE accounts SET age_status='AGE_PASS' WHERE account_id=$1",[accountId]);
 const {createRoomCallService}=require('../src/domain/room-call-service'),{beginRoomSpeaker,queueRoomSegment}=require('../src/domain/room-call');
 const service=createRoomCallService({store,voiceResolver:({characterId})=>({voice_id:characterId,authorization_version:1,review_status:'APPROVED',authorized:true})});
 const call=await service.create({accountId,roomId:target.room_id,idempotencyKey:'share-revoke-call'});
 const speaker=await store.withAccountTransaction(accountId,s=>{const turn=beginRoomSpeaker(s,{accountId,callId:call.call_id,speakerId:ids[0]});queueRoomSegment(s,{accountId,callId:call.call_id,turnId:turn.turn_id,speakerId:ids[0],epoch:turn.epoch,segmentSeq:1,text:'synthetic unplayed',seconds:1});return turn;},{roomCallScope:{callId:call.call_id}});
 await store.withAccountTransaction(accountId,s=>revokeShareGrant(s,{accountId,grantId:grant.grant_id,expectedVersion:1}),{shareGrantScope:{grantId:grant.grant_id}});
 await assert.rejects(service.played({accountId,callId:call.call_id,expectedEpoch:1,turnId:speaker.turn_id,speakerId:ids[0],segmentSeq:1,idempotencyKey:'late-played'}),/CALL_SEGMENT_STALE|CALL_CONTEXT_REVOKED|CALL_NOT_ACTIVE/);
 const after=await service.get({accountId,callId:call.call_id});assert.ok(after.epoch>1||after.state==='ENDED');assert.equal(after.played_seconds,0);
 assert.equal((await pool.query('SELECT state FROM companion_room_turns WHERE room_id=$1',[target.room_id])).rows[0].state,'CANCELLED');
 await assert.rejects(persistShareGrant(pool,{...grant,state:'REVOKED',version:2,revoked_at:new Date().toISOString()},grant),/VERSION_CONFLICT/);
 assert.equal((await pool.query('SELECT count(*) FROM companion_room_messages WHERE message_id=$1',[source.message_id])).rows[0].count,'1');
 await store.withAccountTransaction(accountId,async s=>{const {registerAccountDeletionTargets,runAccountDeletionCleanup}=require('../src/domain/deletion-orchestration');const account=s.accounts.get(accountId);account.account_status='CLOSING';const job={deletion_job_id:randomUUID(),account_id:accountId,asset_id:null,scope:'ACCOUNT',state:'ONLINE_DISABLED',revocation_epoch:account.revocation_epoch,physical_cleanup_state:'PENDING_CLEANUP_WORKER',created_at:new Date().toISOString(),note:''};s.deletionJobs.set(job.deletion_job_id,job);registerAccountDeletionTargets(s,account,job,job.created_at);await runAccountDeletionCleanup(s,account,job);assert.equal(job.state,'COMPLETED');assert.equal(account.account_status,'CLOSED');},{lockMemory:true});assert.equal((await pool.query('SELECT count(*) FROM companion_share_grants WHERE account_id=$1',[accountId])).rows[0].count,'0');
 }finally{await pool.end();}
});



