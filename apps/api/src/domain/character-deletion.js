'use strict';
const {registerDeletionTargets,completeDeletionTarget,failDeletionTarget,BACKUP_RETENTION_DAYS,RECEIPT_VERSION}=require('./deletion-orchestration');
const fail=(code,status=409)=>{throw Object.assign(Error(code),{code,status});};
// PostgreSQL must explicitly attest a complete account snapshot before calling.
function completeScope(store){if(store.constructor.name!=='DevelopmentStore'&&store.characterDeletionScopeComplete!==true)fail('CHARACTER_DELETION_SCOPE_INCOMPLETE');}
const rows=(s,k)=>[...(s[k]?.entries()||[])];
function selection(store,accountId,characterId){
 const owned=x=>x.account_id===accountId,ids=k=>new Set(rows(store,k).filter(([,x])=>owned(x)&&x.character_id===characterId).map(([id])=>id));
 const conversations=ids('conversations'),assets=ids('assets'),activities=ids('companionActivities'),journals=ids('companionJournalEntries'),plans=ids('companionPlans'),calls=ids('callSessions');
 const messages=new Set(rows(store,'messages').filter(([,x])=>conversations.has(x.conversation_id)).map(([id])=>id));
 const roomMessages=new Set(rows(store,'companionRoomMessages').filter(([,x])=>owned(x)&&x.speaker_character_id===characterId).map(([id])=>id));
 const activityMessages=new Set(rows(store,'companionActivityMessages').filter(([,x])=>owned(x)&&activities.has(x.activity_id)).map(([id])=>id));
 const keys=new Set([...messages].map(id=>'MESSAGE:'+id).concat([...assets].map(id=>'RELATIONSHIP_ASSET:'+id),[...roomMessages].map(id=>'ROOM_MESSAGE:'+id),[...activityMessages].map(id=>'ACTIVITY_MESSAGE:'+id)));
 let grew=true;while(grew){grew=false;for(const [collection,type] of [['messages','MESSAGE'],['companionRoomMessages','ROOM_MESSAGE']])for(const [id,m] of rows(store,collection)){const owner=m.account_id||store.conversations.get(m.conversation_id)?.account_id;if(owner===accountId&&!keys.has(type+':'+id)&&m.shared_dependencies?.some(d=>keys.has(d.source_type+':'+d.source_id))){keys.add(type+':'+id);grew=true;}}}
 const collections=['conversations','messages','conversationSummaries','conversationSummaryJobs','conversationSummaryDeadLetters','candidates','assets','assetEmbeddings','assetEmbeddingJobs','assetEmbeddingDeadLetters','lifeEvents','lifeEventExtractionJobs','messageMemoryRefs','followupGrants','followupJobs','proactiveEvents','proactiveMessages','worldStates','worldStateEvents','ocImports','messageFeedback','companionPlans','companionPlanSteps','artifactCards','actionRequests','companionActivities','companionActivityActions','companionActivityMessages','companionJournalEntries','companionJournalSources','companionJobs','callSessions','callTurns','mediaJobs'];
 const targets=[];
 for(const collection of collections)for(const [id,x] of rows(store,collection)){
  if(x.account_id&&x.account_id!==accountId)continue;
  if(x.character_id===characterId||conversations.has(x.conversation_id)||messages.has(x.message_id)||messages.has(x.source_message_id)||assets.has(x.asset_id)||activities.has(x.activity_id)||journals.has(x.entry_id)||plans.has(x.plan_id)||calls.has(x.call_session_id))targets.push({target_type:'CHARACTER_ROW',target_ref:JSON.stringify([collection,id])});
 }
 return {targets,keys,roomMessages,messages};
}
function propagate(store,accountId,characterId,keys,now){
 for(const room of store.companionRooms?.values()||[])if(room.account_id===accountId&&room.participant_ids.includes(characterId)&&room.state==='ACTIVE'){require('./room-service').stopRoom(store,{accountId,roomId:room.room_id});room.state='CANCELLED';}
 require('./room-call').revokeCharacterRoomCalls(store,accountId,characterId);
 for(const g of store.companionShareGrants?.values()||[])if(g.account_id===accountId&&g.state==='ACTIVE'&&(g.origin_character_id===characterId||g.target_character_id===characterId||keys.has(g.source_type+':'+g.source_id)))require('./companion-share-grants').revokeShareGrant(store,{accountId,grantId:g.grant_id,expectedVersion:g.version,now});
 for(const [id,m] of rows(store,'messages'))if(store.conversations.get(m.conversation_id)?.account_id===accountId&&keys.has('MESSAGE:'+id)&&store.conversations.get(m.conversation_id)?.character_id!==characterId){m.text=null;m.deleted_at=now.toISOString();m.source_version=Number(m.source_version??m.version??1)+1;}
 for(const e of store.companionJournalEntries?.values()||[]){if(e.account_id!==accountId||e.character_id===characterId)continue;let changed=false;for(const p of e.paragraphs||[])if(p.source_keys?.some(k=>keys.has(k))){p.text=null;p.invalidated=true;changed=true;}if(changed){e.state='NEEDS_REVIEW';e.version++;e.updated_at=now.toISOString();}}
 for(const m of store.companionRoomMessages?.values()||[])if(m.account_id===accountId&&(m.speaker_character_id===characterId||m.shared_dependencies?.some(d=>keys.has(d.source_type+':'+d.source_id)))){m.text=null;m.deleted_at=now.toISOString();m.version=(m.version||1)+1;}
 for(const turn of store.companionRoomTurns?.values()||[])if(turn.account_id===accountId)for(const commit of Object.values(turn.commits||{}))if(commit.speaker_character_id===characterId||keys.has('ROOM_MESSAGE:'+commit.message?.message_id)){commit.text=null;if(commit.message)commit.message.text=null;}
 for(const action of store.companionRoomActions?.values()||[])if(action.account_id===accountId&&keys.has('ROOM_MESSAGE:'+action.result?.message?.message_id)){action.result=null;delete action.fingerprint;action.retention_redacted_at=now.toISOString();}
 for(const x of store.companionRoomSummaries?.values()||[])if(x.account_id===accountId&&(store.companionRooms.get(x.room_id)?.participant_ids.includes(characterId)||x.shared_dependencies?.some(d=>keys.has(d.source_type+':'+d.source_id))||x.source_ids?.some(id=>keys.has('ROOM_MESSAGE:'+id)))){x.state='INVALIDATED';x.text=null;x.version++;}
}
function requestCharacterDeletion(store,{accountId,characterId,expectedVersion,now=new Date()}){
 completeScope(store);const c=store.characters.get(characterId);if(!c||c.account_id!==accountId)fail('RESOURCE_NOT_FOUND',404);
 const previous=[...store.deletionJobs.values()].find(j=>j.account_id===accountId&&j.scope==='CHARACTER'&&j.character_id===characterId&&j.state!=='CANCELLED');if(previous)return previous;
 if(!Number.isSafeInteger(expectedVersion)||expectedVersion<1)fail('VALIDATION_ERROR',400);if(c.version!==expectedVersion)fail('VERSION_CONFLICT');if(c.status==='DELETED')fail('RESOURCE_NOT_FOUND',404);
 const scope=selection(store,accountId,characterId),job={deletion_job_id:store.next('del'),account_id:accountId,character_id:characterId,scope:'CHARACTER',state:'ONLINE_DISABLED',revocation_epoch:store.accounts.get(accountId).revocation_epoch,physical_cleanup_state:'PENDING_CLEANUP_WORKER',created_at:now.toISOString(),note:'角色已停用，永久清理待执行。'};
 const targets=[...scope.targets,{target_type:'CHARACTER_PROFILE',target_ref:characterId}];for(const [id,a] of rows(store,'mediaAssets'))if(a.account_id===accountId&&a.character_id===characterId)targets.push({target_type:'MEDIA_OBJECT',target_ref:id});
 registerDeletionTargets(store,job,targets,now.toISOString());store.deletionJobs.set(job.deletion_job_id,job);propagate(store,accountId,characterId,scope.keys,now);c.status='DELETED';c.deleted_at=now.toISOString();c.active_slot=null;c.version++;
 for(const call of store.callSessions?.values()||[])if(call.account_id===accountId&&call.character_id===characterId&&call.state==='ACTIVE'){require('./call-session').endCall(store,call,{reason:'ERROR',now});call.epoch=(call.epoch||0)+1;}
 for(const job of store.companionJobs?.values()||[])if(job.account_id===accountId&&job.character_id===characterId&&['PENDING','RUNNING','LEASED'].includes(job.state)){job.state='CANCELLED';job.epoch=(job.epoch||0)+1;job.version=(job.version||0)+1;job.lease_token=null;job.lease_owner=null;job.lease_until=null;}
 for(const a of store.companionActivities?.values()||[])if(a.account_id===accountId&&a.character_id===characterId)require('./interaction-retention').expireActivity(a,now);
 for(const c of store.conversations.values())if(c.account_id===accountId&&c.character_id===characterId){c.status='DELETED';c.deleted_at=now.toISOString();}
 return job;
}
async function runCharacterDeletionCleanup(store,account,job,{mediaStore=null,imageStore=null,purgeCosMedia=null,now=new Date()}={}){
 completeScope(store);if(job.scope!=='CHARACTER'||job.account_id!==account.account_id)fail('INVALID_CHARACTER_DELETION');if(job.state==='COMPLETED')return job;
 if(store.client){const table=await store.client.query("SELECT to_regclass('public.companion_room_input_moderation') AS name");if(table.rows[0]?.name){const rows=await store.client.query('SELECT count(*)::int n FROM companion_room_input_moderation m JOIN companion_room_members r ON r.account_id=m.account_id AND r.room_id=m.room_id WHERE m.account_id=$1 AND r.character_id=$2',[account.account_id,job.character_id]);if(rows.rows[0].n)fail('CHARACTER_CLEANUP_ROOM_MODERATION_REQUIRED');}}
 if(store.client){const table=await store.client.query("SELECT to_regclass('public.character_voice_bindings') AS name");if(table.rows[0]?.name){const bindings=await store.client.query('SELECT count(*)::int n FROM character_voice_bindings WHERE account_id=$1 AND character_id=$2',[account.account_id,job.character_id]);if(bindings.rows[0].n)fail('CHARACTER_CLEANUP_VOICE_BINDING_REQUIRED');}}
 const selected=selection(store,account.account_id,job.character_id);propagate(store,account.account_id,job.character_id,selected.keys,now);
 const targets=[...store.deletionTargets.values()].filter(t=>t.deletion_job_id===job.deletion_job_id);if(!targets.length)fail('CHARACTER_DELETION_TARGETS_MISSING');
 for(const t of targets){if(t.state==='COMPLETED')continue;try{
  if(t.target_type==='CHARACTER_ROW'){const [collection,id]=JSON.parse(t.target_ref),item=store[collection]?.get(id);if(item?.account_id&&item.account_id!==account.account_id)fail('DELETION_SCOPE_MISMATCH');store[collection]?.delete(id);store.pendingHardDeletes??={};(store.pendingHardDeletes[collection]??=new Set()).add(id);}
  else if(t.target_type==='MEDIA_OBJECT'){
   const asset=store.mediaAssets.get(t.target_ref);
   if(!asset&&!job.__replay_only)fail('CHARACTER_MEDIA_TARGET_UNRESOLVED');
   if(asset){
    if(asset.account_id!==account.account_id||asset.character_id!==job.character_id)fail('DELETION_SCOPE_MISMATCH');
    asset.state='DELETED';
    asset.deleted_at=now.toISOString();
    if(asset.object_key&&!job.__replay_only){
     const provider=asset.media_type==='IMAGE'?imageStore:mediaStore;
     if(provider?.storageKind==='COS_PRIVATE'){
      if(!purgeCosMedia)fail('CHARACTER_MEDIA_VERSION_RECONCILIATION_REQUIRED');
      await purgeCosMedia(provider,asset.object_key);
     }else{
      if(!provider?.deleteAsset)fail('PRIVATE_STORE_UNAVAILABLE');
      await provider.deleteAsset(asset.object_key);
     }
    }
   }
  }
  else if(t.target_type==='CHARACTER_PROFILE'){const c=store.characters.get(job.character_id);if(c){for(const key of Object.keys(c))if(!['character_id','account_id','character_kind','status','version','created_at','updated_at','deleted_at','active_slot','active_persona_version','name'].includes(key))delete c[key];c.name='已删除角色';c.persona={};c.persona_history=[];c.deleted_at??=now.toISOString();c.status='DELETED';c.active_slot=null;}}
  else fail('UNKNOWN_CHARACTER_DELETION_TARGET');
  completeDeletionTarget(store,job,t.target_type,t.target_ref,{row_cleanup:true,replay:job.__replay_only===true},now.toISOString());
 }catch(e){failDeletionTarget(store,job,t.target_type,t.target_ref,e.code||e.message,now.toISOString());}}
 const pending=targets.some(t=>t.state!=='COMPLETED');job.state=pending?'FAILED':'COMPLETED';job.physical_cleanup_state=pending?'PARTIAL_CLEANUP_PENDING_RETRY':'PRODUCTION_CLEANUP_COMPLETED';job.receipt_version=RECEIPT_VERSION;job.backup_deadline??=new Date(now.getTime()+BACKUP_RETENTION_DAYS*86400000).toISOString();job.note=pending?'部分目标尚未清理，等待重试。':'指定角色数据已清理；其他角色数据保留，受影响引用已失效。';return job;
}
module.exports={requestCharacterDeletion,runCharacterDeletionCleanup};
