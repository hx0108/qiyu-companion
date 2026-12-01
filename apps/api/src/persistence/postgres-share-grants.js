'use strict';
const {loadRoomState}=require('./postgres-rooms');
const decode=row=>({...row,source_version:Number(row.source_version),revocation_epoch:Number(row.revocation_epoch),version:Number(row.version),granted_at:new Date(row.granted_at).toISOString(),revoked_at:row.revoked_at?new Date(row.revoked_at).toISOString():null});
const conflict=()=>Object.assign(Error('VERSION_CONFLICT'),{code:'VERSION_CONFLICT',status:409});
async function loadShareGrants(client,store,accountId,{grantId,targetRoomId,targetCharacterId,sourceRefs=[],exportOnly=false,exportSources=false}={}){
 if(!exportOnly&&!grantId&&!targetRoomId&&!targetCharacterId&&!sourceRefs.length)throw new TypeError('Explicit share grant scope required');
 if(!Array.isArray(sourceRefs)||sourceRefs.length>100||sourceRefs.some(r=>!['MESSAGE','RELATIONSHIP_ASSET','ROOM_MESSAGE'].includes(r.source_type)||typeof r.source_id!=='string'))throw new TypeError('Invalid share source refs');
 store.companionShareGrants??=new Map();
 const result=await client.query(`SELECT g.* FROM companion_share_grants g WHERE account_id=$1 AND ($2::boolean OR grant_id::text=$3 OR target_room_id::text=$4 OR target_character_id::text=$5 OR EXISTS(SELECT 1 FROM jsonb_to_recordset($6::jsonb) AS ref(source_type text,source_id text) WHERE ref.source_type=g.source_type AND ref.source_id=g.source_id::text))`,[accountId,exportOnly,grantId??null,targetRoomId??null,targetCharacterId??null,JSON.stringify(sourceRefs)]);
 for(const row of result.rows){const grant=decode(row);store.companionShareGrants.set(grant.grant_id,grant);}
 if(exportOnly&&!exportSources)return;
 const grants=result.rows.map(decode),rooms=new Set([targetRoomId,...grants.map(g=>g.target_room_id)].filter(Boolean));
 for(const roomId of rooms)if(!store.companionRooms.has(roomId))await loadRoomState(client,store,accountId,{roomId});
 // Private MESSAGE/ASSET originals already belong to the base request snapshot;
 // room originals may be outside its recent history window, so fetch exact refs.
 const ids=[...new Set([...sourceRefs,...grants].filter(r=>r.source_type==='ROOM_MESSAGE').map(r=>r.source_id))];
 if(ids.length){const messages=await client.query('SELECT payload_json FROM companion_room_messages WHERE account_id=$1 AND message_id=ANY($2::uuid[])',[accountId,ids]);for(const row of messages.rows){const m=row.payload_json;store.companionRoomMessages.set(m.message_id,m);if(!store.companionRooms.has(m.room_id)){const origin=await client.query('SELECT payload_json,state,version,epoch FROM companion_rooms WHERE account_id=$1 AND room_id=$2',[accountId,m.room_id]);for(const r of origin.rows)store.companionRooms.set(m.room_id,{...r.payload_json,state:r.state,version:Number(r.version),epoch:Number(r.epoch)});}}}
}
async function persistShareGrant(client,item,previous){
 const keys=['grant_id','account_id','domain','source_type','source_id','source_version','origin_character_id','origin_room_id','target_character_id','target_room_id','revocation_epoch','granted_at'];
 if(!previous){await client.query(`INSERT INTO companion_share_grants(grant_id,account_id,domain,source_type,source_id,source_version,origin_character_id,origin_room_id,target_character_id,target_room_id,revocation_epoch,state,version,granted_at,revoked_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,[...keys.slice(0,11).map(k=>item[k]),item.state,item.version,item.granted_at,item.revoked_at]);return;}
 if(keys.some(k=>item[k]!==previous[k])||item.version!==previous.version+1||previous.state!=='ACTIVE'||item.state!=='REVOKED'||!item.revoked_at)throw conflict();
 const result=await client.query("UPDATE companion_share_grants SET state='REVOKED',version=$3,revoked_at=$4 WHERE account_id=$1 AND grant_id=$2 AND version=$5 AND state='ACTIVE' RETURNING grant_id",[item.account_id,item.grant_id,item.version,item.revoked_at,previous.version]);if(result.rowCount!==1)throw conflict();
}
module.exports={loadShareGrants,persistShareGrant};
