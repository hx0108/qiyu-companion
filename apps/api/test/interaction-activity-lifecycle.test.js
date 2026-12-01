'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createGame,applyGameAction}=require('../src/domain/interaction-games');
const {startStory,actStory}=require('../src/domain/interaction-stories');
const {changeCharacterState}=require('../src/domain/character-lifecycle');
function fixture(){return {characters:new Map([['c',{character_id:'c',account_id:'a',status:'ACTIVE',active_slot:1,version:1,active_persona_version:1,persona_history:[{version:1,state:'ACTIVE'}]}]]),companionActivities:new Map(),companionActivityActions:new Map()};}
for(const type of ['CHOICE','CLUES','CHAIN','STORY']) {
 test(`${type}: valid retired persona survives rename and new persona, archive permanently cancels activity`,()=>{
  const store=fixture();let a=type==='STORY'?startStory(store,{accountId:'a',characterId:'c',scenarioId:'rain-bookstore',personaVersion:1}):createGame(store,{accountId:'a',characterId:'c',contentId:{CHOICE:'choice-dev-v1',CLUES:'clues-dev-v1',CHAIN:'chain-dev-v1'}[type],lockedAnswers:[0,0,0,0,0]});
  let seq=0;const action=kind=>{const opts={accountId:'a',activityId:a.activity_id,expectedVersion:a.version,action:kind};a=type==='STORY'?actStory(store,{...opts,actionId:String(++seq)}):applyGameAction(store,{...opts,idempotencyKey:String(++seq)});};
  if(type!=='STORY')action('START');
  action('PAUSE');const c=store.characters.get('c');c.version=3;c.name='renamed';c.active_persona_version=2;c.persona_history=[{version:1,state:'RETIRED'},{version:2,state:'ACTIVE'}];
  action('RESUME');assert.equal(a.state,'ACTIVE');
  const oldVersion=a.version;changeCharacterState(store,'a','c','archive',3);assert.equal(store.companionActivities.get(a.activity_id).state,'CANCELLED');assert.equal(store.companionActivities.get(a.activity_id).version,oldVersion+1);
  changeCharacterState(store,'a','c','restore',4);a=store.companionActivities.get(a.activity_id);assert.throws(()=>action('RESUME'),/ACTIVITY_TERMINAL|ACTIVITY_NOT_ACTIVE/);assert.equal(store.companionActivities.get(a.activity_id).state,'CANCELLED');
 });
}
