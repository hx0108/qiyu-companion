'use strict';
const {randomUUID}=require('node:crypto');
const WINDOW=1000;
function recordRoomEvent(store,room,type,payload={}){
 if(!['room.created','message.committed','room.stopped','accepted','speaker.selected','reply.committed','turn.cancelled','turn.failed','turn.completed'].includes(type))throw Error('ROOM_EVENT_TYPE_INVALID');
 store.companionRoomEvents??=new Map();
 room.next_event_seq??=1;
 const seq=room.next_event_seq++;
 room.event_floor_seq=Math.max(1,room.next_event_seq-WINDOW);
 const event={event_id:randomUUID(),account_id:room.account_id,room_id:room.room_id,event_seq:seq,type,created_at:new Date().toISOString(),payload:{epoch:room.epoch,state:room.state}};
 if(type==='room.created')event.payload.participant_ids=[...room.participant_ids];
 if(type==='message.committed')Object.assign(event.payload,{message_id:payload.message_id,message_seq:payload.seq,actor:payload.actor,speaker_character_id:payload.speaker_character_id??null});
 if(['accepted','speaker.selected','reply.committed','turn.cancelled','turn.failed','turn.completed'].includes(type)){
  event.payload.turn_id=payload.turn_id;
  if(payload.speaker_character_id)event.payload.speaker_id=payload.speaker_character_id;
  if(payload.message_id)event.payload.message_id=payload.message_id;
  if(type==='turn.failed')event.payload.error_code=payload.error_code;
 }
 store.companionRoomEvents.set(event.event_id,event);
 for(const [id,item] of store.companionRoomEvents)if(item.room_id===room.room_id&&item.event_seq<room.event_floor_seq)store.companionRoomEvents.delete(id);
 return structuredClone(event);
}
function readRoomEvents(store,{accountId,roomId,afterSeq=0,limit=50}){
 if(!Number.isSafeInteger(afterSeq)||afterSeq<0||!Number.isInteger(limit)||limit<1||limit>100)throw Object.assign(Error('VALIDATION_ERROR'),{code:'VALIDATION_ERROR',status:400});
 const room=store.companionRooms.get(roomId);
 if(!room||room.account_id!==accountId)throw Object.assign(Error('RESOURCE_NOT_FOUND'),{code:'RESOURCE_NOT_FOUND',status:404});
 if(afterSeq<(room.event_floor_seq??1)-1)throw Object.assign(Error('SNAPSHOT_REQUIRED'),{code:'SNAPSHOT_REQUIRED',status:410});
 const rows=[...(store.companionRoomEvents?.values()??[])].filter(e=>e.account_id===accountId&&e.room_id===roomId&&e.event_seq>afterSeq).sort((a,b)=>a.event_seq-b.event_seq);
 const events=rows.slice(0,limit).map(({account_id,...event})=>structuredClone(event));
 return {events,next_after_seq:events.at(-1)?.event_seq??afterSeq,has_more:rows.length>limit,last_event_seq:(room.next_event_seq??1)-1};
}
module.exports={recordRoomEvent,readRoomEvents};
