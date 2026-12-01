'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{Pool}=require('pg');
const {PostgresStore}=require('../src/persistence/postgres-store');
const {createRoom,acceptRoomInput}=require('../src/domain/room-service');
const {purgeExpiredInteractions}=require('../src/persistence/postgres-interaction-retention');
const url=process.env.QIYU_ROOMS_PG_URL;
test('real PG retention removes raw sources and duplicate action/checkpoint payloads exactly once',{skip:!url},async t=>{
 const pool=new Pool({connectionString:url});t.after(()=>pool.end());const host=new PostgresStore({pool}),accountId=host.resolveAccountId('acct_dev_alice');
 const prepared=await host.withAccountTransaction(accountId,s=>{
  const ids=[...s.characters.values()].filter(c=>c.account_id===accountId&&c.status==='ACTIVE').slice(0,2).map(c=>c.character_id);assert.equal(ids.length,2);
  const room=createRoom(s,{accountId,characterIds:ids});const input=acceptRoomInput(s,{accountId,roomId:room.room_id,clientActionId:randomUUID(),text:'retention-private-room-marker'});
  return {roomId:room.room_id,messageId:input.message.message_id,characterId:ids[0],clientActionId:[...s.companionRoomActions.values()].find(a=>a.room_id===room.room_id).client_action_id};
 },{lockMemory:true});
 const activityId=randomUUID(),messageId=randomUUID(),actionId=randomUUID();
 const activity={activity_id:activityId,account_id:accountId,character_id:prepared.characterId,type:'CHAIN',domain:'ACTIVITY',state:'COMPLETED',version:1,created_at:'2020-01-01T00:00:00.000Z',retention_expires_at:'2020-02-01T00:00:00.000Z',checkpoint_json:{turns:[{text:'retention-private-activity-marker'}]}};
 await pool.query('INSERT INTO companion_activities(activity_id,account_id,character_id,type,domain,state,version,payload_json) VALUES($1,$2,$3,$4,$5,$6,1,$7)',[activityId,accountId,prepared.characterId,'CHAIN','ACTIVITY','COMPLETED',activity]);
 const msg={message_id:messageId,activity_id:activityId,account_id:accountId,character_id:prepared.characterId,domain:'ACTIVITY',actor:'USER',text:'retention-private-activity-marker',version:1,retention_expires_at:'2020-02-01T00:00:00.000Z'};
 await pool.query("INSERT INTO companion_activity_messages(message_id,activity_id,account_id,character_id,domain,seq,actor,payload_json,retention_expires_at,version) VALUES($1,$2,$3,$4,'ACTIVITY',1,'USER',$5,'2020-02-01',1)",[messageId,activityId,accountId,prepared.characterId,msg]);
 await pool.query('INSERT INTO companion_activity_actions(action_id,activity_id,account_id,client_action_id,payload_json) VALUES($1,$2,$3,$4,$5)',[actionId,activityId,accountId,randomUUID(),{action_id:actionId,activity_id:activityId,account_id:accountId,fingerprint:'retention-private-activity-marker',result:activity}]);
 await pool.query(`UPDATE companion_room_messages SET payload_json=payload_json||'{"retention_expires_at":"2020-02-01T00:00:00.000Z"}'::jsonb WHERE message_id=$1`,[prepared.messageId]);
 const cacheKey=randomUUID(),entryId=randomUUID(),paragraphId=randomUUID(),callId=randomUUID();
 await pool.query("INSERT INTO idempotency_keys(account_id,request_method,request_path,idempotency_key,request_hash,response_status,response_body,created_at) VALUES($1,'POST',$2,$3,decode('00','hex'),200,$4,'2020-01-01')",[accountId,`/rooms/${prepared.roomId}/messages`,cacheKey,{text:'retention-private-cache-marker'}]);
 await pool.query("UPDATE companion_room_turns SET payload_json=payload_json||jsonb_build_object('commits',$2::jsonb) WHERE room_id=$1",[prepared.roomId,{speaker:{text:'retention-private-commit-marker',message:{message_id:prepared.messageId,text:'retention-private-commit-marker'}}}]);
 await pool.query("INSERT INTO call_sessions(call_id,account_id,kind,room_id,state,room_payload_json,started_at,ended_at,end_reason) VALUES($1,$2,'ROOM',$3,'ENDED',$4,'2020-01-01','2020-01-02','USER_HANGUP')",[callId,accountId,prepared.roomId,{started_at:'2020-01-01',current:{text:'retention-private-current-marker'},heard_commits:{one:{text:'retention-private-heard-marker'}}}]);
 await pool.query("INSERT INTO companion_journal_entries(entry_id,account_id,character_id,domain,state,version,payload_json) VALUES($1,$2,$3,'FICTION','SAVED',1,$4)",[entryId,accountId,prepared.characterId,{entry_id:entryId,account_id:accountId,character_id:prepared.characterId,state:'SAVED',domain:'FICTION',version:1,sources:[{source_type:'ACTIVITY_MESSAGE',source_id:messageId,version:1,revocation_epoch:0}],paragraphs:[{paragraph_id:paragraphId,text:'retention-private-journal-marker',source_keys:[`ACTIVITY_MESSAGE:${messageId}`]}]}]);
 await pool.query("INSERT INTO companion_journal_sources(journal_source_id,entry_id,paragraph_id,account_id,character_id,source_type,source_id,source_version) VALUES($1,$2,$3,$4,$5,'ACTIVITY_MESSAGE',$6,1)",[randomUUID(),entryId,paragraphId,accountId,prepared.characterId,messageId]);
 const client=await pool.connect();try{await client.query('BEGIN');await client.query('SET LOCAL ROLE qiyu_app');await client.query("SELECT set_config('app.account_id',$1,true)",[accountId]);await client.query('SELECT account_id FROM accounts WHERE account_id=$1 FOR UPDATE',[accountId]);const result=await purgeExpiredInteractions(client,accountId);assert.ok(result.expired_room_messages>=1);assert.ok(result.expired_activity_messages>=1);await client.query('COMMIT');}finally{client.release();}
 for(const [table,id,value] of [['companion_room_messages','message_id',prepared.messageId],['companion_activities','activity_id',activityId],['companion_activity_messages','message_id',messageId],['companion_activity_actions','action_id',actionId]]){const row=(await pool.query(`SELECT payload_json FROM ${table} WHERE ${id}=$1`,[value])).rows[0];assert.doesNotMatch(JSON.stringify(row),/retention-private/);}
 await host.withAccountTransaction(accountId,s=>{assert.equal(s.companionRoomMessages.has(prepared.messageId),false);assert.throws(()=>acceptRoomInput(s,{accountId,roomId:prepared.roomId,clientActionId:prepared.clientActionId,text:'retention-private-room-marker'}),{code:'ROOM_MESSAGE_EXPIRED'});},{roomScope:{roomId:prepared.roomId,clientActionId:prepared.clientActionId}});
 const cached=(await pool.query('SELECT response_status,response_body FROM idempotency_keys WHERE idempotency_key=$1',[cacheKey])).rows[0];assert.equal(cached.response_status,410);assert.equal(cached.response_body.error.code,'INTERACTION_CONTENT_EXPIRED');assert.doesNotMatch(JSON.stringify(cached),/retention-private/);
 const turns=await pool.query('SELECT payload_json FROM companion_room_turns WHERE room_id=$1',[prepared.roomId]);assert.ok(turns.rows.length);assert.doesNotMatch(JSON.stringify(turns.rows),/retention-private/);
 const call=(await pool.query('SELECT room_payload_json FROM call_sessions WHERE call_id=$1',[callId])).rows[0];assert.doesNotMatch(JSON.stringify(call),/retention-private/);assert.equal(call.room_payload_json.current,null);assert.deepEqual(call.room_payload_json.heard_commits,{});
 const entry=(await pool.query('SELECT state,payload_json FROM companion_journal_entries WHERE entry_id=$1',[entryId])).rows[0];assert.equal(entry.state,'NEEDS_REVIEW');assert.equal(entry.payload_json.paragraphs[0].invalidated,true);assert.equal(entry.payload_json.paragraphs[0].text,null);
 const action=(await pool.query('SELECT payload_json FROM companion_room_actions WHERE room_id=$1',[prepared.roomId])).rows[0].payload_json;assert.equal(action.result,null);assert.ok(action.retention_redacted_at);
});



