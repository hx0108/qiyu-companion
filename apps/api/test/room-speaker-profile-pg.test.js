'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{Pool}=require('pg');
const {PostgresStore}=require('../src/persistence/postgres-store');
const {createRoom,acceptRoomInput}=require('../src/domain/room-service');
const {executeRoomTurn}=require('../src/domain/room-turn-runner');
const {executeRoomCallMediaTurn,commitRoomCallHeardInStore}=require('../src/domain/room-call-turn-engine');
const {createRoomCallService}=require('../src/domain/room-call-service');
const {MediaEntitlementService}=require('../src/domain/media-entitlement-service');
const {createRoomCallUsage}=require('../src/domain/room-call-usage');
const url=process.env.QIYU_JOURNAL_PG_URL;
test('real PG approved room persona freezes updates, rejects invalidation, and played commits ENDED on revocation',{skip:!url&&'dedicated PG absent'},async()=>{
 assert.equal(new URL(url).pathname,'/qiyu_activities_test_journal');const pool=new Pool({connectionString:url}),store=new PostgresStore({pool}),accountId=randomUUID(),ids=[randomUUID(),randomUUID()];
 try{
 await pool.query("INSERT INTO accounts(account_id,age_status) VALUES($1,'AGE_PASS')",[accountId]);await pool.query('INSERT INTO account_interaction_controls(account_id) VALUES($1)',[accountId]);await pool.query("INSERT INTO required_notices(account_id,type,notice_version,displayed_at) VALUES($1,'AI_IDENTITY','test',now())",[accountId]);
 const persona={personality:'calm',relationship_to_user:'private secret'};
 for(const id of ids){await pool.query('INSERT INTO characters(character_id,account_id,active_persona_version,persona_json) VALUES($1,$2,1,$3)',[id,accountId,persona]);await pool.query("INSERT INTO persona_versions(character_id,account_id,version,state,persona_json) VALUES($1,$2,1,'STABLE',$3)",[id,accountId,persona]);}
 const room=await store.withAccountTransaction(accountId,s=>{const r=createRoom(s,{accountId,characterIds:ids});acceptRoomInput(s,{accountId,roomId:r.room_id,clientActionId:'first',text:'synthetic public input'});return r;},{lockMemory:true});
 const base={store,accountId,roomId:room.room_id,moderator:async()=>({allowed:true})};
 await executeRoomTurn({...base,generator:async input=>{assert.equal(input.speaker.persona.personality,'calm');assert.equal(JSON.stringify(input).includes('private secret'),false);await pool.query("UPDATE persona_versions SET state='RETIRED' WHERE character_id=$1",[ids[0]]);await pool.query("INSERT INTO persona_versions(character_id,account_id,version,state,persona_json) VALUES($1,$2,2,'STABLE',$3)",[ids[0],accountId,{personality:'new'}]);await pool.query('UPDATE characters SET active_persona_version=2,version=version+1 WHERE character_id=$1',[ids[0]]);return {text:'frozen approved reply',usage:{input_tokens:1}};}});
 await assert.rejects(executeRoomTurn({...base,generator:async()=>{await pool.query("UPDATE persona_versions SET state='REJECTED' WHERE character_id=$1",[ids[1]]);return {text:'revoked reply',usage:{input_tokens:1}};}}),/ROOM_PERSONA_UNAVAILABLE/);
 assert.equal(Number((await pool.query("SELECT count(*) AS n FROM companion_room_messages WHERE room_id=$1 AND speaker_character_id IS NOT NULL",[room.room_id])).rows[0].n),1);
 // Use the other approved speaker for a separate media turn; only played may publish.
 const sub=randomUUID();await pool.query("INSERT INTO subscriptions(subscription_id,account_id,sku,channel,state,disclosure_version,period_start,period_end) VALUES($1,$2,'synthetic','ALIPAY_H5','ACTIVE','test',now(),now()+interval '1 day')",[sub,accountId]);
 await store.withAccountTransaction(accountId,s=>new MediaEntitlementService({store:s}).grantSubscriptionCycle({subscription:s.subscriptions.get(sub),product:{image_quota:1,tts_minutes:10,asr_minutes:10},sourceEventId:randomUUID()}),{lockMemory:true});
 const voiceResolver=({characterId})=>({voice_id:characterId,authorization_version:1,review_status:'APPROVED',authorized:true});
 const deps={voiceResolver,usage:createRoomCallUsage(),asrTranscriber:async()=>({text:'synthetic media input',usage:{seconds:1}}),generator:async input=>{assert.equal(input.speaker.persona_version,2);assert.equal(input.speaker.persona.personality,'new');return {text:'unheard until ack',usage:{input_tokens:1}};},moderator:async()=>({allowed:true}),ttsGenerator:async()=>({asset:{bytes:Buffer.from('synthetic')},duration_seconds:1,usage:{seconds:1}})};
 const service=createRoomCallService({store,voiceResolver,onPlayed:(s,r)=>commitRoomCallHeardInStore(s,{...r,deps})});
 const call=await service.create({accountId,roomId:room.room_id,idempotencyKey:randomUUID()});
 const output=await executeRoomCallMediaTurn({store,accountId,callId:call.call_id,speakerId:ids[0],expectedEpoch:1,audio:Buffer.alloc(44),deps});
 await pool.query("UPDATE persona_versions SET state='ROLLED_BACK' WHERE character_id=$1 AND version=2",[ids[0]]);
 await assert.rejects(service.played({accountId,callId:call.call_id,speakerId:ids[0],turnId:output.segment.turn_id,expectedEpoch:1,segmentSeq:1,idempotencyKey:randomUUID()}),/ROOM_PERSONA_UNAVAILABLE/);
 assert.equal((await pool.query('SELECT state FROM call_sessions WHERE call_id=$1',[call.call_id])).rows[0].state,'ENDED');
 assert.equal(Number((await pool.query("SELECT count(*) AS n FROM companion_room_messages WHERE room_id=$1 AND speaker_character_id IS NOT NULL",[room.room_id])).rows[0].n),1);
 const usage=(await pool.query('SELECT reserved_input_tokens FROM daily_chat_usage WHERE account_id=$1',[accountId])).rows;assert.ok(usage.every(row=>Number(row.reserved_input_tokens)===0));
 }finally{await pool.end();}
});
