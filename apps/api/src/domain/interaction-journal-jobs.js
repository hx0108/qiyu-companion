'use strict';
const { randomUUID } = require('node:crypto');
const { createJournal } = require('./interaction-journal');
const {journalScope,sameJournalSource}=require('./interaction-journal-scope');
function fail(code,status=409){throw Object.assign(new Error(code),{code,status});}
function owned(store,accountId,jobId){const job=store.companionJobs.get(jobId);if(!job||job.account_id!==accountId||job.kind!=='JOURNAL_GENERATE')fail('RESOURCE_NOT_FOUND',404);return job;}
function publicJob(job){const {sources,lease_token,usage_receipts,...view}=job;return structuredClone(view);}
function enqueueJournalJob(store,{accountId,characterId,roomId,domain='PRIVATE_REAL',sources,sourceResolver}){
 const revocationEpoch=store.accounts.get(accountId)?.revocation_epoch;
 const scope=journalScope(store,{accountId,characterId,roomId,domain});
 if(!['PRIVATE_REAL','FICTION','ROOM_REAL'].includes(domain)||!Array.isArray(sources)||!sources.length||sources.length>10)fail('JOURNAL_SOURCE_REQUIRED',400);
 if(!Number.isInteger(revocationEpoch)||revocationEpoch<0)fail('VALIDATION_ERROR',400);
 sources=sources.map(ref=>{if(!['MESSAGE','RELATIONSHIP_ASSET','LIFE_EVENT','ACTIVITY_MESSAGE','ROOM_MESSAGE'].includes(ref.source_type))fail('JOURNAL_SOURCE_INVALID',400);const source=sourceResolver(ref.source_type,ref.source_id);if(!source||source.account_id!==accountId||!sameJournalSource(source,{account_id:accountId,character_id:characterId,room_id:roomId,domain})||source.deleted_at)fail('JOURNAL_SOURCE_INVALID');return {source_type:ref.source_type,source_id:ref.source_id,version:source.version,revocation_epoch:source.revocation_epoch??0};});
 if(new Set(sources.map(s=>`${s.source_type}:${s.source_id}`)).size!==sources.length)fail('JOURNAL_SOURCE_INVALID',400);
 const now=new Date().toISOString(),job={job_id:randomUUID(),kind:'JOURNAL_GENERATE',account_id:accountId,...scope,domain,sources:structuredClone(sources),revocation_epoch:revocationEpoch,state:'PENDING',version:1,epoch:1,attempts:0,lease_owner:null,lease_token:null,lease_until:null,result_entry_id:null,error_code:null,created_at:now,updated_at:now};
 store.companionJobs.set(job.job_id,job);return publicJob(job);
}
function checkJournalContext(store,job){
 const scope=journalScope(store,{accountId:job.account_id,characterId:job.character_id,roomId:job.room_id,domain:job.domain});
 if(scope.character_version!==job.character_version||scope.room_epoch!==job.room_epoch||store.accounts.get(job.account_id)?.revocation_epoch!==job.revocation_epoch)fail('JOURNAL_CONTEXT_CHANGED');
}
function getJournalJob(store,{accountId,jobId}){return publicJob(owned(store,accountId,jobId));}
function claimJournalJob(store,{accountId,jobId,workerId,leaseMs=30000,now=Date.now()}){
 const job=owned(store,accountId,jobId);if(job.state!=='PENDING')fail('JOB_NOT_PENDING');if(!workerId||!Number.isInteger(leaseMs)||leaseMs<1000||leaseMs>300000)fail('VALIDATION_ERROR',400);
 checkJournalContext(store,job);
 job.state='RUNNING';job.attempts++;job.version++;job.lease_owner=workerId;job.lease_token=randomUUID();job.lease_until=new Date(now+leaseMs).toISOString();job.updated_at=new Date(now).toISOString();return structuredClone(job);
}
function checkLease(job,{leaseToken,epoch,now=Date.now()}){if(job.state!=='RUNNING'||job.lease_token!==leaseToken||job.epoch!==epoch||Date.parse(job.lease_until)<=now)fail('JOB_LEASE_LOST');}
function commitJournalJob(store,{accountId,jobId,leaseToken,epoch,paragraphs,sourceResolver,revocationEpoch,now=Date.now()}){
 const job=owned(store,accountId,jobId);checkLease(job,{leaseToken,epoch,now});checkJournalContext(store,job);
 const entry=createJournal(store,{accountId,characterId:job.character_id,roomId:job.room_id,domain:job.domain,sources:job.sources,paragraphs,sourceResolver});
 job.state='COMPLETED';job.result_entry_id=entry.entry_id;job.version++;job.lease_token=null;job.lease_until=null;job.updated_at=new Date(now).toISOString();return {job:publicJob(job),entry};
}
function failJournalJob(store,{accountId,jobId,leaseToken,epoch,errorCode='JOURNAL_GENERATION_FAILED',now=Date.now()}){
 const job=owned(store,accountId,jobId);checkLease(job,{leaseToken,epoch,now});job.state='FAILED';job.error_code=errorCode;job.version++;job.lease_token=null;job.lease_until=null;job.updated_at=new Date(now).toISOString();return publicJob(job);
}
function cancelJournalJob(store,{accountId,jobId,expectedVersion}){
 const job=owned(store,accountId,jobId);if(job.version!==expectedVersion)fail('VERSION_CONFLICT');if(!['PENDING','RUNNING'].includes(job.state))fail('JOB_TERMINAL');job.state='CANCELLED';job.epoch++;job.version++;job.lease_token=null;job.lease_until=null;job.updated_at=new Date().toISOString();return publicJob(job);
}
async function prepareJournalJob(snapshot,{generator,sourceResolver}){
 if(typeof generator!=='function')fail('JOURNAL_GENERATOR_UNAVAILABLE',503);
 const sources=snapshot.sources.map(ref=>{const source=sourceResolver(ref.source_type,ref.source_id);if(!source||source.account_id!==snapshot.account_id||!sameJournalSource(source,snapshot)||source.version!==ref.version||(source.revocation_epoch??0)!==ref.revocation_epoch||source.deleted_at)fail('JOURNAL_SOURCE_INVALID');return {...ref,text:source.text,actor:source.actor};});
 return generator({domain:snapshot.domain,character_id:snapshot.character_id,room_id:snapshot.room_id,sources});
}
// The host supplies transaction boundaries; generator runs after claim COMMIT and before result COMMIT.
async function runJournalJob({claim,prepare,commit,markFailed,generator}){
 if(typeof generator!=='function')fail('JOURNAL_GENERATOR_UNAVAILABLE',503);
 const lease=await claim();
 try{const input=await prepare(lease);const paragraphs=await generator(input);return await commit(lease,paragraphs);}
 catch(error){await markFailed(lease,error.code||'JOURNAL_GENERATION_FAILED');throw error;}
}
module.exports={enqueueJournalJob,getJournalJob,claimJournalJob,commitJournalJob,failJournalJob,cancelJournalJob,prepareJournalJob,runJournalJob};
