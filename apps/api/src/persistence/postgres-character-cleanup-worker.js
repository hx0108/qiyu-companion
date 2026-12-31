'use strict';
const restrictedTargets=[
 ['asset_embedding_dead_letters','account_id=$1 AND asset_id IN(SELECT asset_id FROM relationship_assets WHERE account_id=$1 AND character_id=$2)'],
 ['asset_embedding_jobs','account_id=$1 AND (character_id=$2 OR asset_id IN(SELECT asset_id FROM relationship_assets WHERE account_id=$1 AND character_id=$2))'],
 ['relationship_asset_embeddings','account_id=$1 AND character_id=$2'],
 ['world_state_events','account_id=$1 AND character_id=$2'],
 ['character_world_states','account_id=$1 AND character_id=$2'],
 ['conversation_summary_jobs','account_id=$1 AND conversation_id IN(SELECT conversation_id FROM conversations WHERE account_id=$1 AND character_id=$2)']
];
async function runCharacterCleanupRestrictedStage({pool,accountId,characterId,deletionJobId,afterDelete=null}){
 const client=await pool.connect();try{await client.query('BEGIN');await client.query('SET LOCAL ROLE qiyu_character_cleanup_worker');await client.query("SELECT set_config('app.account_id',$1,true),set_config('app.deletion_job_id',$2,true)",[accountId,deletionJobId]);
 const job=(await client.query("SELECT character_id,state FROM deletion_jobs WHERE account_id=$1 AND deletion_job_id=$2 AND scope='CHARACTER'",[accountId,deletionJobId])).rows[0];if(!job||job.character_id!==characterId||!['ONLINE_DISABLED','FAILED','IN_PROGRESS'].includes(job.state))throw Object.assign(Error('CHARACTER_CLEANUP_SCOPE_REJECTED'),{code:'CHARACTER_CLEANUP_SCOPE_REJECTED'});
 const counts={};
 // Clear feedback and dependent dead letters before their parent jobs. RLS
 // restricts both operations to the character in the active deletion ledger.
 const feedback=await client.query('UPDATE message_feedback SET note=NULL WHERE account_id=$1',[accountId]);counts.message_feedback=feedback.rowCount;
 if(afterDelete)await afterDelete('message_feedback');
 const deadLetters=await client.query('DELETE FROM conversation_summary_dead_letters WHERE account_id=$1',[accountId]);counts.conversation_summary_dead_letters=deadLetters.rowCount;
 if(afterDelete)await afterDelete('conversation_summary_dead_letters');
 for(const [table,where] of restrictedTargets){const result=await client.query(`DELETE FROM ${table} WHERE account_id=$1`,[accountId]);counts[table]=result.rowCount;if(afterDelete)await afterDelete(table);}
 await client.query('COMMIT');return {deletion_job_id:deletionJobId,stage:'RESTRICTED_ROWS_REMOVED',counts};
 }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}finally{client.release();}
}
module.exports={runCharacterCleanupRestrictedStage,restrictedTargets};
