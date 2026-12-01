'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{Pool}=require('pg');
const {PostgresStore}=require('../src/persistence/postgres-store');
const {startStory,actStory}=require('../src/domain/interaction-stories');
const {createJournal,readJournal}=require('../src/domain/interaction-journal');
const {journalSourceResolver}=require('../src/domain/interaction-journal-sources');
const url=process.env.QIYU_ROOMS_PG_URL;
test('real PG story source persists once, supports FICTION journal, and deletion invalidates without resurrection',{skip:!url&&'dedicated local PG required'},async()=>{
 const parsed=new URL(url);assert.equal(parsed.hostname,'127.0.0.1');assert.equal(parsed.pathname,'/qiyu_activities_test_rooms');
 const pool=new Pool({connectionString:url}),store=new PostgresStore({pool}),accountId=randomUUID(),characterId=randomUUID(),other=randomUUID();
 try{
 await pool.query('INSERT INTO accounts(account_id) VALUES($1),($2)',[accountId,other]);await pool.query('INSERT INTO account_interaction_controls(account_id) VALUES($1),($2)',[accountId,other]);await pool.query("INSERT INTO required_notices(account_id,type,notice_version,displayed_at) VALUES($1,'AI_IDENTITY','test',now()),($2,'AI_IDENTITY','test',now())",[accountId,other]);
 await pool.query('INSERT INTO characters(character_id,account_id) VALUES($1,$2)',[characterId,accountId]);await pool.query("INSERT INTO persona_versions(character_id,account_id,version,persona_json) VALUES($1,$2,1,'{}'::jsonb)",[characterId,accountId]);
 const made=await store.withAccountTransaction(accountId,s=>{const a=startStory(s,{accountId,characterId,scenarioId:'rain-bookstore',personaVersion:1});return {a,message:[...s.companionActivityMessages.values()][0]};},{lockMemory:true});
 const sourceRefs=[{source_type:'ACTIVITY_MESSAGE',source_id:made.message.message_id,version:1,revocation_epoch:0}];
 await store.withAccountTransaction(accountId,s=>assert.equal(s.companionActivityMessages.size,0));
 await store.withAccountTransaction(other,s=>assert.equal(s.companionActivityMessages.size,0),{activitySourceScope:{sourceRefs}});
 const entry=await store.withAccountTransaction(accountId,s=>{
  assert.equal(s.companionActivityMessages.size,1);assert.equal(s.companionActivities.size,1);
  return createJournal(s,{accountId,characterId,domain:'FICTION',sources:sourceRefs,paragraphs:[{kind:'REFLECTION',text:'在故事里走进书店。',source_keys:[`ACTIVITY_MESSAGE:${made.message.message_id}`]}],sourceResolver:journalSourceResolver(s,{accountId,characterId,domain:'FICTION'})});
 },{lockMemory:true,activitySourceScope:{sourceRefs}});
 const command={accountId,activityId:made.a.activity_id,expectedVersion:1,actionId:'choose',action:'CHOOSE',choiceId:'next'};
 for(let i=0;i<2;i++)await store.withAccountTransaction(accountId,s=>actStory(s,command),{lockMemory:true,activityScope:{activityId:made.a.activity_id,clientActionId:'choose'}});
 assert.equal(Number((await pool.query('SELECT count(*) AS n FROM companion_activity_messages WHERE activity_id=$1',[made.a.activity_id])).rows[0].n),3);
 await store.withAccountTransaction(accountId,s=>{const a=s.companionActivities.get(made.a.activity_id);actStory(s,{accountId,activityId:a.activity_id,expectedVersion:a.version,actionId:'cancel',action:'CANCEL'});},{lockMemory:true,activityScope:{activityId:made.a.activity_id}});
 await store.withAccountTransaction(accountId,s=>{const resolve=journalSourceResolver(s,{accountId,characterId,domain:'FICTION'});assert.ok(resolve('ACTIVITY_MESSAGE',made.message.message_id));assert.equal(readJournal(s,{accountId,entryId:entry.entry_id,sourceResolver:resolve}).paragraphs[0].text,'在故事里走进书店。');},{journalScope:{entryId:entry.entry_id}});
 await store.withAccountTransaction(accountId,s=>{const m=s.companionActivityMessages.get(made.message.message_id);m.text=null;m.state='DELETED';m.deleted_at=new Date().toISOString();m.version++;},{lockMemory:true,activitySourceScope:{sourceRefs}});
 await store.withAccountTransaction(accountId,s=>{const result=readJournal(s,{accountId,entryId:entry.entry_id,sourceResolver:journalSourceResolver(s,{accountId,characterId,domain:'FICTION'})});assert.equal(result.state,'NEEDS_REVIEW');assert.equal(result.paragraphs[0].text,null);},{journalScope:{entryId:entry.entry_id}});
 await store.withAccountTransaction(accountId,s=>actStory(s,command),{lockMemory:true,activityScope:{activityId:made.a.activity_id,clientActionId:'choose'}});
 const deleted=(await pool.query('SELECT payload_json FROM companion_activity_messages WHERE message_id=$1',[made.message.message_id])).rows[0].payload_json;assert.equal(deleted.state,'DELETED');assert.equal(deleted.text,null);
 }finally{await pool.end();}
});
