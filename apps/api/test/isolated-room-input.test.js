'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createIsolatedRoomInputHandler}=require('../src/development/isolated-room-input');
const deps={store:{},moderate:async()=>({decision:'PASS'}),idempotent:()=>{},executeRoomMessage:()=>{}};
const env={NODE_ENV:'development',QIYU_PERSISTENCE:'postgres',QIYU_ROOM_INPUT_SYNTHETIC:'true',DATABASE_URL:'postgresql://qiyu_app:synthetic@127.0.0.1:54381/qiyu_ledger_worker_synthetic1'};
test('isolated room runtime requires explicit synthetic database',()=>{
 assert.equal(createIsolatedRoomInputHandler({...env,QIYU_ROOM_INPUT_SYNTHETIC:'false'},deps),null);
 assert.equal(typeof createIsolatedRoomInputHandler(env,deps),'function');
 for(const DATABASE_URL of ['postgresql://qiyu_app:x@127.0.0.1:54381/production','postgresql://postgres:x@127.0.0.1:54381/qiyu_ledger_worker_synthetic1','postgresql://qiyu_app:x@127.0.0.1:54381/qiyu_ledger_worker_synthetic1?host=evil'])assert.throws(()=>createIsolatedRoomInputHandler({...env,DATABASE_URL},deps),/ROOM_SYNTHETIC_DATABASE_INVALID/);
 assert.throws(()=>createIsolatedRoomInputHandler({...env,NODE_ENV:'production'},deps),/ROOM_SYNTHETIC_DATABASE_INVALID/);
});
test('room input rejects a request key exceeding the ledger limit before storage',async()=>{
 const handler=createIsolatedRoomInputHandler(env,deps);
 await assert.rejects(handler({context:{req:{headers:{'idempotency-key':'x'.repeat(129)}}},accountId:'synthetic',roomId:'synthetic',body:{}}),error=>error.code==='IDEMPOTENCY_KEY_INVALID'&&error.status===400);
});
