'use strict';
const test=require('node:test'),assert=require('node:assert/strict');const {createRoom,acceptRoomInput,stopRoom,claimRoomTurn,commitRoomTurn}=require('../src/domain/room-service');const {roomContext}=require('../src/domain/room-context');
function fixture(){const store={accounts:new Map(['owner','foreign'].map(id=>[id,{account_status:'OPEN',revocation_epoch:0}])),characters:new Map(['a','b','c'].map(id=>[id,{account_id:'owner',status:'ACTIVE'}])),companionRooms:new Map(),companionRoomTurns:new Map(),companionRoomMessages:new Map(),companionRoomActions:new Map()};const room=createRoom(store,{accountId:'owner',characterIds:['a','b','c']});return {store,roomId:room.room_id,accountId:'owner'};}
for(const [mode,count] of [['NATURAL',2],['DISCUSSION',6],['MENTION',3]])test(`${mode} scheduling has bounded speakers`,()=>{const f=fixture();const input={...f,text:'hello',clientActionId:'one',mode,mentionedIds:mode==='MENTION'?['c','a','b']:[]};const accepted=acceptRoomInput(f.store,input);assert.deepEqual(acceptRoomInput(f.store,input),accepted);assert.equal(f.store.companionRoomMessages.size,1);const speakers=[];for(let i=0;i<count;i++){const lease=claimRoomTurn(f.store,{...f,workerId:'w',now:10});assert.ok(lease);assert.equal(claimRoomTurn(f.store,{...f,workerId:'other',now:11}),null);speakers.push(lease.speaker_character_id);commitRoomTurn(f.store,{...f,turnId:lease.turn_id,workerId:'w',leaseToken:lease.lease_token,epoch:lease.epoch,text:'reply',moderation:{allowed:true,text:'reply'},now:12});}assert.equal(claimRoomTurn(f.store,{...f,workerId:'w',now:13}),null);if(mode==='MENTION')assert.deepEqual(speakers,['c','a','b']);});
for(const interrupt of ['stop','input','expire'])test(`${interrupt} rejects old worker commit`,()=>{const f=fixture();acceptRoomInput(f.store,{...f,text:'first',clientActionId:'one'});const lease=claimRoomTurn(f.store,{...f,workerId:'w',now:0,leaseMs:10});if(interrupt==='stop')stopRoom(f.store,f);if(interrupt==='input')acceptRoomInput(f.store,{...f,text:'interrupt',clientActionId:'two'});if(interrupt==='expire')claimRoomTurn(f.store,{...f,workerId:'new',now:11});assert.throws(()=>commitRoomTurn(f.store,{...f,turnId:lease.turn_id,workerId:'w',leaseToken:lease.lease_token,epoch:lease.epoch,text:'late',moderation:{allowed:true,text:'late'},now:12}),/ROOM_TURN_STALE/);assert.equal([...f.store.companionRoomMessages.values()].filter(m=>m.actor==='CHARACTER').length,0);});
test('room context excludes foreign/private/revoked/nonmember rows and never accesses private maps',()=>{const f=fixture();Object.defineProperty(f.store,'messages',{get(){throw Error('private accessed');}});acceptRoomInput(f.store,{...f,text:'allowed',clientActionId:'one'});for(const [id,patch] of [['private',{domain:'PRIVATE_REAL'}],['foreign',{account_id:'other'}],['revoked',{revoked_at:'now'}],['outsider',{actor:'CHARACTER',speaker_character_id:'outsider'}]])f.store.companionRoomMessages.set(id,{message_id:id,account_id:'owner',room_id:f.roomId,domain:'ROOM_REAL',actor:'USER',state:'COMMITTED',seq:2,text:'secret',...patch});assert.deepEqual(roomContext(f.store,{...f,speakerId:'a'}).map(m=>m.text),['allowed']);assert.throws(()=>roomContext(f.store,{...f,accountId:'other',speakerId:'a'}),/RESOURCE_NOT_FOUND/);});
test('members are fixed unique own active characters and actions reject conflicting replay',()=>{const f=fixture();assert.throws(()=>createRoom(f.store,{accountId:'owner',characterIds:['a','a']}),/ROOM_MEMBERS_INVALID/);assert.throws(()=>createRoom(f.store,{accountId:'foreign',characterIds:['a','b']}),/ROOM_MEMBER_UNAVAILABLE/);acceptRoomInput(f.store,{...f,text:'first',clientActionId:'one'});assert.throws(()=>acceptRoomInput(f.store,{...f,text:'different',clientActionId:'one'}),/IDEMPOTENCY_CONFLICT/);});

for (const reason of ['revocation','archived','missing-review','denied-review','wrong-review']) test(`commit rejects ${reason}`,()=>{
 const f=fixture();acceptRoomInput(f.store,{...f,text:'first',clientActionId:'one'});
 const lease=claimRoomTurn(f.store,{...f,workerId:'w',now:0});
 const command={...f,turnId:lease.turn_id,workerId:'w',leaseToken:lease.lease_token,epoch:lease.epoch,text:'reply',moderation:{allowed:true,text:'reply'},now:1};
 let error=/OUTPUT_NOT_APPROVED/;
 if(reason==='revocation'){f.store.accounts.get('owner').revocation_epoch++;error=/PERMISSION_REVOKED/;}
 if(reason==='archived'){f.store.characters.get('a').status='ARCHIVED';error=/ROOM_MEMBER_UNAVAILABLE/;}
 if(reason==='missing-review')delete command.moderation;
 if(reason==='denied-review')command.moderation.allowed=false;
 if(reason==='wrong-review')command.moderation.text='different';
 assert.throws(()=>commitRoomTurn(f.store,command),error);assert.equal(f.store.companionRoomMessages.size,1);
 if(reason==='archived'){f.store.characters.get('a').status='ACTIVE';assert.equal(f.store.companionRooms.get(f.roomId).state,'CANCELLED');assert.equal(claimRoomTurn(f.store,{...f,workerId:'w',now:2}),null);}
});
test('expired attempts consume finite generation budget and commits replay once',()=>{
 const f=fixture();acceptRoomInput(f.store,{...f,text:'first',clientActionId:'one'});
 claimRoomTurn(f.store,{...f,workerId:'w',now:0,leaseMs:1});
 const l=claimRoomTurn(f.store,{...f,workerId:'w',now:2,leaseMs:10});
 const command={...f,turnId:l.turn_id,workerId:'w',leaseToken:l.lease_token,epoch:l.epoch,text:'reply',moderation:{allowed:true,text:'reply'},now:3};
 const m=commitRoomTurn(f.store,command);assert.deepEqual(commitRoomTurn(f.store,command),m);
 assert.throws(()=>claimRoomTurn(f.store,{...f,workerId:'w',now:4}),/ROOM_BUDGET_EXHAUSTED/);assert.equal(f.store.companionRoomMessages.size,2);
});

test('asking all three room members schedules and commits one clean reply per member',()=>{
 const f=fixture(), input={...f,text:'你们三都在做什么',clientActionId:'ask-all'};
 const accepted=acceptRoomInput(f.store,input);
 assert.deepEqual(acceptRoomInput(f.store,input),accepted);
 const speakers=[];
 for(let i=0;i<3;i++){
  const turn=claimRoomTurn(f.store,{...f,workerId:'worker',now:1});
  speakers.push(turn.speaker_character_id);
  commitRoomTurn(f.store,{...f,turnId:turn.turn_id,workerId:'worker',leaseToken:turn.lease_token,epoch:turn.epoch,text:'在看书',moderation:{allowed:true,text:'在看书'},now:2});
 }
 assert.deepEqual(speakers.sort(),['a','b','c']);
 assert.equal(claimRoomTurn(f.store,{...f,workerId:'worker',now:3}),null);
});
test('remove role UUID in old replies while preserving a meaningful number',()=>{
 const {roomReplyText}=require('../src/domain/room-dialogue');
 assert.equal(roomReplyText('林丽（11111111-2222-3333-4444-555555555555）：我在读第23页。','林丽'),'我在读第23页。');
});
