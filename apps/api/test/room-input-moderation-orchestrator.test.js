'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {moderateRoomInput}=require('../src/domain/room-input-moderation-orchestrator');
test('invalid provider metadata records unknown and cannot finalize or retry',async()=>{
 let state='RESERVED',calls=0,finalized=0;
 const deps={reserve:async()=>({created:state==='RESERVED',record:{state}}),moderate:async()=>{calls++;return {decision:'PASS',providerRequestId:'x'.repeat(257)};},markUnknown:async()=>{state='UNKNOWN';},finalize:async()=>{finalized++;}};
 await assert.rejects(moderateRoomInput(deps),/ROOM_MODERATION_RESULT_INVALID/);
 await assert.rejects(moderateRoomInput(deps),/ROOM_MODERATION_OUTCOME_PENDING/);
 assert.equal(calls,1);assert.equal(finalized,0);assert.equal(state,'UNKNOWN');
});
test('review commits after moderation and replay never calls the provider again',async()=>{
 let calls=0,state='RESERVED',commits=0;const deps={reserve:async()=>({created:state==='RESERVED',record:{state}}),moderate:async()=>{calls++;return{decision:'REVIEW'};},markUnknown:async()=>{state='UNKNOWN';},finalize:async({result})=>{if(result)state='APPROVED';commits++;return 'ok';}};
 assert.equal(await moderateRoomInput(deps),'ok');assert.equal(await moderateRoomInput(deps),'ok');assert.equal(calls,1);assert.equal(commits,2);
});
test('unknown or blocked outcomes cannot create or repeat a request',async()=>{
 let state='RESERVED',calls=0,commits=0;const deps={reserve:async()=>({created:state==='RESERVED',record:{state}}),moderate:async()=>{calls++;throw Error('offline');},markUnknown:async()=>{state='UNKNOWN';},finalize:async()=>{commits++;}};
 await assert.rejects(moderateRoomInput(deps),/offline/);await assert.rejects(moderateRoomInput(deps),/OUTCOME_PENDING/);assert.equal(calls,1);assert.equal(commits,0);
});
test('a concurrent caller cannot invoke moderation while the first reservation is pending',async()=>{
 let claimed=false,calls=0,release,started;const wait=new Promise(r=>{release=r;}),entered=new Promise(r=>{started=r;});
 const deps={reserve:async()=>{if(claimed)return{created:false,record:{state:'RESERVED'}};claimed=true;return{created:true,record:{state:'RESERVED'}};},moderate:async()=>{calls++;started();await wait;return{decision:'PASS'};},markUnknown:async()=>assert.fail(),finalize:async()=> 'ok'};
 const first=moderateRoomInput(deps);await entered;await assert.rejects(moderateRoomInput(deps),/OUTCOME_PENDING/);release();assert.equal(await first,'ok');assert.equal(calls,1);
});
