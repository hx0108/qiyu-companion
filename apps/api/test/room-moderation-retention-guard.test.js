'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {canPurgeRoomModeration}=require('../src/domain/room-moderation-retention-guard');
test('only final decisions past both retention and verified replay deadline without hold may be purged',()=>{
 const base={state:'APPROVED',finalizedAt:'2026-01-01T00:00:00Z',replayUntil:'2026-02-15T00:00:00Z',now:'2026-02-16T00:00:00Z',hold:false};
 assert.equal(canPurgeRoomModeration(base),true);
 for(const change of [{state:'UNKNOWN'},{state:'RESERVED'},{hold:true},{hold:undefined},{replayUntil:undefined},{replayUntil:'2026-02-17T00:00:00Z'},{finalizedAt:'2026-02-01T00:00:00Z'}])assert.equal(canPurgeRoomModeration({...base,...change}),false);
});
