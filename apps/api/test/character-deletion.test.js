'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {DevelopmentStore}=require('../src/domain/store'),{requestCharacterDeletion,runCharacterDeletionCleanup}=require('../src/domain/character-deletion'),{replayDeletionLedger}=require('../src/domain/deletion-ledger-replay');
function fixture(){const s=new DevelopmentStore(),accountId='acct_dev_alice';for(const id of ['a','b']){s.characters.set(id,{character_id:id,account_id:accountId,status:'ACTIVE',version:1,name:id,persona_history:[]});s.conversations.set('c'+id,{conversation_id:'c'+id,account_id:accountId,character_id:id,status:'ACTIVE'});s.messages.set('m'+id,{message_id:'m'+id,conversation_id:'c'+id,actor:'USER',text:'secret'+id});s.assets.set('x'+id,{asset_id:'x'+id,account_id:accountId,character_id:id,state:'ACTIVE',display_text:'memory'+id});}return {s,accountId};}
test('character deletion retains account-level OC imports and rights appeals without a character link',async()=>{
 const {s,accountId}=fixture();
 const oc={import_id:'oc',account_id:accountId,source_bytes:'original',proposed_persona:{name:'example'}};
 const appeal={appeal_id:'appeal',account_id:accountId,review_id:'review',statement:'statement',state:'SUBMITTED'};
 s.ocImports.set('oc',structuredClone(oc));s.contentRightsAppeals.set('appeal',structuredClone(appeal));
 const job=requestCharacterDeletion(s,{accountId,characterId:'a',expectedVersion:1});
 await runCharacterDeletionCleanup(s,s.accounts.get(accountId),job);
 assert.equal(job.state,'COMPLETED');assert.deepEqual(s.ocImports.get('oc'),oc);assert.deepEqual(s.contentRightsAppeals.get('appeal'),appeal);
});
test('deleting a character closes its private call with the required persisted terminal fields',()=>{
 const {s,accountId}=fixture();
 s.callSessions.set('call',{call_id:'call',account_id:accountId,character_id:'a',state:'ACTIVE',end_reason:null,ended_at:null});
 requestCharacterDeletion(s,{accountId,characterId:'a',expectedVersion:1});
 const call=s.callSessions.get('call');assert.equal(call.state,'ENDED');assert.equal(call.end_reason,'ERROR');assert.ok(call.ended_at);assert.equal(call.last_activity_at,call.ended_at);
});
test('character cleanup is bounded, receipts pending until object deletion succeeds and retries',async()=>{const {s,accountId}=fixture();s.mediaAssets.set('photo',{asset_id:'photo',account_id:accountId,character_id:'a',object_key:'private-photo',media_type:'IMAGE'});const before=structuredClone(s.messages.get('mb'));const job=requestCharacterDeletion(s,{accountId,characterId:'a',expectedVersion:1});assert.equal(job.state,'ONLINE_DISABLED');assert.equal(s.accounts.get(accountId).account_status,'OPEN');await runCharacterDeletionCleanup(s,s.accounts.get(accountId),job);assert.equal(job.state,'FAILED');assert.equal(s.messages.has('ma'),false);assert.deepEqual(s.messages.get('mb'),before);assert.equal(s.assets.has('xb'),true);let deleted=0;await runCharacterDeletionCleanup(s,s.accounts.get(accountId),job,{imageStore:{deleteAsset:async key=>{assert.equal(key,'private-photo');deleted++;}}});assert.equal(job.state,'COMPLETED');assert.equal(deleted,1);await runCharacterDeletionCleanup(s,s.accounts.get(accountId),job);assert.equal(deleted,1);assert.ok([...s.deletionTargets.values()].every(t=>t.state==='COMPLETED'));});
test('foreign account and stale version reject; cross-role journal source is redacted not removed',()=>{const {s,accountId}=fixture();assert.throws(()=>requestCharacterDeletion(s,{accountId:'acct_dev_bob',characterId:'a',expectedVersion:1}),/RESOURCE_NOT_FOUND/);assert.throws(()=>requestCharacterDeletion(s,{accountId,characterId:'a',expectedVersion:2}),/VERSION_CONFLICT/);s.companionJournalEntries.set('j',{account_id:accountId,character_id:'b',version:1,state:'DRAFT',paragraphs:[{source_keys:['MESSAGE:ma'],text:'derived'},{source_keys:['MESSAGE:mb'],text:'keep'}]});requestCharacterDeletion(s,{accountId,characterId:'a',expectedVersion:1});assert.equal(s.companionJournalEntries.get('j').paragraphs[0].text,null);assert.equal(s.companionJournalEntries.get('j').paragraphs[1].text,'keep');});
test('completed character ledger replay rebuilds scoped cleanup without closing other character account',async()=>{const {s,accountId}=fixture();const results=await replayDeletionLedger({ledgerJobs:[{deletion_job_id:'ledger',account_id:accountId,character_id:'a',scope:'CHARACTER',state:'COMPLETED'}],apply:true,openAccount:async(id,fn)=>fn(s,s.accounts.get(id))});assert.equal(results.results[0].final_state,'COMPLETED');assert.equal(s.messages.has('ma'),false);assert.equal(s.messages.has('mb'),true);assert.equal(s.accounts.get(accountId).account_status,'OPEN');});
test('room members stop, own speaker text and transitive derived references disappear while unrelated text survives',async()=>{const {s,accountId}=fixture();const {createRoom}=require('../src/domain/room-service');const room=createRoom(s,{accountId,characterIds:['a','b']});s.companionRoomMessages.set('ra',{message_id:'ra',account_id:accountId,room_id:room.room_id,speaker_character_id:'a',actor:'CHARACTER',text:'own',version:1});s.companionRoomMessages.set('rb',{message_id:'rb',account_id:accountId,room_id:room.room_id,speaker_character_id:'b',actor:'CHARACTER',text:'keep',version:1});s.messages.set('derived',{message_id:'derived',conversation_id:'cb',actor:'ASSISTANT',text:'copied',shared_dependencies:[{source_type:'MESSAGE',source_id:'ma'}]});s.companionJournalEntries.set('j',{account_id:accountId,character_id:'b',version:1,state:'DRAFT',paragraphs:[{source_keys:['MESSAGE:derived'],text:'copy'}]});const job=requestCharacterDeletion(s,{accountId,characterId:'a',expectedVersion:1});await runCharacterDeletionCleanup(s,s.accounts.get(accountId),job);assert.equal(s.companionRooms.get(room.room_id).state,'CANCELLED');assert.equal(s.companionRoomMessages.get('ra').text,null);assert.equal(s.companionRoomMessages.get('rb').text,'keep');assert.equal(s.messages.get('derived').text,null);assert.equal(s.companionJournalEntries.get('j').paragraphs[0].text,null);});

test('COS character media stays pending instead of claiming permanent deletion', async()=>{
 const {s,accountId}=fixture(); let calls=0;
 s.mediaAssets.set('media',{asset_id:'media',account_id:accountId,character_id:'a',media_type:'IMAGE',object_key:'qiyu/images/media.png'});
 const job=requestCharacterDeletion(s,{accountId,characterId:'a',expectedVersion:1});
 await runCharacterDeletionCleanup(s,s.accounts.get(accountId),job,{imageStore:{storageKind:'COS_PRIVATE',deleteAsset:async()=>{calls++;}}});
 assert.equal(calls,0);assert.equal(job.state,'FAILED');assert.equal(job.physical_cleanup_state,'PARTIAL_CLEANUP_PENDING_RETRY');
});

test('missing media metadata cannot complete a live character deletion', async () => {
 const {s,accountId}=fixture();
 s.mediaAssets.set('lost',{asset_id:'lost',account_id:accountId,character_id:'a',media_type:'IMAGE',object_key:'image-a'});
 const job=requestCharacterDeletion(s,{accountId,characterId:'a',expectedVersion:1});
 s.mediaAssets.delete('lost');
 await runCharacterDeletionCleanup(s,s.accounts.get(accountId),job);
 assert.equal(job.state,'FAILED');
 const target=[...s.deletionTargets.values()].find(item=>item.target_ref==='lost');
 assert.ok(target);
 assert.notEqual(target.state,'COMPLETED');
});

test('character cleanup sends only the deleted role’s object to COS reconciliation', async () => {
 const {s,accountId}=fixture();
 const {runCharacterCleanup}=require('../src/domain/character-cleanup-coordinator');
 for (const id of ['a','b']) {
  s.mediaAssets.set(id,{asset_id:id,account_id:accountId,character_id:id,media_type:'IMAGE',object_key:'image-'+id});
 }
 const job=requestCharacterDeletion(s,{accountId,characterId:'a',expectedVersion:1});
 const listed=[];
 await runCharacterCleanup({
  store:{withAccountTransaction:(_account, operation)=>operation(s)},
  accountId,
  characterId:'a',
  deletionJobId:job.deletion_job_id,
  restricted:async()=>({stage:'RESTRICTED_ROWS_REMOVED',deletion_job_id:job.deletion_job_id}),
  mediaAttemptPool:{query:async()=>{throw Error('No attempt expected for an absent object');}},
  imageStore:{storageKind:'COS_PRIVATE',async listObjectVersions(key){listed.push(key);return [];}}
 });
 assert.deepEqual(listed,['image-a','image-a']);
 assert.equal(job.state,'COMPLETED');
 assert.equal(s.mediaAssets.get('b').object_key,'image-b');
});
