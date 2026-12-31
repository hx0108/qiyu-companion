'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {DevelopmentStore}=require('../src/domain/store');const {createApp}=require('../src/app');
test('journal list requires character, paginates metadata, retains archived access and isolates ownership',async t=>{
 const store=new DevelopmentStore(),account=store.accounts.get('acct_dev_alice');account.age_status='AGE_PASS';account.required_notice.displayed_at=new Date().toISOString();
 const character='archive-character';store.characters.set(character,{character_id:character,account_id:account.account_id,status:'ARCHIVED'});
 const ids=[randomUUID(),randomUUID(),randomUUID()].sort().reverse();
 for(const id of ids)store.companionJournalEntries.set(id,{entry_id:id,account_id:account.account_id,character_id:character,domain:'PRIVATE_REAL',state:'SAVED',version:1,created_at:'2026-01-01T00:00:00Z',updated_at:'2026-01-01T00:00:00Z',paragraphs:[{text:'secret body'}],sources:[{source_id:'secret'}]});
 const server=createApp({store});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();return new Promise(r=>server.close(r));});
 const get=async(query,token='dev-alice-token')=>{const r=await fetch(`http://127.0.0.1:${server.address().port}/api/v1/journal-entries${query}`,{headers:{authorization:`Bearer ${token}`}});return {status:r.status,body:await r.json()};};
 assert.equal((await get('')).status,400);assert.equal((await get('?character_id=archive-character&limit=51')).status,400);assert.equal((await get('?character_id=archive-character&cursor=bad')).status,400);
 const first=await get('?character_id=archive-character&limit=2');assert.equal(first.status,200);assert.deepEqual(first.body.entries.map(e=>e.entry_id),ids.slice(0,2));assert.ok(first.body.next_cursor);assert.doesNotMatch(JSON.stringify(first.body),/secret|paragraphs|sources/);
 const next=await get(`?character_id=archive-character&limit=2&cursor=${first.body.next_cursor}`);assert.deepEqual(next.body.entries.map(e=>e.entry_id),ids.slice(2));assert.equal(next.body.next_cursor,null);
 assert.equal((await get('?character_id=archive-character','dev-bob-token')).status,404);
});
