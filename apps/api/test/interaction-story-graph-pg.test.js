'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{Pool}=require('pg');
const {PostgresStore}=require('../src/persistence/postgres-store');
const {getCandidate}=require('../src/content/interaction-candidate-v1');
const {createStoryRegistry,storyContentHash}=require('../src/domain/interaction-story-graph');
const {createActivity,actActivity,publicActivity}=require('../src/domain/interaction-activity-api');
const url=process.env.QIYU_JOURNAL_PG_URL;
test('real PG graph stories persist exact checkpoints, actions, labels and explicit FICTION mementos',{skip:!url&&'dedicated PG absent'},async()=>{
 assert.equal(new URL(url).pathname,'/qiyu_activities_test_journal');const pool=new Pool({connectionString:url}),store=new PostgresStore({pool}),account=randomUUID(),character=randomUUID();
 try{
 await pool.query('INSERT INTO accounts(account_id) VALUES($1)',[account]);await pool.query('INSERT INTO account_interaction_controls(account_id) VALUES($1)',[account]);await pool.query("INSERT INTO required_notices(account_id,type,notice_version,displayed_at) VALUES($1,'AI_IDENTITY','test',now())",[account]);await pool.query('INSERT INTO characters(character_id,account_id,active_persona_version) VALUES($1,$2,1)',[character,account]);await pool.query("INSERT INTO persona_versions(character_id,account_id,version,state,persona_json) VALUES($1,$2,1,'STABLE','{}')",[character,account]);
 const pack={...getCandidate().stories[0],review_status:'APPROVED',exposure:'ENABLED'};const registry=createStoryRegistry({packs:[pack],reviewReceipts:[{content_id:pack.id,version:pack.version,content_hash:storyContentHash(pack),status:'APPROVED',reviewer_id:'synthetic-test-reviewer',reviewed_at:new Date().toISOString()}]});
 let activity=await store.withAccountTransaction(account,s=>createActivity(s,account,{character_id:character,type:'STORY',content_id:pack.id},{storyRegistry:registry}),{lockMemory:true,activityScope:{characterId:character}});
 const id=activity.activity_id;let seq=0;
 const perform=async(action,payload)=>{const body={action,expected_version:activity.version,client_action_id:`test-${seq++}`,payload};const result=await store.withAccountTransaction(account,s=>actActivity(s,account,id,body),{lockMemory:true,activityScope:{activityId:id,clientActionId:body.client_action_id}});const replay=await store.withAccountTransaction(account,s=>actActivity(s,account,id,body),{lockMemory:true,activityScope:{activityId:id,clientActionId:body.client_action_id}});assert.deepEqual(replay,result);activity=result.activity;return body;};
 await perform('PAUSE');assert.equal(activity.state,'PAUSED');await perform('RESUME');assert.equal(activity.node.id,pack.start);
 while(activity.state==='ACTIVE'){
 const choice=activity.node.choices.at(-1);assert.equal(choice.next,undefined);await perform('CHOOSE',{choice_id:choice.id});
 }
 assert.equal(activity.result.ending,'end-walk');assert.equal(activity.memento,undefined);await perform('SAVE_MEMENTO');assert.equal(activity.memento.domain,'FICTION');
 const row=(await pool.query('SELECT payload_json FROM companion_activities WHERE activity_id=$1',[id])).rows[0].payload_json;assert.equal(row.content_hash,storyContentHash(pack));assert.equal(row.persona_snapshot.persona_version,1);assert.equal(row.memento.text,activity.result.text);
 const messages=(await pool.query("SELECT actor,payload_json FROM companion_activity_messages WHERE activity_id=$1 ORDER BY seq",[id])).rows;assert.equal(messages.filter(m=>m.actor==='USER').length,pack.nodes.length);assert.ok(messages.every(m=>m.payload_json.domain==='FICTION'));assert.equal(messages.find(m=>m.actor==='USER').payload_json.text,pack.nodes[0].choices.at(-1).label);
 const actions=Number((await pool.query('SELECT count(*) AS n FROM companion_activity_actions WHERE activity_id=$1',[id])).rows[0].n);assert.equal(actions,seq);
 const wrong=randomUUID();await pool.query('INSERT INTO accounts(account_id) VALUES($1)',[wrong]);await pool.query('INSERT INTO account_interaction_controls(account_id) VALUES($1)',[wrong]);await pool.query("INSERT INTO required_notices(account_id,type,notice_version,displayed_at) VALUES($1,'AI_IDENTITY','test',now())",[wrong]);await store.withAccountTransaction(wrong,s=>assert.equal(s.companionActivities.size,0),{activityScope:{activityId:id}});
 const cancel=await store.withAccountTransaction(account,s=>createActivity(s,account,{character_id:character,type:'STORY',content_id:pack.id},{storyRegistry:registry}),{activityScope:{characterId:character}});
 await store.withAccountTransaction(account,s=>{const result=actActivity(s,account,cancel.activity_id,{action:'CANCEL',expected_version:1,client_action_id:'exit'});assert.equal(result.activity.result,null);assert.equal(publicActivity(s.companionActivities.get(cancel.activity_id)).node,null);},{activityScope:{activityId:cancel.activity_id,clientActionId:'exit'}});
 }finally{await pool.end();}
});
