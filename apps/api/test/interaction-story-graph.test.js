'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {getCandidate}=require('../src/content/interaction-candidate-v1');
const {compileStoryGraph,createStoryRegistry,storyContentHash}=require('../src/domain/interaction-story-graph');
const {startStory,actStory}=require('../src/domain/interaction-stories');
const {publicActivity,activityCatalog,createActivity}=require('../src/domain/interaction-activity-api');
function fixture(){return {characters:new Map([['c',{character_id:'c',account_id:'a',name:'character',status:'ACTIVE',version:1,active_persona_version:1,persona_history:[{version:1,state:'STABLE',persona:{personality:'calm'}}]}]]),companionActivities:new Map(),companionActivityActions:new Map(),companionActivityMessages:new Map()};}
function registry(pack){const approved={...structuredClone(pack),review_status:'APPROVED',exposure:'ENABLED'};return createStoryRegistry({packs:[approved],reviewReceipts:[{content_id:approved.id,version:approved.version,content_hash:storyContentHash(approved),status:'APPROVED',reviewer_id:'synthetic-test-reviewer',reviewed_at:'2026-11-13T00:00:00Z'}]});}
test('candidate packs compile internally but cannot enter the live catalog without exact approved receipt',()=>{
 for(const pack of getCandidate().stories){assert.equal(compileStoryGraph(pack,{allowUnreviewedDevelopment:true}).development_only,true);assert.throws(()=>createStoryRegistry({packs:[pack]}),/STORY_REVIEW_REQUIRED/);assert.equal(activityCatalog().some(x=>x.content_id===pack.id),false);const r=registry(pack);assert.equal(activityCatalog({storyRegistry:r}).find(x=>x.content_id===pack.id).title,pack.title);}
 const p=getCandidate().stories[0];assert.throws(()=>createStoryRegistry({packs:[{...p,review_status:'APPROVED',exposure:'ENABLED'}],reviewReceipts:[{content_id:p.id,version:p.version,status:'APPROVED',content_hash:'wrong',reviewer_id:'synthetic',reviewed_at:new Date().toISOString()}]}),/STORY_REVIEW_REQUIRED/);
});
test('graph rejects duplicate nodes/choices, invalid edges, unreachable endings, cycles and implicit mementos',()=>{
 for(const change of [p=>p.nodes.push(p.nodes[0]),p=>p.nodes[0].choices.push(p.nodes[0].choices[0]),p=>p.nodes[0].choices[0].next='missing',p=>p.nodes[0].choices[0].next=p.start,p=>p.nodes[0].choices=[],p=>p.endings.push({id:'orphan',text:'unused'}),p=>p.endings[0].memento.save='AUTO']){const p=getCandidate().stories[0];change(p);assert.throws(()=>compileStoryGraph(p,{allowUnreviewedDevelopment:true}),/STORY_GRAPH_INVALID/);}
});
test('each graph ending is reachable through real choices, no future reveal or automatic memory, memento requires opt-in',()=>{
 for(const pack of getCandidate().stories)for(const ending of pack.endings){const store=fixture();let a=startStory(store,{accountId:'a',characterId:'c',scenarioId:pack.id,personaVersion:1,storyRegistry:registry(pack)});let n=0;
 while(a.state==='ACTIVE'){
  const publicView=publicActivity(a),node=pack.nodes.find(x=>x.id===a.checkpoint_json.node_id);assert.ok(publicView.node.choices.every(x=>typeof x==='object'&&!('next'in x)));assert.equal(JSON.stringify(publicView).includes(ending.text),false);
  const choice=node.choices.find(x=>x.next===ending.id)||node.choices[0];const command={accountId:'a',activityId:a.activity_id,expectedVersion:a.version,actionId:`choice-${n++}`,action:'CHOOSE',choiceId:choice.id};a=actStory(store,command);assert.deepEqual(actStory(store,command),a);
  assert.ok([...store.companionActivityMessages.values()].some(m=>m.actor==='USER'&&m.text===choice.label));assert.ok(n<=pack.nodes.length);
 }
 assert.equal(a.result.ending,ending.id);assert.equal(a.result.domain,'FICTION');assert.equal(a.memento,undefined);assert.equal(store.assets,undefined);
 a=actStory(store,{accountId:'a',activityId:a.activity_id,expectedVersion:a.version,actionId:'save-card',action:'SAVE_MEMENTO'});assert.equal(a.memento.text,ending.memento.text);assert.equal(a.memento.domain,'FICTION');
 }
});
test('pause survives reload; cancel produces no ending, frozen content and persona are checked',()=>{
 const pack=getCandidate().stories[0],store=fixture();let a=createActivity(store,'a',{type:'STORY',character_id:'c',content_id:pack.id},{storyRegistry:registry(pack)});
 const act=(action,id)=>actStory(store,{accountId:'a',activityId:a.activity_id,expectedVersion:a.version,actionId:id,action});
 a=act('PAUSE','pause');store.companionActivities.set(a.activity_id,JSON.parse(JSON.stringify(a)));a=act('RESUME','resume');a=act('CANCEL','exit');assert.equal(a.result,null);assert.equal(a.memento,undefined);assert.equal(publicActivity(a).node,null);
 const fresh=fixture();let b=startStory(fresh,{accountId:'a',characterId:'c',scenarioId:pack.id,personaVersion:1,developmentPack:pack,allowUnreviewedDevelopment:true});fresh.companionActivities.get(b.activity_id).content.nodes[0].text='tampered';assert.throws(()=>actStory(fresh,{accountId:'a',activityId:b.activity_id,expectedVersion:1,actionId:'next',action:'CHOOSE',choiceId:'enter'}),/STORY_CONTENT_CHANGED/);
});

test('graph freezes released persona; later ordinary releases work while rollback or content edits reject',()=>{
 const pack=getCandidate().stories[0];
 for(const invalidate of [false,true]){
  const store=fixture(),a=startStory(store,{accountId:'a',characterId:'c',scenarioId:pack.id,personaVersion:1,storyRegistry:registry(pack)}),c=store.characters.get('c');
  c.persona_history[0].state=invalidate?'ROLLED_BACK':'RETIRED';c.persona_history.push({version:2,state:'STABLE',persona:{personality:'different'}});c.active_persona_version=2;
  const run=()=>actStory(store,{accountId:'a',activityId:a.activity_id,expectedVersion:1,actionId:'choose',action:'CHOOSE',choiceId:pack.nodes[0].choices[0].id});
  if(invalidate)assert.throws(run,/PERSONA_VERSION_UNAVAILABLE/);else assert.equal(run().persona_snapshot.persona.personality,'calm');
 }
});
