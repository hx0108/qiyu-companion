'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const journal=require('../src/domain/interaction-journal');
const jobs=require('../src/domain/interaction-journal-jobs');
const {journalSourceResolver}=require('../src/domain/interaction-journal-sources');
function fixture(actor='USER'){
 const store={accounts:new Map([['a',{revocation_epoch:0}]]),characters:new Map([['c',{account_id:'a',status:'ACTIVE',version:1}]]),companionRooms:new Map([['r',{room_id:'r',account_id:'a',state:'ACTIVE',participant_ids:['c'],epoch:1}]]),companionRoomMessages:new Map([['m',{message_id:'m',account_id:'a',room_id:'r',domain:'ROOM_REAL',state:'COMMITTED',actor,text:'今天散步',version:1,retention_expires_at:new Date(Date.now()+60000).toISOString()}]]),companionJournalEntries:new Map(),companionJournalSources:new Map(),companionJobs:new Map()};
 const sourceResolver=journalSourceResolver(store,{accountId:'a',roomId:'r',domain:'ROOM_REAL'});
 const args={accountId:'a',roomId:'r',domain:'ROOM_REAL',sources:[{source_type:'ROOM_MESSAGE',source_id:'m',version:1}],paragraphs:[{kind:actor==='USER'?'FACT':'REFLECTION',text:'今天散步',source_keys:['ROOM_MESSAGE:m']}],sourceResolver};
 return {store,args};
}
test('room journal edits and saves only same-room committed evidence; deleted sources redact',()=>{
 const {store,args}=fixture();const entry=journal.createJournal(store,args);assert.equal(entry.character_id,null);assert.equal(entry.room_id,'r');
 const edited=journal.editJournal(store,{...args,entryId:entry.entry_id,expectedVersion:1,paragraphs:entry.paragraphs});
 assert.equal(journal.saveJournal(store,{...args,entryId:entry.entry_id,expectedVersion:2}).state,'SAVED');assert.equal(edited.version,2);
 store.companionRoomMessages.get('m').room_id='other';assert.equal(journal.readJournal(store,{...args,entryId:entry.entry_id}).paragraphs[0].text,null);
 assert.throws(()=>journal.createJournal(store,args),/JOURNAL_SOURCE_INVALID/);
});
test('character statements cannot become FACT through create or edit',()=>{
 const {store,args}=fixture('CHARACTER');const e=journal.createJournal(store,args);
 assert.throws(()=>journal.createJournal(store,{...args,paragraphs:[{...args.paragraphs[0],kind:'FACT'}]}),/JOURNAL_ROOM_FACT_UNSUPPORTED/);
 assert.throws(()=>journal.editJournal(store,{...args,entryId:e.entry_id,expectedVersion:1,paragraphs:[{...e.paragraphs[0],kind:'FACT'}]}),/JOURNAL_ROOM_FACT_UNSUPPORTED/);
 assert.equal(store.companionJournalEntries.get(e.entry_id).version,1);
});
test('room source resolver rejects unpublished expired cross-account and invalid versions',()=>{
 for(const patch of [{state:'PENDING'},{account_id:'other'},{retention_expires_at:'2000-01-01'},{version:0},{deleted_at:'now'}]){const {store,args}=fixture();Object.assign(store.companionRoomMessages.get('m'),patch);assert.equal(args.sourceResolver('ROOM_MESSAGE','m'),null);}
 const {store,args}=fixture();assert.throws(()=>journal.createJournal(store,{...args,characterId:'c'}),/JOURNAL_SCOPE_INVALID/);assert.throws(()=>journal.createJournal(store,{...args,accountId:'other'}),/RESOURCE_NOT_FOUND/);
});
test('room job snapshot blocks result after room epoch changes',()=>{
 const {store,args}=fixture();const job=jobs.enqueueJournalJob(store,args);const lease=jobs.claimJournalJob(store,{accountId:'a',jobId:job.job_id,workerId:'test'});store.companionRooms.get('r').epoch++;
 assert.throws(()=>jobs.commitJournalJob(store,{...args,jobId:job.job_id,leaseToken:lease.lease_token,epoch:lease.epoch}),/JOURNAL_CONTEXT_CHANGED/);assert.equal(store.companionJournalEntries.size,0);
});
