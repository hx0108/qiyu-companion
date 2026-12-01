'use strict';
// Caller owns an account-scoped short transaction. Lock room before snapshot or mutation.
async function loadRoomState(client,store,accountId,{roomId,turnId,clientActionId,beforeSeq,limit=50}={}) {
 if(!Number.isInteger(limit)||limit<1||limit>100)throw new TypeError('invalid room page size');
 const rooms=await client.query('SELECT payload_json,version,epoch,state FROM companion_rooms WHERE account_id=$1 AND room_id::text=$2 FOR UPDATE',[accountId,roomId]);
 for(const row of rooms.rows)store.companionRooms.set(roomId,{...row.payload_json,version:Number(row.version),epoch:Number(row.epoch),state:row.state});
 if(!rooms.rows.length)return;
 const turns=await client.query("SELECT payload_json FROM companion_room_turns WHERE account_id=$1 AND room_id=$2 AND (state IN ('PENDING','LEASED') OR turn_id=$3)",[accountId,roomId,turnId||null]);
 for(const row of turns.rows)store.companionRoomTurns.set(row.payload_json.turn_id,row.payload_json);
 const messages=await client.query(`SELECT payload_json FROM companion_room_messages WHERE account_id=$1 AND room_id=$2 AND (payload_json->>'retention_expires_at')::timestamptz>now() AND COALESCE(payload_json->>'state','COMMITTED')='COMMITTED' AND ($3::bigint IS NULL OR seq<$3) ORDER BY seq DESC LIMIT $4`,[accountId,roomId,beforeSeq||null,limit]);
 for(const row of messages.rows)store.companionRoomMessages.set(row.payload_json.message_id,row.payload_json);
 if(clientActionId){const actions=await client.query('SELECT payload_json FROM companion_room_actions WHERE account_id=$1 AND room_id=$2 AND client_action_id=$3',[accountId,roomId,clientActionId]);for(const row of actions.rows)store.companionRoomActions.set(`${roomId}:${clientActionId}`,row.payload_json);}
}
async function persistRoom(client,room,previous) {
 if(!previous){
  await client.query('INSERT INTO companion_rooms(room_id,account_id,state,epoch,version,payload_json) VALUES($1,$2,$3,$4,$5,$6::jsonb)',[room.room_id,room.account_id,room.state,room.epoch,room.version,JSON.stringify(room)]);
  for(const [index,id] of room.participant_ids.entries())await client.query('INSERT INTO companion_room_members(room_id,account_id,character_id,slot) VALUES($1,$2,$3,$4)',[room.room_id,room.account_id,id,index+1]);
 }else{
  if(JSON.stringify(room.participant_ids)!==JSON.stringify(previous.participant_ids))throw new Error('ROOM_MEMBERS_IMMUTABLE');
  const result=await client.query('UPDATE companion_rooms SET state=$3,epoch=$4,version=$5,payload_json=$6::jsonb WHERE account_id=$1 AND room_id=$2 AND version=$7 RETURNING room_id',[room.account_id,room.room_id,room.state,room.epoch,room.version,JSON.stringify(room),previous.version]);
  if(result.rowCount!==1)throw Object.assign(new Error('VERSION_CONFLICT'),{code:'VERSION_CONFLICT',status:409});
 }
}
async function persistRoomTurn(client,t){
 await client.query(`INSERT INTO companion_room_turns(turn_id,room_id,account_id,epoch,state,lease_token,lease_owner,lease_until,payload_json)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb) ON CONFLICT(turn_id) DO UPDATE SET epoch=EXCLUDED.epoch,state=EXCLUDED.state,lease_token=EXCLUDED.lease_token,lease_owner=EXCLUDED.lease_owner,lease_until=EXCLUDED.lease_until,payload_json=EXCLUDED.payload_json WHERE companion_room_turns.account_id=EXCLUDED.account_id`,[t.turn_id,t.room_id,t.account_id,t.epoch,t.state,t.lease_token,t.lease_owner,t.lease_until,JSON.stringify(t)]);
}
async function persistRoomMessage(client,m){await client.query('INSERT INTO companion_room_messages(message_id,room_id,account_id,seq,domain,speaker_character_id,payload_json) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)',[m.message_id,m.room_id,m.account_id,m.seq,m.domain,m.speaker_character_id,JSON.stringify(m)]);}
async function persistRoomAction(client,a){await client.query('INSERT INTO companion_room_actions(action_id,room_id,account_id,client_action_id,payload_json) VALUES($1,$2,$3,$4,$5::jsonb)',[a.action_id,a.room_id,a.account_id,a.client_action_id,JSON.stringify(a)]);}
module.exports={loadRoomState,persistRoom,persistRoomTurn,persistRoomMessage,persistRoomAction};

async function cancelCharacterRooms(client,accountId,characterId){
 const exists=await client.query("SELECT to_regclass('public.companion_rooms') AS table_name");
 if(!exists.rows[0]?.table_name)return;
 const rooms=await client.query(`UPDATE companion_rooms r SET state='CANCELLED',epoch=r.epoch+1,version=r.version+1,
 payload_json=r.payload_json || jsonb_build_object('state','CANCELLED','epoch',r.epoch+1,'version',r.version+1)
 WHERE r.account_id=$1 AND r.state='ACTIVE' AND EXISTS(SELECT 1 FROM companion_room_members m WHERE m.room_id=r.room_id AND m.account_id=$1 AND m.character_id=$2) RETURNING r.room_id,r.payload_json`,[accountId,characterId]);
 for(const row of rooms.rows){
  const room=row.payload_json;
  const event=require('../domain/room-events').recordRoomEvent({companionRoomEvents:new Map()},room,'room.stopped');
  await client.query('UPDATE companion_rooms SET payload_json=$3::jsonb WHERE account_id=$1 AND room_id=$2',[accountId,row.room_id,JSON.stringify(room)]);
  await require('./postgres-room-events').persistRoomEvent(client,event);
 }
 if(rooms.rows.length)await client.query(`UPDATE companion_room_turns SET state='CANCELLED',lease_owner=NULL,lease_token=NULL,lease_until=NULL,
 payload_json=payload_json || jsonb_build_object('state','CANCELLED','lease_owner',NULL,'lease_token',NULL,'lease_until',NULL)
 WHERE account_id=$1 AND room_id=ANY($2::uuid[]) AND state IN ('PENDING','LEASED')`,[accountId,rooms.rows.map(r=>r.room_id)]);
}
module.exports.cancelCharacterRooms=cancelCharacterRooms;

async function listRoomMetadata(client,accountId,{limit=20,before=null}={}){
 if(!Number.isInteger(limit)||limit<1||limit>50||(before!==null&&(typeof before!=='string'||!/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(before))))throw Object.assign(new Error('VALIDATION_ERROR'),{code:'VALIDATION_ERROR',status:400});
 const result=await client.query(`SELECT room_id,payload_json->'participant_ids' AS participant_ids,domain,state,epoch,version FROM companion_rooms
 WHERE account_id=$1 AND ($2::uuid IS NULL OR room_id<$2::uuid) ORDER BY room_id DESC LIMIT $3`,[accountId,before,limit+1]);
 return result.rows.map(row=>({...row,epoch:Number(row.epoch),version:Number(row.version)}));
}
module.exports.listRoomMetadata=listRoomMetadata;
