'use strict';
const invalid=()=>Object.assign(new Error('VALIDATION_ERROR'),{code:'VALIDATION_ERROR',status:400});
function journalListOptions(params){
 const characterId=params.get('character_id'),roomId=params.get('room_id'),raw=params.get('limit'),limit=raw===null?20:Number(raw);
 if(Boolean(characterId)===Boolean(roomId)||!Number.isInteger(limit)||limit<1||limit>50)throw invalid();
 let before;
 if(params.has('cursor')){try{before=JSON.parse(Buffer.from(params.get('cursor'),'base64url').toString('utf8'));}catch{throw invalid();}
  if(!before||typeof before.created_at!=='string'||!Number.isFinite(Date.parse(before.created_at))||typeof before.entry_id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(before.entry_id))throw invalid();}
 return {...(roomId?{roomId}:{characterId}),limit,before};
}
function journalMetadata(item){return {entry_id:item.entry_id,character_id:item.character_id,...(item.room_id?{room_id:item.room_id,scope:'ROOM'}:{}),domain:item.domain,state:item.state,version:Number(item.version),created_at:new Date(item.created_at).toISOString(),updated_at:new Date(item.updated_at).toISOString()};}
function journalListPage(rows,limit){
 const entries=rows.slice(0,limit).map(journalMetadata),last=rows[Math.min(rows.length,limit)-1];
 return {entries,next_cursor:rows.length>limit?Buffer.from(JSON.stringify({created_at:last.created_at,entry_id:last.entry_id})).toString('base64url'):null};
}
module.exports={journalListOptions,journalListPage};
