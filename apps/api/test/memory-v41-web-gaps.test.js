'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const source=file=>readFileSync(path.resolve(__dirname,'../../..',file),'utf8');
const panel=import('data:text/javascript;base64,'+Buffer.from(source('apps/web/memory-panel.js')).toString('base64'));
const pref={scope_version:'v4.1',control_revision:2,version:1,enabled:true,capabilities:['clear']};
const task=(id,state='COMPLETED')=>({deletion_job_id:id,scope:'RELATIONSHIP_ASSET',state,asset_id:'asset-'+id});
const payload=job=>{
  const disabled='2026-01-01T00:00:00Z';
  const completed=job.state==='COMPLETED',failed=job.state==='FAILED';
  const targets=['RELATIONSHIP_ASSET','RELATIONSHIP_ASSET_EMBEDDINGS'].map((target_type,i)=>({
    target_type,target_ref:job.asset_id,state:completed||!i?'COMPLETED':failed?'FAILED':'PENDING',
    provider_receipt:completed||!i?JSON.stringify({completed_at:disabled,checked:true,vector_state:'REMOVED'}):null
  }));
  return {deletion_job:job,deletion_receipt:{state:job.state,progress_verified:true,
    online_disabled_at:disabled,backup_deadline:'2026-01-31T00:00:00Z',completed_targets:completed?2:1,
    failed_targets:failed?1:0,pending_targets:completed||failed?0:1,targets}};
};
async function setup({jobs=[],read,entry}={}){
  const calls=[];
  const state={character:{character_id:'a'},conversation:{conversation_id:'c'},route:'data',
    messages:[{message_id:'m',actor:'ASSISTANT'}],assets:[],timeline:[],token:'fixture'};
  const env={state,app:{querySelectorAll:()=>[],querySelector:()=>null},
    characterId:()=>state.character.character_id,conversationId:()=>state.conversation.conversation_id,
    bearerToken:()=>state.token,uuid:()=> 'req',setBusy:b=>{state.busy=b;},setToast:t=>{state.toast=t;},
    serverMessage:e=>e.message,render(){},escapeHtml:String,DELETION_STATE_LABELS:{},
    api:async(route,options={})=>{
      calls.push(route);
      if(route==='/memory-clear/preview')return {...options.body,affected:{assets:jobs.length,candidates:0,life_events:0},
        history_visible:true,preview_token:'preview',impact_version:'a'.repeat(64)};
      if(route==='/memory-clear/commit')return {...options.body,deletion_jobs:jobs,deletion_job:jobs[0],control_revision:3};
      if(route.startsWith('/privacy/'))return {...pref,control_revision:3};
      if(read)return read(route);
      return payload(jobs.find(j=>route.endsWith('/'+j.deletion_job_id)));
    }};
  const model=(await panel).createMemoryV41(env);
  env.memory41=model;
  model.install(pref);
  if(entry){
    vm.createContext(env);
    const functions=source(entry).matchAll(/^(?:async )?function (\w+)\([^\n]*\{\r?\n[\s\S]*?^\}/gm);
    for(const [body,name] of functions)if(['refreshDeletionJob','memoryDeletionStatus','deletionMarkup','openMemoryReferences'].includes(name))vm.runInContext(body,env);
  }
  return {env,state,model,calls,clear:()=>model.act({dataset:{action:'m41-clear',op:'CHARACTER',id:'a'}})};
}
function consent(t){
  const old=global.window;
  global.window={confirm:()=>true};
  t.after(()=>{global.window=old;});
}
test('T40 batch reads every current-page receipt, reports failed or contradictory items, and rechecks without resubmission',async t=>{
  consent(t);
  const jobs=[task('done'),task('bad','FAILED'),task('pending','IN_PROGRESS'),task('unknown')];
  let restored=false;
  const f=await setup({jobs,read:async route=>{
    const receipt=payload(jobs.find(j=>route.endsWith('/'+j.deletion_job_id)));
    if(route.endsWith('/unknown')&&!restored)receipt.deletion_receipt.completed_targets=0;
    return receipt;
  }});
  await f.clear();
  assert.equal(f.calls.filter(path=>path.startsWith('/deletion-jobs/')).length,4);
  const html=f.model.batchMarkup();
  assert.match(html,/4 项/);
  assert.match(html,/失败/);
  assert.match(html,/正在清理/);
  assert.match(html,/待核实/);
  assert.match(html,/备份/);
  assert.doesNotMatch(html,/全部完成|asset-done|provider_receipt|target_ref/);
  restored=true;
  await f.model.act({dataset:{action:'m41-batch',op:'REFRESH'}});
  assert.equal(f.calls.filter(path=>path==='/memory-clear/commit').length,1);
  assert.equal(f.calls.filter(path=>path.endsWith('/unknown')).length,2);
  assert.match(f.model.batchMarkup(),/已完成 2/);
});
test('T41 pending proof, wrong job ID and network loss never report a completed cleanup',async t=>{
  consent(t);
  const jobs=[task('pending'),task('wrong'),task('loss')];
  const f=await setup({jobs,read:async path=>{
    if(path.endsWith('/loss'))throw Error('offline');
    if(path.endsWith('/wrong'))return payload(task('foreign'));
    const r=payload(jobs[0]);
    r.deletion_receipt.targets[1].provider_receipt='{"vector_state":"PENDING_WORKER_CLEANUP"}';
    return r;
  }});
  await f.clear();
  assert.match(f.model.batchMarkup(),/待核实 3/);
  assert.doesNotMatch(f.model.batchMarkup(),/已完成 [1-9]|foreign/);
});
test('T40 many jobs use bounded pages and role/account switches hide prior scope and stop later reads',async t=>{
  consent(t);
  const jobs=Array.from({length:14},(_,i)=>task('job'+i));
  const f=await setup({jobs});
  await f.clear();
  const first=f.calls.filter(p=>p.startsWith('/deletion-jobs/')).length;
  assert.ok(first>0&&first<=6);
  assert.match(f.model.batchMarkup(),/下一页/);
  await f.model.act({dataset:{action:'m41-batch',op:'NEXT'}});
  assert.ok(f.calls.includes('/deletion-jobs/job'+first));
  f.state.character={character_id:'other'};
  assert.equal(f.model.batchMarkup(),'');
  f.state.character={character_id:'a'};
  f.state.token='another';
  assert.equal(f.model.batchMarkup(),'');
});
test('T73 a control revision change retracts an already open reference before another click',async()=>{
  const {state,model}=await setup();
  state.memoryRefsPanel={message_id:'m',control_revision:2,references:[{available:true,display_text:'prior'}]};
  model.install({...pref,control_revision:3});
  assert.equal(state.memoryRefsPanel,null);
});
test('T40 an in-memory application clear returns several distinct verifiable receipts, other roles stay available',async t=>{
  const {session}=require('./support/memory-v41-session');
  consent(t);
  const s=await session(t);
  await s.enroll();
  await s.send('我喜欢喝牛奶');
  await s.send('我喜欢游泳');
  const other=(await s.api('characters',{name:'小池'})).character;
  await s.send('我喜欢喝茶',await s.open(other.character_id));
  const calls=[];
  const state={route:'data',character:s.role,conversation:s.first,assets:[],timeline:[]};
  const model=(await panel).createMemoryV41({state,app:{querySelectorAll:()=>[]},
    characterId:()=>s.role.character_id,conversationId:()=>s.first.conversation_id,bearerToken:()=> 'fixture',
    uuid:()=> 'unused',setBusy:b=>{state.busy=b;},setToast:t=>{state.toast=t;},serverMessage:e=>e.message,
    api:async(route,opts={})=>{calls.push(route);return s.api(route.slice(1),opts.body,opts.method);}
  });
  model.install(await s.preference());
  await model.act({dataset:{action:'m41-clear',op:'CHARACTER',id:s.role.character_id}});
  const html=model.batchMarkup();
  assert.match(html,/当前角色清除进度 · 2 项/);
  assert.equal(new Set(calls.filter(r=>r.startsWith('/deletion-jobs/'))).size,2);
  assert.equal((await s.api('relationship-assets?character_id='+other.character_id)).assets.length,1);
  assert.match(html,/已核实/);
  assert.match(html,/备份保留至/);
  assert.doesNotMatch(html,/牛奶|游泳|喝茶|acct_dev_|asset_|del_/);
  assert.match(state.toast,/2 项清理任务/);
});
test('T41 account changes during page lookup stop unstarted jobs and stale results are discarded',async t=>{
  consent(t);
  const jobs=Array.from({length:6},(_,i)=>task('job'+i));
  const resume=[];
  const f=await setup({jobs,read:path=>new Promise(resolve=>resume.push(()=>resolve(payload(jobs.find(j=>path.endsWith('/'+j.deletion_job_id))))))});
  const loading=f.clear();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(resume.length,2);
  f.state.token='other';
  resume.forEach(done=>done());
  await loading;
  assert.equal(f.calls.filter(route=>route.startsWith('/deletion-jobs/')).length,2);
  assert.equal(f.model.batchMarkup(),'');
  assert.equal(f.state.busy,false);
});
test('T41 account-wide clear stays labelled as such and no identifiers reach visible details',async t=>{
  consent(t);
  const f=await setup({jobs:[task('a'),task('b')]});
  await f.model.act({dataset:{action:'m41-clear',op:'ACCOUNT'}});
  const html=f.model.batchMarkup();
  assert.match(html,/全部角色清除进度 · 2 项/);
  assert.doesNotMatch(html,/当前角色|asset-a|asset-b/);
  f.state.memoryView41=Symbol();
  assert.equal(f.model.batchMarkup(),'');
});
for(const entry of ['apps/web/app.js','development/.email-release/candidate/apps/web/app.js']){
  test(entry+' account latest receipt is labelled and does not become a character receipt',async()=>{
    const f=await setup({entry,read:async()=>payload(task('account'))});
    await f.env.refreshDeletionJob(true);
    assert.match(f.env.deletionMarkup(),/账号最近/);
    f.state.route='assets';
    assert.equal(f.env.deletionMarkup(),'');
    f.state.route='data';
    f.state.token='another';
    assert.equal(f.env.deletionMarkup(),'');
  });
  test(entry+' late single-job reads cannot update another role or supersede a newer receipt',async()=>{
    let done;
    const f=await setup({entry,read:()=>new Promise(resolve=>{done=resolve;})});
    const loading=f.env.refreshDeletionJob(true);
    f.state.character={character_id:'other'};
    done(payload(task('old')));
    await loading;
    assert.ok(!f.state.deletionJob);
  });
  test(entry+' old reference arriving after a scope revision or same ID but new session cannot appear',async()=>{
    for(const reset of ['scope','session']){
      let done;
      const f=await setup({entry,read:()=>new Promise(resolve=>{done=resolve;})});
      f.state.route='chat';
      const loading=f.env.openMemoryReferences('m');
      if(reset==='scope')f.model.install({...pref,control_revision:3});
      else f.state.memoryView41=Symbol();
      done({message_id:'m',reply_version:1,control_revision:2,references:[]});
      await loading;
      assert.ok(!f.state.memoryRefsPanel);
    }
  });
}
