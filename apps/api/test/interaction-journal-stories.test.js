'use strict';
const test=require('node:test'),assert=require('node:assert/strict');const j=require('../src/domain/interaction-journal'),s=require('../src/domain/interaction-stories');
function store(){return {characters:new Map([['c',{account_id:'a',status:'ACTIVE',version:1,persona_history:[{version:1,state:'ACTIVE'}]}]]),companionJournalEntries:new Map(),companionJournalSources:new Map(),companionActivities:new Map(),companionActivityActions:new Map()};}
test('journal invalid source blocks save and redacts edited derived text',()=>{const db=store();let source={account_id:'a',character_id:'c',domain:'PRIVATE_REAL',version:1};const resolve=()=>source;const e=j.createJournal(db,{accountId:'a',characterId:'c',sources:[{source_type:'MESSAGE',source_id:'m',version:1}],paragraphs:[{kind:'FACT',text:'有依据的内容',source_keys:['MESSAGE:m']}],sourceResolver:resolve});source={...source,version:2};assert.throws(()=>j.saveJournal(db,{accountId:'a',entryId:e.entry_id,expectedVersion:1,sourceResolver:resolve}),/JOURNAL_SOURCE_INVALID/);const view=j.readJournal(db,{accountId:'a',entryId:e.entry_id,sourceResolver:resolve});assert.equal(view.state,'NEEDS_REVIEW');assert.equal(view.paragraphs[0].text,null);});
test('all three stories checkpoint, replay and cancel without ending',()=>{for(const scenarioId of Object.keys(s.SCENARIOS)){const db=store();let a=s.startStory(db,{accountId:'a',characterId:'c',scenarioId,personaVersion:1});const args={accountId:'a',activityId:a.activity_id,expectedVersion:1,actionId:'first',action:'CHOOSE',choiceId:'next'};a=s.actStory(db,args);assert.deepEqual(s.actStory(db,args),a);assert.equal(a.checkpoint_json.node,1);a=s.actStory(db,{...args,expectedVersion:2,actionId:'cancel',action:'CANCEL'});assert.equal(a.result,null);assert.equal(a.domain,'FICTION');assert.throws(()=>s.actStory(db,{...args,expectedVersion:3,actionId:'late'}),/ACTIVITY_TERMINAL/);}});

test('journal edit/save preserves paragraph identity and indexes typed sources',()=>{
 const db=store(),source={account_id:'a',character_id:'c',domain:'PRIVATE_REAL',version:1};
 const args={accountId:'a',characterId:'c',sources:[{source_type:'MESSAGE',source_id:'m',version:1}],paragraphs:[{kind:'FACT',text:'fact',source_keys:['MESSAGE:m']}],sourceResolver:()=>source};
 const entry=j.createJournal(db,args);assert.equal(db.companionJournalSources.size,1);
 const edited=j.editJournal(db,{accountId:'a',entryId:entry.entry_id,expectedVersion:1,paragraphs:[{...entry.paragraphs[0],text:'edited',kind:'USER_AUTHORED'}],sourceResolver:args.sourceResolver});
 assert.equal(edited.paragraphs[0].paragraph_id,entry.paragraphs[0].paragraph_id);
 const saved=j.saveJournal(db,{accountId:'a',entryId:entry.entry_id,expectedVersion:2,sourceResolver:args.sourceResolver});assert.equal(saved.state,'SAVED');assert.equal(saved.version,3);
 assert.throws(()=>j.readJournal(db,{accountId:'other',entryId:entry.entry_id,sourceResolver:args.sourceResolver}),/RESOURCE_NOT_FOUND/);
 for(const change of [{account_id:'other'},{character_id:'other'},{version:2},{revocation_epoch:1},{deleted_at:'now'}]){
 const view=j.readJournal(db,{accountId:'a',entryId:entry.entry_id,sourceResolver:()=>({...source,...change})});assert.equal(view.paragraphs[0].text,null);assert.equal(db.companionJournalEntries.get(entry.entry_id).version,3);
 }
 assert.throws(()=>j.createJournal(db,{...args,sources:[]}),/JOURNAL_SOURCE_REQUIRED/);
 assert.throws(()=>j.createJournal(db,{...args,paragraphs:[{kind:'FACT',text:'invented',source_keys:['MESSAGE:missing']}]}),/JOURNAL_SOURCE_REQUIRED/);
});
test('story pause checkpoint survives snapshot restore and unavailable persona rejects continuation',()=>{
 const db=store();let a=s.startStory(db,{accountId:'a',characterId:'c',scenarioId:'rain-bookstore',personaVersion:1});
 const act=(action,choiceId)=>s.actStory(db,{accountId:'a',activityId:a.activity_id,expectedVersion:a.version,actionId:String(a.version),action,choiceId});
 a=act('CHOOSE','next');a=act('PAUSE');db.companionActivities.set(a.activity_id,JSON.parse(JSON.stringify(a)));a=act('RESUME');assert.equal(a.checkpoint_json.node,1);
 db.characters.get('c').persona_history[0].state='DELETED';assert.throws(()=>act('CHOOSE','talk'),/PERSONA_VERSION_UNAVAILABLE/);
});

test('each scenario reaches two explicit endings without leaking outside FICTION',()=>{
 for(const scenarioId of Object.keys(s.SCENARIOS))for(const ending of ['farewell','continue']){
 const db=store();let a=s.startStory(db,{accountId:'a',characterId:'c',scenarioId,personaVersion:1});
 for(const choiceId of ['next','quiet','next',ending])a=s.actStory(db,{accountId:'a',activityId:a.activity_id,expectedVersion:a.version,actionId:`step-${a.version}`,action:'CHOOSE',choiceId});
 assert.equal(a.state,'COMPLETED');assert.equal(a.result.ending,ending);assert.equal(a.result.domain,'FICTION');assert.equal(db.companionActivityActions.size,4);
 }
});
