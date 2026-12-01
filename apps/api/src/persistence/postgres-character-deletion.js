'use strict';
const payloadTables=[['companionRoomSummaries','companion_room_summaries','summary_id'],['companionRooms','companion_rooms','room_id'],['companionRoomTurns','companion_room_turns','turn_id'],['companionRoomMessages','companion_room_messages','message_id'],['companionRoomActions','companion_room_actions','action_id'],['companionActivities','companion_activities','activity_id'],['companionActivityActions','companion_activity_actions','action_id'],['companionActivityMessages','companion_activity_messages','message_id'],['companionJournalEntries','companion_journal_entries','entry_id'],['companionJobs','companion_jobs','job_id']];
async function loadCharacterDeletionScope(client,store,accountId,scope){
 if(!scope||typeof scope.characterId!=='string')throw Object.assign(Error('RESOURCE_NOT_FOUND'),{status:404,code:'RESOURCE_NOT_FOUND'});
 if(!store.characters.has(scope.characterId)){
  const prior=[...store.deletionJobs.values()].some(job=>job.account_id===accountId&&job.scope==='CHARACTER'&&job.character_id===scope.characterId&&job.state!=='CANCELLED');
  if(!prior||scope.impactOnly)throw Object.assign(Error('RESOURCE_NOT_FOUND'),{status:404,code:'RESOURCE_NOT_FOUND'});
 }
 for(const [collection,table,id] of payloadTables){const result=await client.query(`SELECT * FROM ${table} WHERE account_id=$1`,[accountId]);for(const row of result.rows){const item={...row.payload_json};for(const key of ['version','epoch','state'])if(row[key]!=null)item[key]=key==='state'?row[key]:Number(row[key]);store[collection].set(row[id],item);}}
 const refs=await client.query('SELECT * FROM companion_journal_sources WHERE account_id=$1',[accountId]);for(const row of refs.rows)store.companionJournalSources.set(row.journal_source_id, row);
 await require('./postgres-share-grants').loadShareGrants(client,store,accountId,{exportOnly:true});
 store.characterDeletionScopeComplete=true;store.characterDeletionCharacterId=scope.characterId;
}
function prepareCharacterDeletionFlush(store){
 // Normal sync callbacks must not delete referenced parent rows before the
 // dedicated ordered SQL pass. Keep only removed baseline rows for that pass.
 const cleanup=[...store.deletionJobs.values()].some(j=>j.scope==='CHARACTER'&&j.character_id===store.characterDeletionCharacterId&&['COMPLETED','FAILED'].includes(j.state));
 if(!cleanup)return;store.pendingCharacterCleanup=true;
 for(const [collection,ids] of Object.entries(store.pendingHardDeletes||{}))for(const id of ids){const old=store.baseline[collection]?.get(id);if(old)store[collection].set(id,structuredClone(old));}for(const ids of Object.values(store.pendingHardDeletes||{}))ids.clear();
}
async function finishCharacterDeletionFlush(store){
 const client=store.client,accountId=store.accountId,char=store.characterDeletionCharacterId;
 if(!store.pendingCharacterCleanup)return;
 const voiceTable=await client.query("SELECT to_regclass('public.character_voice_bindings') AS name");
 if(voiceTable.rows[0]?.name){const voice=await client.query('SELECT count(*)::int n FROM character_voice_bindings WHERE account_id=$1 AND character_id=$2',[accountId,char]);if(voice.rows[0].n)throw Object.assign(Error('CHARACTER_CLEANUP_VOICE_BINDING_REQUIRED'),{code:'CHARACTER_CLEANUP_VOICE_BINDING_REQUIRED',status:503});}
 for(const [table,where] of require('./postgres-character-cleanup-worker').restrictedTargets){const count=await client.query('SELECT count(*)::int n FROM '+table+' WHERE '+where,[accountId,char]);if(count.rows[0].n)throw Object.assign(Error('CHARACTER_CLEANUP_WORKER_REQUIRED'),{code:'CHARACTER_CLEANUP_WORKER_REQUIRED',status:503});}
 const feedback=await client.query('SELECT count(*)::int n FROM message_feedback WHERE account_id=$1 AND conversation_id IN(SELECT conversation_id FROM conversations WHERE account_id=$1 AND character_id=$2) AND note IS NOT NULL',[accountId,char]);
 if(feedback.rows[0].n)throw Object.assign(Error('CHARACTER_CLEANUP_FEEDBACK_AUTH_REQUIRED'),{code:'CHARACTER_CLEANUP_FEEDBACK_AUTH_REQUIRED',status:503});
 // Metadata tombstones retain FK identities. No private content survives in
 // the retained message/media rows, and failed media objects remain retryable.
 const args=[accountId,char];
 await client.query("UPDATE messages SET content_ciphertext=convert_to('','UTF8'),attachments='[]'::jsonb,deleted_at=now() WHERE conversation_id IN(SELECT conversation_id FROM conversations WHERE account_id=$1 AND character_id=$2)",args);
 await client.query("UPDATE conversations SET status='DELETED',deleted_at=now() WHERE account_id=$1 AND character_id=$2",args);
 await client.query("UPDATE media_jobs SET tts_text=NULL,transcript_text=NULL,scene_contract=NULL,voice_id=NULL,voice_version=NULL,voice_gender=NULL,authorization_record_id=NULL,state='DELETED',deleted_at=now() WHERE account_id=$1 AND character_id=$2",args);
 await client.query("UPDATE characters SET persona_json='{}'::jsonb,display_name='已删除角色',deleted_at=now(),status='DELETED',active_slot=NULL WHERE account_id=$1 AND character_id=$2",args);

 await client.query('UPDATE call_turns SET transcript_text=NULL WHERE account_id=$1 AND call_session_id IN(SELECT call_id FROM call_sessions WHERE account_id=$1 AND character_id=$2)',args);
 await client.query("UPDATE outbox_events SET payload_json='{}'::jsonb WHERE account_id=$1 AND character_id=$2",args);
 await client.query('DELETE FROM proactive_messages WHERE account_id=$1 AND character_id=$2',args);
 await client.query('DELETE FROM proactive_events WHERE account_id=$1 AND character_id=$2',args);
 // Clear derived V2/V3 and persona records in child-before-parent order.
 for(const table of ['memory_thread_entries','memory_threads','memory_derivations','memory_topic_views','memory_consolidation_jobs','message_memory_refs','life_event_extraction_jobs','followup_jobs','followup_grants','action_requests','artifact_cards','persona_versions','user_preferences']){
  const exists=await client.query('SELECT to_regclass($1) AS name',['public.'+table]);if(!exists.rows[0].name)continue;
  const columns=await client.query("SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1",[table]);const names=new Set(columns.rows.map(r=>r.column_name));if(!names.has('account_id')||!names.has('character_id'))throw Error('CHARACTER_CLEANUP_SCHEMA_UNSUPPORTED:'+table);await client.query(`DELETE FROM ${table} WHERE account_id=$1 AND character_id=$2`,args);
 }
 await client.query('DELETE FROM companion_plan_steps WHERE account_id=$1 AND plan_id IN(SELECT plan_id FROM companion_plans WHERE account_id=$1 AND character_id=$2)',args);
 for(const table of ['companion_plans','life_events'])await client.query(`DELETE FROM ${table} WHERE account_id=$1 AND character_id=$2`,args);
 await client.query("UPDATE relationship_assets SET display_text='',value_json='{}'::jsonb,state='DELETED',deleted_at=now() WHERE account_id=$1 AND character_id=$2",args);
 await client.query("UPDATE memory_candidates SET display_text='',normalized_value='',state='DELETED',deleted_at=now() WHERE account_id=$1 AND character_id=$2",args);
 for(const table of ['conversation_summaries'])await client.query(`DELETE FROM ${table} WHERE account_id=$1 AND conversation_id IN(SELECT conversation_id FROM conversations WHERE account_id=$1 AND character_id=$2)`,args);
 for(const table of ['companion_activity_actions','companion_activity_messages'])await client.query(`DELETE FROM ${table} WHERE account_id=$1 AND activity_id IN(SELECT activity_id FROM companion_activities WHERE account_id=$1 AND character_id=$2)`,args);
 await client.query('DELETE FROM companion_journal_sources WHERE account_id=$1 AND entry_id IN(SELECT entry_id FROM companion_journal_entries WHERE account_id=$1 AND character_id=$2)',args);
 for(const table of ['companion_jobs','companion_journal_entries','companion_activities'])await client.query(`DELETE FROM ${table} WHERE account_id=$1 AND character_id=$2`,args);
 await client.query('DELETE FROM automatic_memory_jobs WHERE account_id=$1 AND message_id IN(SELECT m.message_id FROM messages m JOIN conversations c USING(conversation_id) WHERE c.account_id=$1 AND c.character_id=$2)',args);
 // Response caches are invalidated only if the exact character/conversation/
 // source identifiers occur as JSON scalar values, never by substring matching.
 const identifiers=new Set([char]);for(const target of store.deletionTargets.values())if(target.deletion_job_id&&target.target_type==='CHARACTER_ROW'){const job=store.deletionJobs.get(target.deletion_job_id);if(job?.character_id===char)identifiers.add(JSON.parse(target.target_ref)[1]);}
 const cached=await client.query('SELECT idempotency_key_id,response_body FROM idempotency_keys WHERE account_id=$1',[accountId]);
 const refers=v=>typeof v==='string'?identifiers.has(v):Array.isArray(v)?v.some(refers):v&&typeof v==='object'?Object.values(v).some(refers):false;
 for(const row of cached.rows)if(refers(row.response_body))await client.query("UPDATE idempotency_keys SET response_status=410,response_body='{\"error\":{\"code\":\"RESOURCE_DELETED\"}}'::jsonb WHERE account_id=$1 AND idempotency_key_id=$2",[accountId,row.idempotency_key_id]);
}
module.exports={loadCharacterDeletionScope,prepareCharacterDeletionFlush,finishCharacterDeletionFlush};
