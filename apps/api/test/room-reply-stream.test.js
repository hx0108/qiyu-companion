'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {RoomReplyStreams,generateRoomReplyStream}=require('../src/domain/room-reply-stream');
test('real callback deltas await cumulative moderation and identity validation',async()=>{
 const shown=[],checked=[];
 await generateRoomReplyStream({input:{},generator:async(input,push)=>{await push('甲');assert.deepEqual(shown,['甲']);await push('乙');return{text:'甲乙'};},moderator:async text=>{checked.push(text);return{allowed:true};},assertCurrent:async()=>{},onDelta:async text=>shown.push(text)});
 assert.deepEqual(checked,['甲','甲乙']);
 await assert.rejects(generateRoomReplyStream({input:{},generator:async(i,push)=>{await push('拒绝');return{text:'拒绝'};},moderator:async()=>({allowed:false}),assertCurrent:async()=>{},onDelta:()=>assert.fail('rejected text leaked')}),/ROOM_OUTPUT_REJECTED/);
});
test('ephemeral replay is owner scoped, sequenced, bounded and expires without durable history',()=>{
 let now=0;const streams=new RoomReplyStreams({now:()=>now,ttlMs:10});const id=streams.open({account_id:'a',room_id:'r',turn_id:'t',epoch:2,speaker_id:'s'});
 streams.append(id,'a','甲');streams.append(id,'a','乙');assert.equal(streams.read(id,'a',1).events[0].seq,2);assert.throws(()=>streams.read(id,'b'),/SNAPSHOT_REQUIRED/);streams.close(id,'a');assert.throws(()=>streams.append(id,'a','丙'),/CLOSED/);now=10;assert.throws(()=>streams.read(id,'a'),/SNAPSHOT_REQUIRED/);
});
