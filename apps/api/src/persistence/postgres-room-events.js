'use strict';
async function loadRoomEvents(client,store,accountId,{roomId,afterSeq=0,limit=50}){
 if(!Number.isSafeInteger(afterSeq)||afterSeq<0||!Number.isInteger(limit)||limit<1||limit>100)throw Object.assign(Error('VALIDATION_ERROR'),{code:'VALIDATION_ERROR',status:400});
 const rooms=await client.query('SELECT payload_json,version,epoch,state FROM companion_rooms WHERE account_id=$1 AND room_id::text=$2 FOR SHARE',[accountId,roomId]);
 if(!rooms.rows.length)return;
 const row=rooms.rows[0];store.companionRooms.set(roomId,{...row.payload_json,version:Number(row.version),epoch:Number(row.epoch),state:row.state});
 const rows=await client.query('SELECT payload_json FROM companion_room_events WHERE account_id=$1 AND room_id=$2 AND event_seq>$3 ORDER BY event_seq LIMIT $4',[accountId,roomId,afterSeq,limit+1]);
 store.companionRoomEvents??=new Map();for(const row of rows.rows)store.companionRoomEvents.set(row.payload_json.event_id,row.payload_json);
}
async function persistRoomEvent(client,event){
 await client.query('INSERT INTO companion_room_events(event_id,account_id,room_id,event_seq,type,payload_json,created_at) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7)',[event.event_id,event.account_id,event.room_id,event.event_seq,event.type,JSON.stringify(event),event.created_at]);
 await client.query('DELETE FROM companion_room_events WHERE account_id=$1 AND room_id=$2 AND event_seq<$3',[event.account_id,event.room_id,Math.max(1,event.event_seq-999)]);
}
module.exports={loadRoomEvents,persistRoomEvent};
