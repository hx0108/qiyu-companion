'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {main}=require('../scripts/run-room-moderation-cleanup-isolated');
const base={NODE_ENV:'development',QIYU_ROOM_CLEANUP_ISOLATED:'true',QIYU_ROOM_CLEANUP_URL:'postgres://qiyu_ledger_cleanup_synthetic:synthetic@127.0.0.1:54381/qiyu_ledger_worker_synthetic',QIYU_ROOM_CLEANUP_ACCOUNT:'11111111-1111-4111-8111-111111111111',QIYU_ROOM_CLEANUP_ROOM:'22222222-2222-4222-8222-222222222222',QIYU_ROOM_CLEANUP_REQUEST_KEY:'key'};
test('isolated cleanup rejects unsafe target and unavailable independent reviewer',async()=>{
 let calls=[];const client={async query(q){calls.push(q);if(q.includes('FROM pg_roles w'))return {rows:[]};return {rows:[]};},release(){}};
 const poolFactory=()=>({connect:async()=>client,end:async()=>{}});
 await assert.rejects(main({env:{...base,QIYU_ROOM_CLEANUP_URL:base.QIYU_ROOM_CLEANUP_URL+'?host=elsewhere'},args:['--once'],poolFactory}),/DATABASE_INVALID/);assert.equal(calls.length,0);
 await assert.rejects(main({env:base,args:['--once'],poolFactory}),/IDENTITY_INVALID/);assert.ok(calls.includes('ROLLBACK'));assert.ok(!calls.some(q=>q.startsWith('DELETE')));
});
