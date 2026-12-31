'use strict';
const {runCharacterCleanupRestrictedStage}=require('../persistence/postgres-character-cleanup-worker');
const {runCharacterDeletionCleanup}=require('./character-deletion');
const {createCharacterMediaAttemptRepository}=require('../persistence/postgres-character-media-attempt');
const {purgeCharacterMediaVersions}=require('./character-media-recorded-delete');
// Restricted and application phases use separate identities and transactions.
// A crash between them leaves the ledger incomplete and a rerun is safe.
async function runCharacterCleanup({workerPool,store,accountId,characterId,deletionJobId,mediaStore=null,imageStore=null,mediaAttemptPool=null,restricted=runCharacterCleanupRestrictedStage}){
 const phase=await restricted({pool:workerPool,accountId,characterId,deletionJobId});
 if(phase?.stage!=='RESTRICTED_ROWS_REMOVED'||phase.deletion_job_id!==deletionJobId)throw Error('CHARACTER_CLEANUP_RESTRICTED_RECEIPT_INVALID');
 return store.withAccountTransaction(accountId,async scoped=>{
  const account=scoped.accounts.get(accountId),job=scoped.deletionJobs.get(deletionJobId);
  if(!account||!job||job.account_id!==accountId||job.character_id!==characterId||job.scope!=='CHARACTER'||!['ONLINE_DISABLED','IN_PROGRESS','FAILED','COMPLETED'].includes(job.state))throw Error('CHARACTER_CLEANUP_SCOPE_REJECTED');
  const purgeCosMedia = mediaAttemptPool
   ? (provider, objectKey) => purgeCharacterMediaVersions({
      repository: createCharacterMediaAttemptRepository(mediaAttemptPool, accountId),
      provider,
      objectKey
    })
   : null;
  return runCharacterDeletionCleanup(scoped,account,job,{mediaStore,imageStore,purgeCosMedia});
 },{lockMemory:true,characterDeletionScope:{characterId}});
}
module.exports={runCharacterCleanup};
