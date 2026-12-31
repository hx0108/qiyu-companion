'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const jobs = require('../src/domain/interaction-journal-jobs');
const { journalSourceResolver } = require('../src/domain/interaction-journal-sources');
const { executeJournalJob, reconcileJournalJob } = require('../src/domain/interaction-journal-runner');
function fixture() {
 const store = { dailyChatUsage:new Map(),accounts:new Map([['a',{revocation_epoch:0}]]),characters:new Map([['c',{account_id:'a',status:'ACTIVE',version:1}]]), conversations:new Map([['v',{account_id:'a',character_id:'c'}]]),messages:new Map([['m',{conversation_id:'v',actor:'USER',text:'今天看了电影'}]]),companionJobs:new Map(),companionJournalEntries:new Map(),companionJournalSources:new Map() };
 const job=jobs.enqueueJournalJob(store,{accountId:'a',characterId:'c',sources:[{source_type:'MESSAGE',source_id:'m'}],sourceResolver:journalSourceResolver(store,{accountId:'a',characterId:'c'})});
 return {store,accountId:'a',jobId:job.job_id};
}
const content=()=>[{kind:'FACT',text:'今天看了电影',source_keys:['MESSAGE:m']}];

test('archive cancels queued work before any provider call and restore never revives it', async () => {
 const f=fixture();let calls=0;
 const {changeCharacterState}=require('../src/domain/character-lifecycle');
 changeCharacterState(f.store,'a','c','archive',1);
 assert.equal(f.store.companionJobs.get(f.jobId).state,'CANCELLED');
 changeCharacterState(f.store,'a','c','restore',2);
 await assert.rejects(executeJournalJob({...f,generator:()=>{calls++;return content();},moderator:()=>({allowed:true})}),/JOB_NOT_PENDING/);
 assert.equal(calls,0);
 const stale=fixture();stale.store.characters.get('c').version++;
 await assert.rejects(executeJournalJob({...stale,generator:()=>{calls++;return content();},moderator:()=>({allowed:true})}),/JOURNAL_CONTEXT_CHANGED/);
 assert.equal(calls,0);
});
test('runner produces grounded draft and requires explicit allowed review',async()=>{
 const f=fixture();const result=await executeJournalJob({...f,generator:content,moderator:()=>({allowed:true})});assert.equal(result.job.state,'COMPLETED');assert.equal(result.entry.state,'DRAFT');
 const bad=fixture();await assert.rejects(executeJournalJob({...bad,generator:content,moderator:()=>({})}),/CONTENT_REJECTED/);assert.equal(bad.store.companionJobs.get(bad.jobId).state,'FAILED');assert.equal(bad.store.companionJournalEntries.size,0);
});
test('runner rejects invented facts, source changes, absent providers and sanitizes errors',async()=>{
 for(const mode of ['invent','source','provider','missing']){const f=fixture();const generator=mode==='missing'?undefined:()=>{if(mode==='provider')throw Error('secret provider content');if(mode==='source')f.store.messages.get('m').version=2;return mode==='invent'?[{kind:'FACT',text:'买了房子',source_keys:['MESSAGE:m']}]:content();};await assert.rejects(executeJournalJob({...f,generator,moderator:()=>({allowed:true})}));assert.equal(f.store.companionJobs.get(f.jobId).state,'FAILED');assert.equal(f.store.companionJournalEntries.size,0);assert.doesNotMatch(f.store.companionJobs.get(f.jobId).error_code,/secret/);}
});
test('expired lease reconciliation fences late commits and leaves retry to a new user job',async()=>{const f=fixture();const lease=jobs.claimJournalJob(f.store,{...f,workerId:'w',now:0,leaseMs:1000});const result=await reconcileJournalJob({...f,now:1001});assert.equal(result.state,'FAILED');assert.equal(result.epoch,lease.epoch+1);assert.equal(result.error_code,'JOURNAL_LEASE_EXPIRED');});

test('generation runs outside transactions and deletion committed during generation rejects result',async()=>{
 const f=fixture();let inside=false;
 f.store.withAccountTransaction=async(account,operation,options)=>{assert.equal(options.lockMemory,true);assert.equal(inside,false);inside=true;try{return await operation(f.store);}finally{inside=false;}};
 let release,started;const barrier=new Promise(r=>release=r),entered=new Promise(r=>started=r);
 const running=executeJournalJob({...f,generator:async()=>{assert.equal(inside,false);started();await barrier;return content();},moderator:()=>({allowed:true})});
 await entered;await f.store.withAccountTransaction('a',async s=>{s.messages.get('m').deleted_at=new Date().toISOString();},{lockMemory:true});release();await assert.rejects(running,/JOURNAL_SOURCE_INVALID/);assert.equal(f.store.companionJournalEntries.size,0);assert.equal(f.store.companionJobs.get(f.jobId).state,'FAILED');
});

test('journal shares chat quota, settles denied generation and rejects over-reservation',async()=>{
 const {reserveDailyChatUsage,commitDailyChatUsage,currentDailyChatUsage}=require('../src/domain/daily-chat-usage');
 const full=fixture();for(let i=0;i<100;i++){const r=reserveDailyChatUsage(full.store,{accountId:'a'});commitDailyChatUsage(full.store,r,{billedInputTokens:1});}let calls=0;await assert.rejects(executeJournalJob({...full,generator:()=>{calls++;return content();},moderator:()=>({allowed:true})}),/今日/);assert.equal(calls,0);
 const costly=fixture();await assert.rejects(executeJournalJob({...costly,generator:()=>({paragraphs:content(),usage:{input_tokens:999999}}),moderator:()=>({allowed:true})}),/USAGE_EXCEEDS/);const receipt=Object.values(costly.store.companionJobs.get(costly.jobId).usage_receipts)[0];assert.equal(receipt.state,'SETTLED');assert.equal(receipt.usage_discrepancy,'EXCEEDS_RESERVATION');assert.equal(currentDailyChatUsage(costly.store,'a').reserved_input_tokens,0);assert.equal(costly.store.companionJournalEntries.size,0);
});
