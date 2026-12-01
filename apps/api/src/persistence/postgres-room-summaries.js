'use strict';
async function loadRoomSummaries(client,store,accountId,{roomId,sourceIds=[],requestId=null}){
 if(!store.companionRooms.has(roomId)){const rooms=await client.query('SELECT payload_json,version,epoch,state FROM companion_rooms WHERE account_id=$1 AND room_id=$2',[accountId,roomId]);for(const r of rooms.rows)store.companionRooms.set(roomId,{...r.payload_json,version:Number(r.version),epoch:Number(r.epoch),state:r.state});}
 const exists=await client.query("SELECT to_regclass('public.companion_room_summaries') AS name");if(!exists.rows[0]?.name)return;
 await client.query("UPDATE companion_room_summaries s SET state='INVALIDATED',version=version+1,payload_json=payload_json||jsonb_build_object('state','INVALIDATED','text',NULL,'version',version+1) WHERE account_id=$1 AND room_id=$2 AND state='ACTIVE' AND ((payload_json->>'retention_expires_at')::timestamptz<=now() OR EXISTS(SELECT 1 FROM jsonb_array_elements_text(s.payload_json->'source_ids') id WHERE NOT EXISTS(SELECT 1 FROM companion_room_messages m WHERE m.account_id=s.account_id AND m.room_id=s.room_id AND m.message_id::text=id AND m.payload_json->>'deleted_at' IS NULL AND m.payload_json->>'revoked_at' IS NULL AND (m.payload_json->>'retention_expires_at')::timestamptz>now())))",[accountId,roomId]);
 const rows=await client.query("SELECT payload_json FROM companion_room_summaries WHERE account_id=$1 AND room_id=$2 AND state IN ('ACTIVE','RUNNING') ORDER BY created_at DESC LIMIT 2",[accountId,roomId]);
 if(requestId){const prior=await client.query("SELECT payload_json FROM companion_room_summaries WHERE account_id=$1 AND room_id=$2 AND payload_json->>'request_id'=$3",[accountId,roomId,requestId]);for(const row of prior.rows)if(!rows.rows.some(r=>r.payload_json.summary_id===row.payload_json.summary_id))rows.rows.push(row);}
 store.companionRoomSummaries??=new Map();for(const row of rows.rows)store.companionRoomSummaries.set(row.payload_json.summary_id,row.payload_json);
 const ids=[...new Set([...sourceIds,...rows.rows.flatMap(r=>r.payload_json.source_ids)])];if(ids.length>300)throw Error('ROOM_SUMMARY_SOURCES_INVALID');
 if(ids.length){const messages=await client.query('SELECT payload_json FROM companion_room_messages WHERE account_id=$1 AND room_id=$2 AND message_id=ANY($3::uuid[])',[accountId,roomId,ids]);for(const row of messages.rows)store.companionRoomMessages.set(row.payload_json.message_id,row.payload_json);}
 if(rows.rows.some(r=>r.payload_json.shared_dependencies?.length))await require('./postgres-share-grants').loadShareGrants(client,store,accountId,{targetRoomId:roomId});
 for(const row of rows.rows){const item=row.payload_json;if(item.state==='ACTIVE'&&!require('../domain/room-summary').validRoomSummary(store,item)){item.state='INVALIDATED';item.text=null;item.version++;await client.query("UPDATE companion_room_summaries SET state='INVALIDATED',version=$3,payload_json=$4 WHERE account_id=$1 AND summary_id=$2",[accountId,item.summary_id,item.version,item]);store.companionRoomSummaries.set(item.summary_id,item);}}
 for(const row of rows.rows){const receipt=row.payload_json.usage_receipt;if(receipt?.state==='RESERVED'){const r=receipt.reservation;const usage=await client.query('SELECT * FROM daily_chat_usage WHERE account_id=$1 AND usage_date=$2 FOR UPDATE',[accountId,r.usage_date]);for(const u of usage.rows)store.dailyChatUsage.set(r.usage_key,{...u,usage_date:r.usage_date,chat_rounds:Number(u.chat_rounds),billed_input_tokens:Number(u.billed_input_tokens),reserved_input_tokens:Number(u.reserved_input_tokens)});}}
}
async function persistRoomSummary(client,item,previous){
 if(!previous)return client.query('INSERT INTO companion_room_summaries(summary_id,account_id,room_id,state,version,payload_json,created_at) VALUES($1,$2,$3,$4,$5,$6,$7)',[item.summary_id,item.account_id,item.room_id,item.state,item.version,item,item.created_at]);
 const r=await client.query('UPDATE companion_room_summaries SET state=$3,version=$4,payload_json=$5 WHERE account_id=$1 AND summary_id=$2 AND version=$6',[item.account_id,item.summary_id,item.state,item.version,item,previous.version]);if(r.rowCount!==1)throw Error('VERSION_CONFLICT');
}
module.exports={loadRoomSummaries,persistRoomSummary};





