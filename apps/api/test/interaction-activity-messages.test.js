'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {DevelopmentStore}=require('../src/domain/store');
const {createGame,applyGameAction}=require('../src/domain/interaction-games');
const {startStory,actStory}=require('../src/domain/interaction-stories');
const {journalSourceResolver}=require('../src/domain/interaction-journal-sources');
function fixture(){const store=new DevelopmentStore({accountIds:['a']});store.characters.set('c',{account_id:'a',status:'ACTIVE',version:1,active_persona_version:1,persona_history:[{version:1,state:'ACTIVE'}]});return store;}
test('clue messages exclude hidden answers until reveal and action replay keeps source IDs',()=>{
 const s=fixture();let a=createGame(s,{accountId:'a',characterId:'c',contentId:'clues-dev-v1'});a=applyGameAction(s,{accountId:'a',activityId:a.activity_id,expectedVersion:1,idempotencyKey:'start',action:'START'});
 assert.equal(JSON.stringify([...s.companionActivityMessages.values()]).includes('月亮'),false);
 const command={accountId:'a',activityId:a.activity_id,expectedVersion:2,idempotencyKey:'reveal',action:'REVEAL',payload:{round:0}};
 applyGameAction(s,command);const rows=[...s.companionActivityMessages.values()];assert.ok(rows.some(m=>m.text==='答案：月亮'));applyGameAction(s,command);assert.deepEqual([...s.companionActivityMessages.values()],rows);
 assert.ok(rows.every(m=>m.domain==='ACTIVITY'&&m.retention_expires_at));assert.equal(s.messages.size,0);
});
test('story only records visited narration and explicit user choice, cancellation preserves sources and deletion stays invalid',()=>{
 const s=fixture();const a=startStory(s,{accountId:'a',characterId:'c',scenarioId:'rain-bookstore',personaVersion:1});
 assert.deepEqual([...s.companionActivityMessages.values()].map(m=>m.text),['躲雨走进书店']);
 actStory(s,{accountId:'a',activityId:a.activity_id,expectedVersion:1,actionId:'choose',action:'CHOOSE',choiceId:'next'});
 const rows=[...s.companionActivityMessages.values()];assert.deepEqual(rows.map(m=>m.actor),['SYSTEM','USER','SYSTEM']);assert.ok(rows.every(m=>m.domain==='FICTION'));
 const resolve=journalSourceResolver(s,{accountId:'a',characterId:'c',domain:'FICTION'});const id=rows[0].message_id;assert.ok(resolve('ACTIVITY_MESSAGE',id));
 actStory(s,{accountId:'a',activityId:a.activity_id,expectedVersion:2,actionId:'cancel',action:'CANCEL'});assert.ok(resolve('ACTIVITY_MESSAGE',id));
 s.companionActivityMessages.get(id).state='DELETED';s.companionActivityMessages.get(id).text=null;assert.equal(resolve('ACTIVITY_MESSAGE',id),null);
 assert.equal(journalSourceResolver(s,{accountId:'a',characterId:'c',domain:'PRIVATE_REAL'})('ACTIVITY_MESSAGE',rows[1].message_id),null);
 assert.equal(s.messages.size,0);
});
test('chain output and user input retain distinct actors',()=>{
 const s=fixture();let a=createGame(s,{accountId:'a',characterId:'c',contentId:'chain-dev-v1'});
 for(const [action,payload] of [['START',{}],['USER_LINE',{round:0,text:'user'}],['CHARACTER_LINE',{round:0,text:'character'}]])a=applyGameAction(s,{accountId:'a',activityId:a.activity_id,expectedVersion:a.version,idempotencyKey:action,action,payload});
 assert.deepEqual([...s.companionActivityMessages.values()].map(m=>m.actor),['SYSTEM','USER','CHARACTER']);
});
