const test=require('node:test'),assert=require('node:assert/strict');const {createGame,applyGameAction}=require('../src/domain/interaction-games');
test('locked choices, idempotency and cancelled late action',()=>{const store={characters:new Map([['c',{account_id:'a',status:'ACTIVE',version:1}]]),companionActivities:new Map(),companionActivityActions:new Map()};let a=createGame(store,{accountId:'a',characterId:'c',type:'CHOICE',content:Array(5).fill({text:'choice',options:['a','b']}),contentVersion:'test',lockedAnswers:[0,1,0,1,0]});assert.equal(JSON.stringify(a).includes('locked_answers'),false);const run=(action,payload={})=>applyGameAction(store,{accountId:'a',activityId:a.activity_id,expectedVersion:a.version,idempotencyKey:action,action,payload});a=run('START');const args={accountId:'a',activityId:a.activity_id,expectedVersion:a.version,idempotencyKey:'one',action:'ANSWER',payload:{round:0,answer:0}};a=applyGameAction(store,args);assert.deepEqual(applyGameAction(store,args),a);assert.equal(a.matches,1);a=run('CANCEL');assert.throws(()=>run('ANSWER',{round:1,answer:0}),/ACTIVITY_NOT_ACTIVE/);});

test('clues uses exact aliases and three attempts; chain requires alternating speakers',()=>{for(const type of ['CLUES','CHAIN']){const store={characters:new Map([['c',{account_id:'a',status:'ACTIVE',version:1}]]),companionActivities:new Map(),companionActivityActions:new Map()};let a=createGame(store,{accountId:'a',characterId:'c',type,content:type==='CLUES'?[{aliases:['Moon'],clues:['1','2','3']}]:['opening'],contentVersion:'test'});let n=0;const act=(action,payload={})=>{a=applyGameAction(store,{accountId:'a',activityId:a.activity_id,expectedVersion:a.version,idempotencyKey:String(++n),action,payload});};act('START');if(type==='CLUES'){act('GUESS',{round:0,answer:'wrong'});act('GUESS',{round:0,answer:'wrong'});act('GUESS',{round:0,answer:'wrong'});assert.equal(a.state,'COMPLETED');}else{assert.throws(()=>act('CHARACTER_LINE',{round:0,text:'late'}),/TURN_CONFLICT/);for(let r=0;r<5;r++){act('USER_LINE',{round:r,text:'user'});act('CHARACTER_LINE',{round:r,text:'character'});}assert.equal(a.state,'COMPLETED');assert.equal(a.turns.length,10);assert.equal(a.matches,undefined);}}});

function fixture(type) {
 const store={characters:new Map([['c',{account_id:'a',status:'ACTIVE',version:1,active_persona_version:7}],['other',{account_id:'b',status:'ACTIVE',version:1}]]),companionActivities:new Map(),companionActivityActions:new Map()};
 let activity=createGame(store,{accountId:'a',characterId:'c',contentId:{CHOICE:'choice-dev-v1',CLUES:'clues-dev-v1',CHAIN:'chain-dev-v1'}[type],lockedAnswers:[0,1,0,1,0]});
 let sequence=0;
 const act=(action,payload={})=>activity=applyGameAction(store,{accountId:'a',activityId:activity.activity_id,expectedVersion:activity.version,idempotencyKey:String(++sequence),action,payload});
 return {store,act,get activity(){return activity;}};
}
for(const type of ['CHOICE','CLUES','CHAIN']) {
 test(`${type}: pause rejects turns, resume preserves checkpoint, cancellation rejects late writes`,()=>{
  const f=fixture(type);f.act('START');f.act('PAUSE');assert.equal(f.activity.round,0);
  assert.throws(()=>f.act('ANSWER',{round:0,answer:0}),/ACTIVITY_NOT_ACTIVE/);
  f.act('RESUME');assert.equal(f.activity.state,'ACTIVE');f.act('CANCEL');assert.throws(()=>f.act('RESUME'),/ACTIVITY_NOT_ACTIVE/);
 });
 test(`${type}: foreign account, character revision and idempotency conflicts reject`,()=>{
  const f=fixture(type),id=f.activity.activity_id;
  assert.equal(f.store.companionActivities.get(id).persona_version,7);
  assert.throws(()=>applyGameAction(f.store,{accountId:'b',activityId:id}),/RESOURCE_NOT_FOUND/);
  f.act('START');
  assert.throws(()=>applyGameAction(f.store,{accountId:'a',activityId:id,idempotencyKey:'1',action:'CANCEL'}),/IDEMPOTENCY_CONFLICT/);
  assert.match([...f.store.companionActivityActions.values()][0].action_id,/^[0-9a-f-]{36}$/);
  f.store.characters.get('c').persona_history=[{version:7,state:'DELETED'}];
  assert.throws(()=>f.act('PAUSE'),/PERSONA_VERSION_UNAVAILABLE/);
 });
}
test('choice completes exactly five committed rounds without leaking future answers',()=>{
 const f=fixture('CHOICE');f.act('START');for(let round=0;round<5;round++)f.act('ANSWER',{round,answer:0});assert.equal(f.activity.state,'COMPLETED');assert.equal(f.activity.matches,3);assert.equal(f.activity.turns.length,5);
});
test('clues accepts normalized exact aliases and explicit reveal does not score as correct',()=>{
 const f=fixture('CLUES');f.act('START');f.act('GUESS',{round:0,answer:' 月球 '});assert.equal(f.activity.turns[0].correct,true);assert.equal(f.activity.turns[0].answer,'月亮');f.act('REVEAL',{round:1});assert.equal(f.activity.state,'COMPLETED');assert.equal(f.activity.turns[1].correct,false);assert.equal(f.activity.turns[1].answer,'雨伞');
});
test('three incorrect guesses reveal answer and forbid a fourth round-zero attempt',()=>{
 const f=fixture('CLUES');f.act('START');for(let i=0;i<3;i++)f.act('GUESS',{round:0,answer:'错'});assert.equal(f.activity.turns[2].answer,'月亮');assert.throws(()=>f.act('GUESS',{round:0,answer:'月亮'}),/ROUND_CONFLICT/);
});
