'use strict';
const {randomUUID}=require('node:crypto');
const fault=code=>Object.assign(Error(code),{code,status:410});
// Ephemeral previews are deliberately separate from durable, body-free events.
// Restart/expiry requires a committed-history snapshot, never regeneration.
class RoomReplyStreams{
 constructor({ttlMs=60000,maxStreams=100,now=Date.now}={}){this.ttlMs=ttlMs;this.maxStreams=maxStreams;this.now=now;this.streams=new Map();}
 open(identity){this.prune();if(this.streams.size>=this.maxStreams)throw fault('ROOM_STREAM_CAPACITY');const id=randomUUID();this.streams.set(id,{...identity,stream_id:id,expires:this.now()+this.ttlMs,events:[],length:0,closed:false});return id;}
 prune(){for(const [id,row]of this.streams)if(row.expires<=this.now())this.streams.delete(id);}
 owned(id,accountId){this.prune();const row=this.streams.get(id);if(!row||row.account_id!==accountId)throw fault('ROOM_STREAM_SNAPSHOT_REQUIRED');return row;}
 append(id,accountId,text){const row=this.owned(id,accountId);if(row.closed||typeof text!=='string'||!text||row.length+text.length>4000||row.events.length>=1000)throw fault('ROOM_STREAM_CLOSED');row.length+=text.length;const {room_id,turn_id,epoch,speaker_id,stream_id}=row;const event={type:'reply.delta',stream_id,room_id,turn_id,epoch,speaker_id,seq:row.events.length+1,payload:{text}};row.events.push(event);return structuredClone(event);}
 read(id,accountId,afterSeq=0){const row=this.owned(id,accountId);if(!Number.isSafeInteger(afterSeq)||afterSeq<0||afterSeq>row.events.length)throw fault('ROOM_STREAM_SNAPSHOT_REQUIRED');return{events:structuredClone(row.events.slice(afterSeq)),last_seq:row.events.length,closed:row.closed};}
 close(id,accountId,{discard=false}={}){const row=this.owned(id,accountId);if(discard){this.streams.delete(id);return;}row.closed=true;}
}
async function generateRoomReplyStream({generator,input,moderator,assertCurrent,onDelta}){
 let accumulated='',pending=Promise.resolve();
 const push=fragment=>{const run=pending.then(async()=>{if(typeof fragment!=='string'||!fragment||accumulated.length+fragment.length>4000)throw fault('ROOM_OUTPUT_INVALID');await assertCurrent();const candidate=accumulated+fragment;if((await moderator(candidate))?.allowed!==true)throw fault('ROOM_OUTPUT_REJECTED');await assertCurrent();await onDelta(fragment);accumulated=candidate;});pending=run;return run;};
 const result=await generator(input,push);await pending;
 if(result?.text!==accumulated)throw fault('ROOM_STREAM_FINAL_MISMATCH');
 await assertCurrent();return result;
}
module.exports={RoomReplyStreams,generateRoomReplyStream};
