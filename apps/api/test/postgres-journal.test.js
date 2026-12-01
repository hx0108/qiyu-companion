'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadJournalState, listJournalEntries, persistJournal } = require('../src/persistence/postgres-journal');
const entry = () => ({ entry_id:'e',account_id:'a',character_id:'c',domain:'PRIVATE_REAL',state:'DRAFT',version:1,created_at:'2026-01-01T00:00:00Z',
 sources:[{source_type:'MESSAGE',source_id:'m',version:1,revocation_epoch:0}],paragraphs:[{paragraph_id:'p',source_keys:['MESSAGE:m'],text:'source based'}] });
test('load requires exact entry and loads independently indexed sources',async()=>{
 const calls=[];const store={companionJournalEntries:new Map(),companionJournalSources:new Map()};
 const client={query:async(sql,args)=>{calls.push({sql,args});return {rows:calls.length===1?[{payload_json:entry(),version:'2'}]:[{journal_source_id:'r',entry_id:'e',paragraph_id:'p',account_id:'a',character_id:'c',source_type:'MESSAGE',source_id:'m',source_version:'1',revocation_epoch:'0'}]};}};
 await assert.rejects(loadJournalState(client,store,'a',{}),/entryId required/);await loadJournalState(client,store,'a',{entryId:'e'});
 assert.equal(store.companionJournalEntries.get('e').version,2);assert.equal(store.companionJournalSources.get('r').version,1);assert.deepEqual(calls[0].args,['a','e']);
});
test('optimistic conflict prevents source index deletion; successful delete clears index',async()=>{
 const calls=[];const client={query:async(sql,args)=>{calls.push(sql);return {rowCount:0};}};
 await assert.rejects(persistJournal(client,{...entry(),version:2},entry()),{code:'VERSION_CONFLICT'});assert.equal(calls.length,1);
 calls.length=0;client.query=async sql=>{calls.push(sql);return {rowCount:1};};await persistJournal(client,{...entry(),state:'DELETED',version:2},entry());
 assert.equal(calls.length,2);assert.match(calls[1],/DELETE FROM companion_journal_sources/);
});
test('insert atomically replaces source index and list excludes derived body',async()=>{
 const calls=[];const client={query:async(sql,args)=>{calls.push({sql,args});return {rows:[],rowCount:1};}};
 await persistJournal(client,entry());assert.equal(calls.length,3);assert.match(calls[2].sql,/INSERT INTO companion_journal_sources/);
 await listJournalEntries(client,'a',{characterId:'c',limit:10,before:{created_at:'2026-01-01',entry_id:'e'}});const last=calls.at(-1);assert.doesNotMatch(last.sql,/payload_json/);assert.deepEqual(last.args,['a','2026-01-01','e',11,'c']);
 await assert.rejects(listJournalEntries(client,'a',{characterId:'c',limit:51}),/limit/);
});
