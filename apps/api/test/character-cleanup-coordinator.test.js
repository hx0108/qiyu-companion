'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {runCharacterCleanup}=require('../src/domain/character-cleanup-coordinator');
test('restricted failure never enters application cleanup',async()=>{
 let entered=false;const store={withAccountTransaction:async()=>{entered=true;}};
 await assert.rejects(runCharacterCleanup({store,accountId:'a',characterId:'c',deletionJobId:'j',restricted:async()=>{throw Error('permission denied');}}),/permission denied/);assert.equal(entered,false);
});
test('wrong receipt or wrong ledger cannot start application cleanup',async()=>{
 let entered=false;const store={withAccountTransaction:async(_id,fn)=>{entered=true;return fn({accounts:new Map([['a',{}]]),deletionJobs:new Map([['j',{account_id:'a',character_id:'other',scope:'CHARACTER',state:'ONLINE_DISABLED'}]])});}};
 await assert.rejects(runCharacterCleanup({store,accountId:'a',characterId:'c',deletionJobId:'j',restricted:async()=>({stage:'RESTRICTED_ROWS_REMOVED',deletion_job_id:'other'})}),/RECEIPT_INVALID/);assert.equal(entered,false);
 await assert.rejects(runCharacterCleanup({store,accountId:'a',characterId:'c',deletionJobId:'j',restricted:async()=>({stage:'RESTRICTED_ROWS_REMOVED',deletion_job_id:'j'})}),/SCOPE_REJECTED/);assert.equal(entered,true);
});
