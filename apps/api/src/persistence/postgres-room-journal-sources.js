'use strict';
async function loadRoomJournalSources(client,store,accountId,item){
 if(!item?.room_id||item.domain!=='ROOM_REAL')return;
 const rooms=await client.query('SELECT payload_json,version,epoch,state FROM companion_rooms WHERE account_id=$1 AND room_id=$2',[accountId,item.room_id]);
 for(const row of rooms.rows)store.companionRooms.set(item.room_id,{...row.payload_json,version:Number(row.version),epoch:Number(row.epoch),state:row.state});
 const ids=(item.sources||[]).filter(s=>s.source_type==='ROOM_MESSAGE').map(s=>s.source_id);
 if(!ids.length||ids.length>10)return;
 const rows=await client.query('SELECT payload_json FROM companion_room_messages WHERE account_id=$1 AND room_id=$2 AND message_id=ANY($3::uuid[])',[accountId,item.room_id,ids]);
 for(const row of rows.rows)store.companionRoomMessages.set(row.payload_json.message_id,row.payload_json);
 if(rows.rows.some(row=>row.payload_json.shared_dependencies?.length)){
  const exists=await client.query("SELECT to_regclass('public.companion_share_grants') AS table_name");
  if(exists.rows[0]?.table_name)await require('./postgres-share-grants').loadShareGrants(client,store,accountId,{targetRoomId:item.room_id});
 }
}
module.exports={loadRoomJournalSources};

