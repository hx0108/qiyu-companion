'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {enqueueChainJob}=require('../src/domain/interaction-chain-jobs');
function fixture(state,attempts){const job={job_id:'j',account_id:'a',activity_id:'x',kind:'CHAIN_GENERATE',round:0,state,attempts,activity_version:1,version:1,epoch:1};return {job,store:{companionJobs:new Map([['j',job]]),companionActivities:new Map([['x',{account_id:'a',type:'CHAIN',state:'ACTIVE',version:3,checkpoint_json:{turns:['user'],round:0}}]])}};}
test('resume does not resubmit a possibly dispatched chain generation',()=>{for(const state of ['RUNNING','FAILED']){const {job,store}=fixture(state,1);const result=enqueueChainJob(store,{accountId:'a',activityId:'x'});assert.equal(result.state,'FAILED');assert.equal(job.error_code,'CHAIN_RESULT_UNKNOWN');}});
test('resume makes a never-started task pending',()=>{const {job,store}=fixture('PENDING',0);const result=enqueueChainJob(store,{accountId:'a',activityId:'x'});assert.equal(result.state,'PENDING');assert.equal(job.activity_version,3);});
