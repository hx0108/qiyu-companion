'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {loadActivityState}=require('../src/persistence/postgres-activities');
function store(){return {companionActivities:new Map(),companionActivityActions:new Map()};}
test('loads requested idempotency action beyond the former 200-row history cap',async()=>{
 const calls=[];const action={activity_id:'activity',client_action_id:'action-250',result:{version:251}};
 const client={query:async(sql,args)=>{calls.push({sql,args});if(calls.length===1)return {rows:[{payload_json:{activity_id:'activity'},version:300}]};assert.match(sql,/client_action_id=\$3/);assert.doesNotMatch(sql,/LIMIT 200/);assert.deepEqual(args,['account','activity','action-250']);return {rows:[{payload_json:action}]};}};
 const target=store();await loadActivityState(client,target,'account',{activityId:'activity',clientActionId:'action-250'});assert.equal(target.companionActivityActions.get('activity:action-250').result.version,251);assert.equal(calls.length,2);
});
test('read-only activity retrieval pays no action-history query',async()=>{let count=0;await loadActivityState({query:async()=>{count++;return {rows:[{payload_json:{activity_id:'activity'},version:1}]};}},store(),'account',{activityId:'activity'});assert.equal(count,1);});
