'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createApp}=require('../src/app');const {DevelopmentStore}=require('../src/domain/store');
const {getCandidate}=require('../src/content/interaction-candidate-v1');
const {createStoryRegistry,storyContentHash}=require('../src/domain/interaction-story-graph');
test('localhost reviewed graph selection, body isolation, pause/resume and opt-in memento',async t=>{
 const old=process.env.QIYU_ACTIVITIES;process.env.QIYU_ACTIVITIES='enabled';t.after(()=>{if(old===undefined)delete process.env.QIYU_ACTIVITIES;else process.env.QIYU_ACTIVITIES=old;});
 const candidate=getCandidate().stories[0];assert.throws(()=>createStoryRegistry({packs:[candidate]}),/STORY_REVIEW_REQUIRED/);
 const pack={...structuredClone(candidate),review_status:'APPROVED',exposure:'ENABLED'};
 const registry=createStoryRegistry({packs:[pack],reviewReceipts:[{content_id:pack.id,version:pack.version,content_hash:storyContentHash(pack),status:'APPROVED',reviewer_id:'synthetic',reviewed_at:new Date().toISOString()}]});
 const store=new DevelopmentStore(),account=store.accounts.get('acct_dev_alice');account.age_status='AGE_PASS';account.required_notice.state='DISPLAYED';account.required_notice.displayed_at=new Date().toISOString();
 const server=createApp({store,interactionStoryRegistry:registry});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();return new Promise(r=>server.close(r));});let seq=0;
 const request=async(path,body)=>{const r=await fetch(`http://127.0.0.1:${server.address().port}/api/v1${path}`,{method:body?'POST':'GET',headers:{authorization:'Bearer dev-alice-token','content-type':'application/json','idempotency-key':`graph-${++seq}`},body:body?JSON.stringify(body):undefined});const data=await r.json();assert.ok(r.ok,JSON.stringify(data));return data;};
 const character=(await request('/characters',{name:'合成图角色'})).character;
 const catalog=(await request('/activities/catalog')).catalog;assert.deepEqual(catalog.filter(x=>x.type==='STORY').map(x=>x.content_id),[pack.id]);
 let a=(await request('/activities',{character_id:character.character_id,type:'STORY',content_id:pack.id,developmentPack:{...pack,title:'INJECTED'},storyRegistry:{},allowUnreviewedDevelopment:true})).activity;
 assert.equal(a.content_version,pack.version);
 const act=async(action,payload)=>{a=(await request(`/activities/${a.activity_id}/actions`,{action,payload,expected_version:a.version,client_action_id:`a-${++seq}`})).activity;};
 await act('PAUSE');assert.equal(a.state,'PAUSED');a=(await request(`/activities/${a.activity_id}`)).activity;await act('RESUME');
 while(a.state==='ACTIVE'){assert.ok(a.node.choices.every(c=>!('next'in c)));for(const e of pack.endings)assert.equal(JSON.stringify(a).includes(e.text),false);await act('CHOOSE',{choice_id:a.node.choices[0].id});}
 assert.equal(a.state,'COMPLETED');assert.equal(a.memento,undefined);const save={action:'SAVE_MEMENTO',expected_version:a.version,client_action_id:'save-card'};a=(await request(`/activities/${a.activity_id}/actions`,save)).activity;assert.equal(a.memento.domain,'FICTION');assert.deepEqual((await request(`/activities/${a.activity_id}/actions`,save)).activity,a);
});
