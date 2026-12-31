'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {DevelopmentStore}=require('../src/domain/store');const {createRoom,acceptRoomInput,stopRoom,claimRoomTurn,commitRoomTurn}=require('../src/domain/room-service');const {readRoomEvents}=require('../src/domain/room-events');
test('each accepted round identifies speakers and completes once; interruption cancels only its pending round',()=>{
 const store=new DevelopmentStore(),accountId='acct_dev_alice';for(const id of ['a','b'])store.characters.set(id,{account_id:accountId,status:'ACTIVE'});
 const room=createRoom(store,{accountId,characterIds:['a','b']});
 const first=acceptRoomInput(store,{accountId,roomId:room.room_id,clientActionId:'first',text:'hello'});
 for(let i=0;i<2;i++){
  const lease=claimRoomTurn(store,{accountId,roomId:room.room_id,workerId:'worker'});
  commitRoomTurn(store,{accountId,turnId:lease.turn_id,workerId:'worker',leaseToken:lease.lease_token,epoch:lease.epoch,text:'reply',moderation:{allowed:true,text:'reply'}});
 }
 const second=acceptRoomInput(store,{accountId,roomId:room.room_id,clientActionId:'second',text:'next'});
 stopRoom(store,{accountId,roomId:room.room_id});stopRoom(store,{accountId,roomId:room.room_id});
 const events=readRoomEvents(store,{accountId,roomId:room.room_id}).events;
 assert.equal(events.filter(e=>e.type==='accepted').length,2);
 assert.deepEqual(events.filter(e=>e.type==='speaker.selected').map(e=>e.payload.speaker_id),['a','b']);
 assert.deepEqual(events.filter(e=>e.type==='turn.completed').map(e=>e.payload.turn_id),[first.turn.turn_id]);
 assert.deepEqual(events.filter(e=>e.type==='turn.cancelled').map(e=>e.payload.turn_id),[second.turn.turn_id]);
 assert.equal(events.filter(e=>e.type==='reply.committed').length,2);
});
test('public room events are monotonic, idempotent and contain no lease or message body',()=>{
 const store=new DevelopmentStore(),accountId='acct_dev_alice';for(const id of ['a','b'])store.characters.set(id,{account_id:accountId,status:'ACTIVE'});
 const room=createRoom(store,{accountId,characterIds:['a','b']});const command={accountId,roomId:room.room_id,clientActionId:'input',text:'private body not in event'};acceptRoomInput(store,command);const size=store.companionRoomEvents.size;acceptRoomInput(store,command);assert.equal(store.companionRoomEvents.size,size);
 const lease=claimRoomTurn(store,{accountId,roomId:room.room_id,workerId:'w'});const output={accountId,turnId:lease.turn_id,workerId:'w',leaseToken:lease.lease_token,epoch:lease.epoch,text:'answer',moderation:{allowed:true,text:'answer'}};commitRoomTurn(store,output);const committed=store.companionRoomEvents.size;commitRoomTurn(store,output);assert.equal(store.companionRoomEvents.size,committed);stopRoom(store,{accountId,roomId:room.room_id});
 const page=readRoomEvents(store,{accountId,roomId:room.room_id,limit:2});assert.equal(page.has_more,true);assert.deepEqual(page.events.map(e=>e.event_seq),[1,2]);const rest=readRoomEvents(store,{accountId,roomId:room.room_id,afterSeq:2});assert.equal(rest.events.at(-1).type,'room.stopped');assert.doesNotMatch(JSON.stringify([...page.events,...rest.events]),/private body|lease_token|answer/);
 assert.throws(()=>readRoomEvents(store,{accountId:'other',roomId:room.room_id}),/RESOURCE_NOT_FOUND/);
 for(let i=0;i<1001;i++)stopRoom(store,{accountId,roomId:room.room_id});assert.equal(store.companionRoomEvents.size,1000);assert.throws(()=>readRoomEvents(store,{accountId,roomId:room.room_id,afterSeq:0}),/SNAPSHOT_REQUIRED/);
});
