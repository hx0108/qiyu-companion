'use strict';
const { reserveJobUsage, settleJobUsage } = require('./companion-job-usage');
const {randomUUID}=require('node:crypto');
const {applyGameAction}=require('./interaction-games');
const {prepareChainLine,commitChainLine}=require('./interaction-chain-worker');
const MAX_ATTEMPTS=3;
function fail(code,status=409){throw Object.assign(new Error(code),{code,status});}
function owned(store,accountId,jobId){const j=store.companionJobs.get(jobId);if(!j||j.account_id!==accountId||j.kind!=='CHAIN_GENERATE')fail('RESOURCE_NOT_FOUND',404);return j;}
function publicChainJob(j){return {job_id:j.job_id,activity_id:j.activity_id,round:j.round,state:j.state,attempts:j.attempts,error_code:j.error_code,result:j.result?JSON.parse(JSON.stringify(j.result)):null};}
function activityFor(store,accountId,id){const a=store.companionActivities.get(id);if(!a||a.account_id!==accountId||a.type!=='CHAIN')fail('RESOURCE_NOT_FOUND',404);return a;}
function enqueueChainJob(store,{accountId,activityId}){
 if(store.companionJobsAvailable===false)fail('CHAIN_WORKER_UNAVAILABLE',503);
 const a=activityFor(store,accountId,activityId);
 if(a.state!=='ACTIVE'||a.checkpoint_json.turns.length%2!==1)fail('CHAIN_NOT_WAITING');
 const existing=[...store.companionJobs.values()].find(j=>j.kind==='CHAIN_GENERATE'&&j.account_id===accountId&&j.activity_id===activityId&&j.round===a.checkpoint_json.round);
 if(existing){if(['PENDING','RUNNING','FAILED'].includes(existing.state)&&existing.activity_version!==a.version){existing.activity_version=a.version;if(existing.attempts>0)finish(existing,'FAILED','CHAIN_RESULT_UNKNOWN',Date.now(),true);else finish(existing,'PENDING',null,Date.now(),true);}return publicChainJob(existing);}
 const account=store.accounts.get(accountId);if(!account||account.account_status!=='OPEN')fail('ACCOUNT_UNAVAILABLE');
 const now=new Date().toISOString();const j={job_id:randomUUID(),account_id:accountId,character_id:a.character_id,kind:'CHAIN_GENERATE',domain:'ACTIVITY',activity_id:activityId,activity_version:a.version,round:a.checkpoint_json.round,revocation_epoch:account.revocation_epoch,state:'PENDING',version:1,epoch:1,attempts:0,lease_owner:null,lease_token:null,lease_until:null,error_code:null,result:null,created_at:now,updated_at:now};
 store.companionJobs.set(j.job_id,j);return publicChainJob(j);
}
function applyChainUserLineAndEnqueue(store,command){
 if(command.action!=='USER_LINE')fail('ACTION_INVALID',400);
 const activity=applyGameAction(store,command);
 const existing=[...store.companionJobs.values()].find(j=>j.kind==='CHAIN_GENERATE'&&j.account_id===command.accountId&&j.activity_id===command.activityId&&j.round===command.payload.round);
 return {activity,job:existing?publicChainJob(existing):enqueueChainJob(store,{accountId:command.accountId,activityId:command.activityId})};
}
function invalidateChainJobs(store,{accountId,activityId}){
 for(const j of store.companionJobs.values())if(j.kind==='CHAIN_GENERATE'&&j.account_id===accountId&&j.activity_id===activityId&&['PENDING','RUNNING','FAILED'].includes(j.state))finish(j,'CANCELLED','ACTIVITY_CANCELLED',Date.now(),true);
}
function finish(j,state,errorCode,now,bumpEpoch=false){j.state=state;j.error_code=errorCode;j.version++;if(bumpEpoch)j.epoch++;j.lease_owner=null;j.lease_token=null;j.lease_until=null;j.updated_at=new Date(now).toISOString();}
function checkContext(store,j){
 const a=activityFor(store,j.account_id,j.activity_id),c=store.characters.get(j.character_id),account=store.accounts.get(j.account_id);
 if(!account||account.account_status!=='OPEN'||account.revocation_epoch!==j.revocation_epoch)fail('PERMISSION_REVOKED');
 if(!c||c.account_id!==j.account_id||c.status!=='ACTIVE'||c.deleted_at)fail('CHARACTER_NOT_ACTIVE');
 if(a.state!=='ACTIVE'||a.version!==j.activity_version||a.checkpoint_json.round!==j.round||a.checkpoint_json.turns.length%2!==1)fail('CHAIN_CONTEXT_CHANGED');
 return a;
}
function checkLease(j,l,now){if(j.state!=='RUNNING'||j.epoch!==l.epoch||j.lease_token!==l.lease_token||j.lease_owner!==l.lease_owner||Date.parse(j.lease_until)<=now)fail('JOB_LEASE_LOST');}
async function executeChainJob({store,accountId,jobId,workerId,generateLine,moderateLine,clock=Date.now,leaseMs=30000}){
 if(typeof generateLine!=='function'||typeof moderateLine!=='function')fail('CHAIN_PROVIDER_UNAVAILABLE',503);
 if(!workerId||!Number.isInteger(leaseMs)||leaseMs<1||leaseMs>300000)fail('VALIDATION_ERROR',400);
 const transaction=(operation,options)=>store.withAccountTransaction?store.withAccountTransaction(accountId,operation,{lockMemory:true,lockDailyUsage:true,...options}):operation(store);
 const metadata=await transaction(s=>structuredClone(owned(s,accountId,jobId)),{companionJobScope:{jobId}});
 const options={companionJobScope:{jobId},activityScope:{activityId:metadata.activity_id,clientActionId:`chain-character-${metadata.round}`}};
 const claimed=await transaction(s=>{
  const j=owned(s,accountId,jobId),now=clock();
  if(j.state==='COMPLETED')return {completed:publicChainJob(j)};
  if(j.state==='CANCELLED')fail('JOB_CANCELLED');
  if(j.state==='FAILED'&&j.error_code==='CHAIN_RESULT_UNKNOWN')fail('CHAIN_RESULT_UNKNOWN');
  if(j.state==='RUNNING'&&Date.parse(j.lease_until)>now)fail('JOB_ALREADY_RUNNING');
  if(j.attempts>=MAX_ATTEMPTS){finish(j,'FAILED','CHAIN_RETRIES_EXHAUSTED',now);return {exhausted:true};}
  let a;try{a=checkContext(s,j);}catch(error){finish(j,'CANCELLED',error.code||'CHAIN_CONTEXT_CHANGED',now,true);return {rejected:error.code||'CHAIN_CONTEXT_CHANGED'};}
  const leaseToken=randomUUID(),leaseUntil=new Date(now+leaseMs).toISOString();
  reserveJobUsage(s,j,leaseToken,{opening:a.checkpoint_json.content[0],turns:a.checkpoint_json.turns},leaseUntil,new Date(now));
  j.state='RUNNING';j.attempts++;j.epoch++;j.version++;j.lease_owner=workerId;j.lease_token=leaseToken;j.lease_until=leaseUntil;j.updated_at=new Date(now).toISOString();j.error_code=null;
  return {lease:structuredClone(j),activity:structuredClone(a)};
 },options);
 if(claimed.rejected)fail(claimed.rejected);
 if(claimed.completed)return claimed.completed;if(claimed.exhausted)fail('CHAIN_RETRIES_EXHAUSTED');
 const l=claimed.lease;
 let output;
 const settle=()=>transaction(s=>settleJobUsage(s,owned(s,accountId,jobId),l.lease_token,output?.usage),options);
 try{
  const command=await prepareChainLine({companionActivities:new Map([[l.activity_id,claimed.activity]])},{accountId,activityId:l.activity_id,generateLine:async input=>{output=await generateLine(input);if(await settle())fail('CHAIN_USAGE_EXCEEDS_RESERVATION');return output;},moderateLine});
  return await transaction(s=>{const j=owned(s,accountId,jobId);checkLease(j,l,clock());checkContext(s,j);j.result=commitChainLine(s,command);finish(j,'COMPLETED',null,clock());return publicChainJob(j);},options);
 }catch(error){
  await settle();
  await transaction(s=>{const j=owned(s,accountId,jobId);if(j.state==='RUNNING'&&j.lease_token===l.lease_token&&j.epoch===l.epoch)finish(j,'FAILED',error.code||'CHAIN_GENERATION_FAILED',clock());},options);
  throw error;
 }
}
module.exports={enqueueChainJob,applyChainUserLineAndEnqueue,invalidateChainJobs,executeChainJob,publicChainJob};
