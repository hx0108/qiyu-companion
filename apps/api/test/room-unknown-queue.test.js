'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {main}=require('../scripts/list-room-moderation-unknown-isolated');
test('unknown queue refuses non-synthetic database before opening a pool',async()=>{
 let opened=false;const poolFactory=()=>{opened=true;throw Error('unexpected');};
 const env={NODE_ENV:'development',QIYU_ROOM_UNKNOWN_ISOLATED:'true',QIYU_ROOM_UNKNOWN_URL:'postgresql://qiyu_app:x@127.0.0.1:54381/production',QIYU_ROOM_UNKNOWN_ACCOUNT:'00000000-0000-7000-8000-0000000000a1',QIYU_ROOM_UNKNOWN_LIMIT:'10'};
 await assert.rejects(main({env,args:['--once'],poolFactory}),/UNKNOWN_QUEUE_DATABASE_INVALID/);assert.equal(opened,false);
});
