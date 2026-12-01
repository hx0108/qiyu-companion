'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const {sampleLockWaits}=require('../scripts/benchmark-lock-sampler');
test('samples only explicitly named synthetic benchmark sessions',async()=>{let called=0;const pool={query:async(sql,args)=>{called++;assert.match(sql,/wait_event_type='Lock'/);assert.deepEqual(args,['qiyu-write-bench-test']);return {rows:[{wait_event:'transactionid',waiters:1}]};}};await assert.rejects(sampleLockWaits(pool,'production'));assert.equal(called,0);assert.deepEqual(await sampleLockWaits(pool,'qiyu-write-bench-test'),[{wait_event:'transactionid',waiters:1}]);});
