'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {main}=require('../scripts/run-room-moderation-recovery');
const base={NODE_ENV:'development',QIYU_ROOM_MODERATION_RECOVERY:'true',QIYU_ROOM_MODERATION_RECOVERY_URL:'postgres://qiyu_app:x@127.0.0.1:54377/qiyu_room_moderation_test',QIYU_ROOM_MODERATION_RECOVERY_ACCOUNT:'11111111-1111-4111-8111-111111111111',QIYU_ROOM_MODERATION_RECOVERY_CUTOFF:'2020-01-01T00:00:00Z',QIYU_ROOM_MODERATION_RECOVERY_LIMIT:'5'};
test('recovery requires explicit safe target and scoped identity',async()=>{
 let calls=[];const client={query:async q=>{calls.push(q);if(q.includes('current_user='))return {rows:[{allowed:true}]};if(q.includes('WITH expired'))return {rows:[{}]};return {rows:[]};},release(){}};const poolFactory=()=>({connect:async()=>client,end:async()=>{}});
 await assert.rejects(main({env:{...base,QIYU_ROOM_MODERATION_RECOVERY_URL:base.QIYU_ROOM_MODERATION_RECOVERY_URL+'?host=other'},args:['--once'],poolFactory}),/DATABASE_INVALID/);assert.equal(calls.length,0);
 assert.deepEqual(await main({env:base,args:['--once'],poolFactory}),{recovered:1});assert.ok(calls.includes('COMMIT'));
 calls=[];client.query=async q=>{calls.push(q);return {rows:q.includes('current_user=')?[{allowed:false}]:[]};};await assert.rejects(main({env:base,args:['--once'],poolFactory}),/IDENTITY_INVALID/);assert.ok(calls.includes('ROLLBACK'));assert.ok(!calls.some(q=>q.includes('WITH expired')));
});
