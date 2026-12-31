'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createApp}=require('../src/app');
const {DevelopmentStore}=require('../src/domain/store');
const {createQwenInteractionProviders}=require('../src/providers/qwen-interaction-provider');
test('HTTP journal job reaches Qwen provider and stores grounded draft',async t=>{
 process.env.QIYU_JOURNAL='enabled';t.after(()=>delete process.env.QIYU_JOURNAL);
 let calls=0,reviewAccount;
 const providers=createQwenInteractionProviders({NODE_ENV:'development',QIYU_INTERACTION_QWEN_ENABLED:'true',QIYU_LLM_PROVIDER:'qwen',QWEN_API_KEY:'synthetic'}, {fetchImpl:async()=>({ok:true,json:async()=>({choices:[{message:{content:'{"paragraphs":[{"kind":"FACT","text":"今天看了展览","source_keys":["MESSAGE:m"]}]}'}}],usage:{total_tokens:3}})}),moderateText:async ({accountId})=>{calls++;reviewAccount=accountId;return {decision:'PASS'};}});
 const store=new DevelopmentStore(),account=store.accounts.get('acct_dev_alice');account.age_status='AGE_PASS';account.required_notice.state='DISPLAYED'; account.required_notice.displayed_at=new Date().toISOString();
 const server=createApp({store,interactionProviders:providers});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve));});let seq=0;
 async function req(path,body){const r=await fetch(`http://127.0.0.1:${server.address().port}/api/v1${path}`,{method:body?'POST':'GET',headers:{authorization:'Bearer dev-alice-token','content-type':'application/json','idempotency-key':`qwen-http-${++seq}`},body:body?JSON.stringify(body):undefined});return {status:r.status,body:await r.json()};}
 const character=(await req('/characters',{name:'合成角色'})).body.character;store.conversations.set('conv',{conversation_id:'conv',account_id:account.account_id,character_id:character.character_id});store.messages.set('m',{message_id:'m',conversation_id:'conv',actor:'USER',text:'今天看了展览',source_version:'1'});
 const accepted=await req('/journal-entries',{character_id:character.character_id,domain:'PRIVATE_REAL',source_ids:[{source_type:'MESSAGE',source_id:'m'}]});assert.equal(accepted.status,202);
 let job;for(let i=0;i<100;i++){job=(await req(`/companion-jobs/${accepted.body.job_id}`)).body.job;if(job.state!=='PENDING'&&job.state!=='RUNNING')break;await new Promise(resolve=>setTimeout(resolve,20));}
 assert.equal(job.state,'COMPLETED',JSON.stringify(job));assert.ok(job.result_entry_id);assert.equal(calls,1);assert.equal(reviewAccount,account.account_id);
});
test('HTTP chain job reaches Qwen provider and commits a character line',async t=>{
 const old=process.env.QIYU_ACTIVITIES;process.env.QIYU_ACTIVITIES='enabled';t.after(()=>{if(old===undefined)delete process.env.QIYU_ACTIVITIES;else process.env.QIYU_ACTIVITIES=old;});
 let generations=0,reviewAccount;
 const providers=createQwenInteractionProviders({NODE_ENV:'development',QIYU_INTERACTION_QWEN_ENABLED:'true',QIYU_LLM_PROVIDER:'qwen',QWEN_API_KEY:'synthetic'},{fetchImpl:async()=>{generations++;return {ok:true,json:async()=>({choices:[{message:{content:'他们一起打开了信封。'}}],usage:{total_tokens:3}})};},moderateText:async({accountId})=>{reviewAccount=accountId;return {decision:'PASS'};}});
 const store=new DevelopmentStore(),account=store.accounts.get('acct_dev_alice');account.age_status='AGE_PASS';account.required_notice.state='DISPLAYED'; account.required_notice.displayed_at=new Date().toISOString();
 const server=createApp({store,interactionProviders:providers});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve));});let seq=0;
 async function req(path,body){const r=await fetch(`http://127.0.0.1:${server.address().port}/api/v1${path}`,{method:body?'POST':'GET',headers:{authorization:'Bearer dev-alice-token','content-type':'application/json','idempotency-key':`chain-http-${++seq}`},body:body?JSON.stringify(body):undefined});return {status:r.status,body:await r.json()};}
 const character=(await req('/characters',{name:'合成角色'})).body.character;
 const made=await req('/activities',{character_id:character.character_id,type:'CHAIN',content_id:'chain-dev-v1'});assert.equal(made.status,201);const id=made.body.activity.activity_id;
 assert.equal((await req(`/activities/${id}/actions`,{client_action_id:'start',expected_version:1,action:'START'})).status,200);
 const accepted=await req(`/activities/${id}/actions`,{client_action_id:'line',expected_version:2,action:'USER_LINE',payload:{round:0,text:'他看到一封信。'}});assert.equal(accepted.status,202,JSON.stringify(accepted));
 let job;for(let i=0;i<100;i++){job=(await req(`/companion-jobs/${accepted.body.job.job_id}`)).body.job;if(job.state!=='PENDING'&&job.state!=='RUNNING')break;await new Promise(resolve=>setTimeout(resolve,20));}
 assert.equal(job.state,'COMPLETED',JSON.stringify(job));const activity=(await req(`/activities/${id}`)).body.activity;assert.equal(activity.turns.length,2);assert.equal(generations,1);assert.equal(reviewAccount,account.account_id);
});
