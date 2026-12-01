'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {Pool}=require('pg');const fs=require('node:fs/promises'),path=require('node:path');
const {persistJournal,loadJournalState,listJournalEntries}=require('../src/persistence/postgres-journal');
const url=process.env.QIYU_JOURNAL_PG_URL;
test('085 real PG: RLS, source rollback, CAS and scoped store integration', {skip:!url&&'dedicated PG URL absent'},async()=>{
 const parsed=new URL(url);assert.equal(parsed.hostname,'127.0.0.1');assert.match(parsed.pathname,/^\/qiyu_activities_test_journal/);
 const pool=new Pool({connectionString:url});const client=await pool.connect();
 try{
 if(!(await client.query("SELECT to_regclass('public.companion_journal_entries') AS t")).rows[0].t){
 assert.equal((await client.query("SELECT to_regclass('public.accounts') AS t")).rows[0].t,null,'bootstrap only empty dedicated database');
 const root=path.resolve(__dirname,'../../../infra/postgres');await client.query(await fs.readFile(path.join(root,'init/00-extensions-and-roles.sql'),'utf8'));
 for(const name of (await fs.readdir(path.join(root,'migrations'))).filter(n=>/^\d{3}.*\.sql$/.test(n)&&Number(n.slice(0,3))<=85).sort())await client.query(await fs.readFile(path.join(root,'migrations',name),'utf8'));
 }
 const account=randomUUID(),other=randomUUID(),character=randomUUID(),id=randomUUID(),source=randomUUID(),paragraph=randomUUID();
 await client.query('INSERT INTO accounts(account_id) VALUES($1),($2)',[account,other]);await client.query('INSERT INTO account_interaction_controls(account_id) VALUES($1),($2)',[account,other]);await client.query('INSERT INTO characters(character_id,account_id) VALUES($1,$2)',[character,account]);
 await client.query("INSERT INTO required_notices(account_id,type,notice_version,displayed_at) VALUES($1,'AI_IDENTITY','test',now()),($2,'AI_IDENTITY','test',now())",[account,other]);
 const entry={entry_id:id,account_id:account,character_id:character,domain:'PRIVATE_REAL',state:'DRAFT',version:1,created_at:new Date().toISOString(),sources:[{source_type:'MESSAGE',source_id:source,version:1,revocation_epoch:0}],paragraphs:[{paragraph_id:paragraph,text:'synthetic',source_keys:[`MESSAGE:${source}`]}]};
 const begin=async owner=>{await client.query('BEGIN');await client.query('SET LOCAL ROLE qiyu_app');await client.query("SELECT set_config('app.account_id',$1,true)",[owner]);};
 await begin(account);await persistJournal(client,entry);await client.query('COMMIT');
 await begin(other);assert.equal((await listJournalEntries(client,other,{characterId:character})).length,0);assert.equal((await client.query('SELECT * FROM companion_journal_sources WHERE entry_id=$1',[id])).rows.length,0);await client.query('ROLLBACK');
 await begin(account);await assert.rejects(persistJournal(client,{...entry,version:3},{...entry,version:2}),{code:'VERSION_CONFLICT'});await client.query('ROLLBACK');
 await begin(account);await assert.rejects(persistJournal(client,{...entry,version:2,paragraphs:[{paragraph_id:paragraph,text:'bad',source_keys:['MESSAGE:missing']}]},entry),{code:'JOURNAL_SOURCE_INVALID'});await client.query('ROLLBACK');
 const stored=(await client.query('SELECT version FROM companion_journal_entries WHERE entry_id=$1',[id])).rows[0];assert.equal(Number(stored.version),1);assert.equal((await client.query('SELECT * FROM companion_journal_sources WHERE entry_id=$1',[id])).rows.length,1);
 const {PostgresStore}=require('../src/persistence/postgres-store');const store=new PostgresStore({pool});
 await store.withAccountTransaction(account,async scoped=>{assert.equal(scoped.companionJournalEntries.size,0);});
 await store.withAccountTransaction(account,async scoped=>{assert.equal(scoped.companionJournalEntries.size,0);assert.equal(scoped.companionJournalSources.size,0);assert.equal(scoped.journalListRows.length,1);assert.equal(scoped.journalListRows[0].entry_id,id);assert.equal(scoped.journalListRows[0].paragraphs,undefined);},{journalListScope:{characterId:character,limit:1}});
 await store.withAccountTransaction(account,async scoped=>{const loaded=scoped.companionJournalEntries.get(id);assert.equal(loaded.version,1);assert.equal(scoped.companionJournalSources.size,1);scoped.companionJournalEntries.set(id,{...loaded,state:'SAVED',version:2});},{journalScope:{entryId:id}});
 assert.equal(Number((await client.query('SELECT version FROM companion_journal_entries WHERE entry_id=$1',[id])).rows[0].version),2);
 await begin(account);await persistJournal(client,{...entry,state:'DELETED',version:3},{...entry,state:'SAVED',version:2});await client.query('COMMIT');assert.equal((await client.query('SELECT * FROM companion_journal_sources WHERE entry_id=$1',[id])).rows.length,0);
 }finally{await client.query('ROLLBACK');client.release();await pool.end();}
});
