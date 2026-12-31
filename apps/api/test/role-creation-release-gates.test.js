'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {authorizeAction}=require('../src/domain/authorize-action');
const {emailRoleCreation}=require('../src/role-creation/config');
const {catalog}=require('../src/role-creation/content/catalog');
const roles=require('../src/role-creation');
const {companionFeatures}=require('../src/production/email-companion-features');
const account={account_id:'syn',account_status:'OPEN',age_status:'AGE_PASS',safety_mode:'R0_NORMAL',user_pause_state:'ACTIVE',service_mode:'FULL'};
const approval={template_id:'zhou-xu',revision:1,asset_ref:'poster',review_ref:'review',expires_at:'2099-01-01T00:00:00Z'};
const modern='bailian-kimi-tencent-v2';
test('past display does not authorize create/send after expiry or a superseded version',()=>{
  const notice={state:'DISPLAYED',notice_version:'ai_identity_m1.0',displayed_at:'2026-12-20T00:00:00Z'};
  for(const action of ['CREATE_CHARACTER','SEND_MESSAGE']){
    const call=patch=>authorizeAction(account,action,{noticeFor:()=>({...notice,...patch})});
    call({});
    for(const patch of [{state:'EXPIRED'},{state:'PENDING'},{notice_version:'obsolete'},{displayed_at:null}])
      assert.throws(()=>call(patch),{code:'REQUIRED_NOTICE_PENDING'});
  }
});
test('read-only still projects current approvals and independent privacy management, never exposes write flags',()=>{
  const conf=emailRoleCreation({QIYU_ROLE_CREATION_READ_EXISTING:'enabled',QIYU_ROLE_CREATION_CATALOG:JSON.stringify([approval])},null);
  assert.equal(catalog(conf).length,1);
  const home=roles.home({characters:[]},{},'syn',conf);
  assert.equal(home.role_creation,undefined);
  assert.equal(home.role_privacy_available,true);
  assert.equal(roles.home({}, {},'syn',null).role_privacy_available,undefined);
});
test('catalog cannot offer playback from an audio id or unchecked binding',()=>{
 const a={...approval,audio_id:'sample-a',voice_id:'voice-a',voice_ref:'file-a'};
 const key={verifiedAudio:new Set(['sample-a'])};
 for(const incomplete of [{voice_id:null},{voice_ref:''},{audio_id:'0'},{voice_id:'demo-1'}]){
  assert.equal(catalog({...key,approvals:[{...a,...incomplete}]})[0].audio_id,undefined);
 }
 assert.equal(catalog({approvals:[a]})[0].audio_id,undefined);
 assert.equal(catalog({...key,approvals:[a]})[0].audio_id,'sample-a');
});
test('startup only binds a unique local recording with documented authorization and matching bytes',t=>{
 const fs=require('node:fs'),path=require('node:path');
 const {verifyAudio}=require('../src/role-creation/approved-audio');
 const audio=Buffer.from('ID3-synthetic-fixture');
 const root=path.resolve('output','synthetic-audio-mount');
 const file=path.join(root,'sample-a.mp3');
 const row={...approval,audio_id:'sample-a',voice_id:'voice-a',voice_ref:'contract-a',
  audio_sha256:require('node:crypto').createHash('sha256').update(audio).digest('hex')};
 const real=fs.lstatSync.bind(fs);
 let present=true;
 t.mock.method(fs,'lstatSync',(name,...other)=>{
   if(name!==file)return real(name,...other);
   if(!present)throw Object.assign(Error(),{code:'ENOENT'});
   return {isFile:()=>true,size:audio.length};
 });
 const original=fs.readFileSync.bind(fs);
 t.mock.method(fs,'readFileSync',(name,...other)=>name===file?audio:original(name,...other));
 const playable=items=>verifyAudio(root,items).has('sample-a');
 assert.equal(playable([row]),true);
 assert.equal(playable([row,row]),false);
 assert.equal(playable([{...row,audio_sha256:'0'.repeat(64)}]),false);
 assert.equal(playable([{...row,audio_id:'../sample-a'}]),false);
 present=false;
 assert.equal(playable([row]),false);
});
test('v1 never opts into Kimi, v2 requires rollout and can be withdrawn after rollback',async()=>{
 let item={feature:'text',enabled:true,notice_version:'bailian-tencent-v1'};
 const client={query:async(sql,params)=>{
  if(sql.startsWith('INSERT'))item={feature:params[1],notice_version:params[2],enabled:params[3]};
  return {rows:[item]};
 }};
 const update=(change,allow)=>companionFeatures(client,'syn',(status,code)=>Object.assign(Error(),{status,code}),change,allow);
 const grant={feature:'text',enabled:true,version:modern};
 const old=await update(undefined,true);
 assert.equal(old.text,true); assert.equal(old.kimi_text,false);
 await assert.rejects(update(grant,false),{code:'FEATURE_NOTICE_INVALID'});
 assert.equal((await update(grant,true)).kimi_text,true);
 assert.equal((await update(undefined,false)).text,true);
 assert.equal((await update({...grant,enabled:false},false)).text,false);
});
test('reserve output review before model dispatch, reuse it through a repair and never charge twice',async()=>{
 const {reserveDispatch}=require('../src/role-creation/operations');
 const calls=[];
 const limits={hourlyLimit:9,dailyLimit:9,maxConcurrent:1,hourlyBudgetMicros:50,dailyBudgetMicros:50,costMicros:5};
 const config={hourlyLimit:9,dailyLimit:9,callLimits:{model:limits,moderation:limits}};
 const client={query:async(sql,params)=>{
   calls.push(params[0]);return {rows:[{token:params[0]+'-token'}]};
 }};
 const op={};
 await reserveDispatch(client,op,config,{kind:'model'});
 assert.equal(op.output_reservation,'moderation-token');
 await reserveDispatch(client,op,config,{kind:'model'});
 await reserveDispatch(client,op,config,{kind:'moderation',direction:'OUTPUT'});
 assert.equal(op.call_reservation,'moderation-token');
 assert.equal(op.output_reservation,undefined);
 assert.deepEqual(calls,['moderation','model','model']);
 const reject={query:async(sql,[kind])=>{assert.equal(kind,'moderation');return {rows:[{token:null}]};}};
 await assert.rejects(reserveDispatch(reject,{},config,{kind:'model'}),{code:'CREATION_BUDGET_REACHED'});
});
test('a Kimi-bound character cannot silently change model when its account leaves the rollout',async()=>{
 const {chatPolicy}=require('../src/role-creation/chat-policy');
 const v={character_id:'c'},p={account_id:'syn',origin:'custom',dialogue_model:'kimi-k3'};
 const store={roleCreation:{presentations:new Map([['c',p]])},client:{query:async()=>({rowCount:1})}};
 const conf={enabled:true,dialogueModel:'kimi-k3',accounts:['syn']};
 assert.equal((await chatPolicy(store,account,v,0,conf)).kimi,true);
 await assert.rejects(chatPolicy(store,account,v,0,{...conf,accounts:[]}),{status:503});
 await assert.rejects(chatPolicy(store,account,v,0,{readExisting:true}),{status:503});
 await assert.rejects(chatPolicy(store,account,v,1,conf),{status:422});
});
test('an old optional tracking grant does not cover newly introduced role events',async()=>{
 const {record}=require('../src/role-creation/events');
 const store={account:()=>({trial_behavior_enabled:true}),roleCreation:{events:new Map()}};
 assert.equal(await record(store,'syn','creation_view','first'),false);
 assert.equal(store.roleCreation.events.size,0);
});
