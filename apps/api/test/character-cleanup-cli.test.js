'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {main}=require('../scripts/run-character-cleanup-restricted');
const id='11111111-1111-4111-8111-111111111111';
const env={NODE_ENV:'development',QIYU_CHARACTER_CLEANUP_ENABLED:'true',QIYU_CHARACTER_CLEANUP_DATABASE_URL:'postgres://synthetic:secret@127.0.0.1:54352/qiyu_activities_test_rooms',QIYU_CHARACTER_CLEANUP_ACCOUNT_ID:id,QIYU_CHARACTER_CLEANUP_CHARACTER_ID:id,QIYU_CHARACTER_CLEANUP_JOB_ID:id};
test('restricted cleanup CLI requires explicit isolated scope and always closes its pool',async()=>{
 let created=0,closed=0,called=0,allowed=true;const poolFactory=()=>{created++;return{query:async()=>({rows:[{allowed}]}),end:async()=>{closed++;}};};
 for(const change of [{NODE_ENV:'production'},{QIYU_CHARACTER_CLEANUP_ENABLED:'false'},{QIYU_CHARACTER_CLEANUP_DATABASE_URL:'postgres://x:secret@remote/qiyu_activities_test_rooms'},{QIYU_CHARACTER_CLEANUP_DATABASE_URL:'postgres://x:secret@127.0.0.1/qiyu_activities_test_rooms?host=remote'},{QIYU_CHARACTER_CLEANUP_DATABASE_URL:'postgres://x:secret@127.0.0.1/qiyu_activities_test_rooms#unexpected'},{QIYU_CHARACTER_CLEANUP_JOB_ID:'invalid'}])await assert.rejects(main({env:{...env,...change},args:['--once'],poolFactory}));
 await assert.rejects(main({env,args:[],poolFactory}));assert.equal(created,0);
 const result=await main({env,args:['--once'],poolFactory,run:async scope=>{called++;assert.equal(scope.accountId,id);assert.equal(scope.characterId,id);assert.equal(scope.deletionJobId,id);return{stage:'RESTRICTED_ROWS_REMOVED'};}});
 assert.equal(result.stage,'RESTRICTED_ROWS_REMOVED');assert.equal(called,1);assert.equal(closed,1);
 allowed=false;await assert.rejects(main({env,args:['--once'],poolFactory,run:async()=>{called++;}}),/IDENTITY_INVALID/);assert.equal(called,1);assert.equal(closed,2);allowed=true;
 await assert.rejects(main({env,args:['--once'],poolFactory,run:async()=>{throw Error('failure');}}),/failure/);assert.equal(closed,3);
});
