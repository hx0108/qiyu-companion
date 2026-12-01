'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {snapshotRoomSpeaker,assertRoomSpeakerSnapshot}=require('../src/domain/room-speaker-profile');
function fixture(){const c={character_id:'c',account_id:'a',name:'合成角色',status:'ACTIVE',active_persona_version:1,persona_history:[{version:1,state:'STABLE',persona:{personality:'温和',relationship_to_user:'private relation',worldview:'现实',hard_boundaries:['尊重'],private_memory:'secret'}}]};return {c,store:{characters:new Map([['c',c]]),messages:new Proxy({}, {get(){throw Error('private read');}}),assets:new Proxy({}, {get(){throw Error('private read');}})}};}
test('approved profile is allowlisted and freezes an existing released version',()=>{
 const {c,store}=fixture();const snapshot=snapshotRoomSpeaker(store,{accountId:'a',characterId:'c'});assert.equal(snapshot.persona.personality,'温和');assert.equal(JSON.stringify(snapshot).includes('private'),false);assert.equal(JSON.stringify(snapshot).includes('secret'),false);
 c.persona_history[0].state='RETIRED';c.active_persona_version=2;c.persona_history.push({version:2,state:'STABLE',persona:{personality:'活泼'}});assert.equal(assertRoomSpeakerSnapshot(store,{accountId:'a',snapshot}),snapshot);assert.equal(snapshotRoomSpeaker(store,{accountId:'a',characterId:'c'}).persona.personality,'活泼');
 c.persona_history[0].persona.personality='changed';assert.throws(()=>assertRoomSpeakerSnapshot(store,{accountId:'a',snapshot}),/ROOM_PERSONA_UNAVAILABLE/);
});
test('missing, rejected, draft, revoked and foreign profiles never get an approval fallback',()=>{
 for(const state of [undefined,'DRAFT','EVALUATING','SHADOW','CANARY','REJECTED','ROLLED_BACK','RETIRED']){const {c,store}=fixture();c.persona_history[0].state=state;assert.throws(()=>snapshotRoomSpeaker(store,{accountId:'a',characterId:'c'}),/ROOM_PERSONA_UNAVAILABLE/);}
 const {c,store}=fixture(),snapshot=snapshotRoomSpeaker(store,{accountId:'a',characterId:'c'});assert.throws(()=>snapshotRoomSpeaker(store,{accountId:'other',characterId:'c'}),/ROOM_PERSONA_UNAVAILABLE/);c.persona_history=[];assert.throws(()=>assertRoomSpeakerSnapshot(store,{accountId:'a',snapshot}),/ROOM_PERSONA_UNAVAILABLE/);
});
test('snapshot validation survives JSONB key reordering while rejecting changed persona',()=>{
 const {c,store}=fixture(),snapshot=snapshotRoomSpeaker(store,{accountId:'a',characterId:'c'});
 snapshot.persona=Object.fromEntries(Object.entries(snapshot.persona).reverse());
 assert.equal(assertRoomSpeakerSnapshot(store,{accountId:'a',snapshot}),snapshot);
 c.persona_history[0].persona.worldview='different';assert.throws(()=>assertRoomSpeakerSnapshot(store,{accountId:'a',snapshot}),/ROOM_PERSONA_UNAVAILABLE/);
});
