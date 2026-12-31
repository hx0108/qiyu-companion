'use strict';
const {loadRoomJournalSources}=require('./postgres-room-journal-sources');
async function loadCompanionJob(client,store,accountId,{jobId,activityId,recovery}={}){
 const exists=await client.query("SELECT to_regclass('public.companion_jobs') AS table_name");
 if(!exists.rows[0]?.table_name){store.companionJobsAvailable=false;return;}
 if(!jobId&&!activityId&&!recovery)throw new TypeError('jobId, activityId or recovery required');
 const result=recovery?await client.query(`SELECT payload_json,version FROM companion_jobs j WHERE account_id=$1 AND kind='JOURNAL_GENERATE' AND state IN ('PENDING','RUNNING') AND payload_json->>'domain'=$2 AND (CASE WHEN $2='ROOM_REAL' THEN room_id::text=$3 ELSE character_id::text=$3 END) AND ($2<>'FICTION' OR (jsonb_typeof(payload_json->'sources')='array' AND jsonb_array_length(payload_json->'sources')>0 AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(payload_json->'sources') s WHERE s->>'source_type'<>'ACTIVITY_MESSAGE' OR NOT EXISTS (SELECT 1 FROM companion_activity_messages m WHERE m.account_id=$1 AND m.activity_id::text=$4 AND m.character_id=j.character_id AND m.message_id::text=s->>'source_id' AND m.domain='FICTION')))) ORDER BY created_at DESC,job_id DESC LIMIT 1`,[accountId,recovery.domain,recovery.ownerId,recovery.activityId??null]):jobId?await client.query('SELECT payload_json,version FROM companion_jobs WHERE account_id=$1 AND job_id::text=$2',[accountId,jobId]):await client.query("SELECT payload_json,version FROM companion_jobs WHERE account_id=$1 AND kind='CHAIN_GENERATE' AND payload_json->>'activity_id'=$2 ORDER BY created_at LIMIT 5",[accountId,activityId]);
 if(recovery)store.journalRecoveryJob=null;
 for(const row of result.rows){const job={...row.payload_json,version:Number(row.version)};store.companionJobs.set(job.job_id,job);if(recovery)store.journalRecoveryJob=job;else await loadRoomJournalSources(client,store,accountId,job);}
}
async function persistCompanionJob(client,item,previous){
 const values=[item.job_id,item.account_id,item.character_id,item.kind,item.state,item.version,item.epoch,item.lease_owner,item.lease_token,item.lease_until,JSON.stringify(item)];
 if(!previous&&item.room_id){await client.query(`INSERT INTO companion_jobs(job_id,account_id,room_id,kind,state,version,epoch,lease_owner,lease_token,lease_until,payload_json) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb)`,[item.job_id,item.account_id,item.room_id,...values.slice(3)]);return;}
 if(!previous){await client.query(`INSERT INTO companion_jobs(job_id,account_id,character_id,kind,state,version,epoch,lease_owner,lease_token,lease_until,payload_json) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb)`,values);return;}
 if(item.version<=previous.version||item.account_id!==previous.account_id||item.character_id!==previous.character_id||item.room_id!==previous.room_id)throw Object.assign(new Error('Job version conflict'),{status:409,code:'VERSION_CONFLICT'});
 const result=await client.query(`UPDATE companion_jobs SET state=$5,version=$6,epoch=$7,lease_owner=$8,lease_token=$9,lease_until=$10,payload_json=$11::jsonb,updated_at=now() WHERE job_id=$1 AND account_id=$2 AND character_id IS NOT DISTINCT FROM $3::uuid AND kind=$4 AND version=$12 RETURNING job_id`,[...values,previous.version]);
 if(result.rowCount!==1)throw Object.assign(new Error('Job version conflict'),{status:409,code:'VERSION_CONFLICT'});
}
module.exports={loadCompanionJob,persistCompanionJob};
