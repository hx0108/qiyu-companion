'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {loadCompanionJob}=require('../src/persistence/postgres-companion-jobs');
test('pre086 database skips optional job scope without querying absent relation',async()=>{
 const queries=[];const client={query:async(sql)=>{queries.push(sql);return {rows:[{table_name:null}]};}};
 const store={companionJobs:new Map()};await loadCompanionJob(client,store,'owner',{activityId:'activity'});
 assert.equal(queries.length,1);assert.equal(store.companionJobs.size,0);assert.equal(store.companionJobsAvailable,false);
});
