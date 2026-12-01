'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {changedJournalSources,invalidateJournalSources}=require('../src/persistence/postgres-journal-invalidation');
test('source changes include derived life-event references without scanning unrelated sources',()=>{
 const previous={assets:new Map([['a',{version:1}]]),messages:new Map([['m',{text:'old'}]]),lifeEvents:new Map([['l',{current_asset_id:'a'}]])};
 const current={assets:new Map([['a',{version:2}]]),messages:new Map(),lifeEvents:previous.lifeEvents};
 assert.deepEqual(changedJournalSources(previous,current),[{source_type:'MESSAGE',source_id:'m'},{source_type:'RELATIONSHIP_ASSET',source_id:'a'},{source_type:'LIFE_EVENT',source_id:'l'}]);
});
test('reverse source index redacts only affected paragraphs and increments persisted version',async()=>{
 const entry={state:'SAVED',version:2,paragraphs:[{text:'secret',source_keys:['MESSAGE:m']},{text:'kept',source_keys:['MESSAGE:n']}]};let update;
 const client={query:async(sql,params)=>{if(sql.includes('to_regclass'))return {rows:[{table_name:'exists'}]};if(sql.includes('SELECT DISTINCT'))return {rows:[{entry_id:'e'}]};if(sql.includes('FOR UPDATE'))return {rows:[{payload_json:entry,version:2}]};update=params;return {rows:[]};}};
 await invalidateJournalSources(client,'account',[{source_type:'MESSAGE',source_id:'m'}]);const body=JSON.parse(update[4]);assert.equal(body.paragraphs[0].text,null);assert.equal(body.paragraphs[1].text,'kept');assert.equal(body.state,'NEEDS_REVIEW');assert.equal(body.version,3);
});
