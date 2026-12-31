'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const source = readFileSync(resolve(__dirname, '../../web/memory-panel.js'), 'utf8');
const panel = import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));

const pref = { enabled:false, version:2, source:'USER', scope_version:'v4.1', scope_token:'example',
  read_paused:false, allowed_categories:[], available_categories:['Q1','Q5','Q7','Q8'], control_revision:3 };
const row = { asset_id:'task',character_id:'a',version:2,control_revision:3,continuation_revision:4,
  category:'Q7',display_text:'修改 <简历>',task_state:'OPEN',opportunity_state:'WAITING',origin:'AUTOMATIC',
  allowed_actions:['CANCEL','COMPLETE','SUPPRESS','NO_PROMPT'],can_delete:true };
async function fixture(overrides = {}) {
  const { createMemoryV41 } = await panel;
  const calls = [];
  const state = { route:'assets',character:{character_id:'a'},conversation:{conversation_id:'c'},
    messages:[],assets:[row],timeline:[],candidates:[{state:'CANDIDATE'}] };
  const env = { state, characterId:()=>state.character.character_id,conversationId:()=>state.conversation.conversation_id,
    bearerToken:()=> 'synthetic',uuid:()=> 'request',setToast:text=>{state.toast=text;}, setBusy:value=>{ state.busy=value; },
    serverMessage:e=>e.message,refreshMemoryAndAssets:async()=>{},render(){},app:{querySelector:()=>null,querySelectorAll:()=>[]}, ...overrides };
  const model = createMemoryV41({...env,api:async (path,options={})=>{
    calls.push([path,options.body]);return overrides.api?overrides.api(path,options):{...pref};
  }});
  return { model, calls, state };
}
test('T71 old service retains candidate review. New scope is opt-in, only listed categories can be offered',async()=>{
  const { model,state } = await fixture();
  model.install({enabled:true,source:'USER',version:1});
  assert.equal(model.active(),false);
  assert.equal(state.candidates.length,1);
  model.install(pref);
  assert.equal(model.active(),true);
  assert.equal(state.candidates.length,0);
  const html = model.privacy();
  assert.match(html,/Q5/);
  assert.doesNotMatch(html,/Q6| checked|example|待确认/);
  assert.match(html,/暂停记忆/);
});
test('T51 page distinguishes the task state and one-time opportunity without showing other roles',async()=>{
  const { model,state } = await fixture();
  model.install(pref);
  state.assets.push({...row,character_id:'b',display_text:'other role'});
  const html = model.records();
  assert.match(html,/最近的事/);
  assert.match(html,/修改 &lt;简历&gt;/);
  assert.match(html,/取消接续/);
  assert.doesNotMatch(html,/other role|<简历>|待确认|改时间/);
  assert.match(html,/待接续/);
});
test('T55 cancellation uses all three rendered versions, never infers success from networking',async()=>{
  const {model,calls,state}=await fixture({api:async()=>{throw Object.assign(new Error('offline'),{status:0});}});
  model.install(pref);
  await model.act({dataset:{action:'m41-task',id:'task',op:'CANCEL'}});
  assert.deepEqual(calls[0],['/relationship-assets/task/continuation-actions',
    {action:'CANCEL',expected_version:2,expected_control_revision:3,expected_continuation_revision:4}]);
  assert.match(state.toast,/核实/);
  assert.equal(row.task_state,'OPEN');
});
test('T79 reference controls bind to selected response, suppress unavailable material, and distinguish local evidence',async()=>{
  const {model}=await fixture();
  model.install(pref);
  const html=model.references({message_id:'early',reply_version:2,
    references:[{id:'hidden',available:false,display_text:'private text'}],
    local_source:{id:'task',version:2,display_text:'原定任务'}});
  assert.match(html,/本地接续/);
  assert.match(html,/原定任务/);
  assert.doesNotMatch(html,/private text|hidden/);
});

test('T71 changing the selected categories posts a scoped grant and verifies the resulting preference',async()=>{
  const next={...pref,enabled:true,allowed_categories:['Q7'],version:3,control_revision:4};
  const {model,state,calls}=await fixture({
    app:{querySelectorAll:selector=>selector.includes('checked')?[{value:'Q7'}]:[]},api:async()=>next
  });
  model.install(pref);
  await model.act({dataset:{action:'m41-grant'}});
  assert.deepEqual(calls,[
    ['/privacy/automatic-memory',{enabled:true,expected_version:2,scope_token:'example',scope_version:'v4.1',categories:['Q7']}],
    ['/privacy/automatic-memory?conversation_id=c',undefined]
  ]);
  assert.equal(state.memoryV41,next);
  assert.match(state.toast,/已更新/);
});
test('T71 temporary chat uses conversation revision separately from the grant and never follows a switch',async()=>{
  const {model,state,calls}=await fixture({api:async()=>({mode:'TEMPORARY',version:1})});
  model.install(pref,{mode:'RESUME',version:0});
  await model.act({dataset:{action:'m41-mode'}});
  assert.deepEqual(calls[0],['/conversations/c/memory-mode',{mode:'TEMPORARY',expected_version:0}]);
  assert.match(model.chat(),/临时聊天/);
  state.conversation.conversation_id='next';
  assert.doesNotMatch(model.chat(),/临时聊天/);
});
test('T71 stop and pause are separate operations even if previously granted',async()=>{
  for (const [op,expected] of [['pause',{enabled:true,read_paused:true}],['stop',{enabled:false}]]) {
    const next={...pref,...expected,version:3,control_revision:4};
    const {model,state,calls}=await fixture({api:async()=>next});
    model.install({...pref,enabled:true});
    await model.act({dataset:{action:'m41-'+op}});
    assert.deepEqual(calls[0][1],{...expected,expected_version:2});
    assert.equal(state.memoryV41,next);
  }
});
test('T79 usage for an earlier response requires a matching asset and source version',async()=>{
  const {model,state,calls}=await fixture({api:async()=>({result:'APPLIED',control_revision:4})});
  model.install(pref);
  state.memoryRefsPanel={message_id:'early',reply_version:6,control_revision:3,references:[
    {kind:'ASSET',available:true,id:'task',version:1}
  ]};
  const dataset={action:'m41-usage',id:'task',op:'SUPPRESS',message:'early'};
  await model.act({dataset});
  assert.equal(calls.length,0);
  state.memoryRefsPanel.references[0].version=2;
  await model.act({dataset});
  assert.deepEqual(calls[0],['/relationship-assets/task/usage',{
    action:'SUPPRESS',expected_version:2,expected_control_revision:3,message_id:'early',reply_version:6
  }]);
});
test('T71 a scoped control without a corresponding asset can be released without re-opening a task',async()=>{
  const {model,state,calls}=await fixture({api:async(path,options)=>{
    if (path==='/memory-controls?character_id=a') return {controls:[{kind:'ROLE_PAUSE',control_id:'r',version:5,can_release:true}],control_revision:4};
    if (options.method) return {result:'RELEASED',control_revision:5};
    return {...pref,control_revision:5,capabilities:['controls']};
  }});
  model.install({...pref,capabilities:['controls']});
  state.assets=[];
  await model.act({dataset:{action:'m41-controls'}});
  assert.match(model.privacy(),/角色已暂停/);
  await model.act({dataset:{action:'m41-release',id:'r'}});
  assert.deepEqual(calls[1],['/memory-controls/r/release',{expected_version:5,expected_control_revision:4}]);
  assert.ok(!calls.some(([url])=>url.includes('continuation')));
});
test('T78 clearing one character never commits zero, invalid or switched previews',async(t)=>{
  let prompts=0;
  const original=global.window;
  global.window={confirm(){prompts++;return true;}};
  t.after(()=>{global.window=original;});
  for(const scenario of ['empty','missing','changed','valid']) {
    const {model,state,calls}=await fixture({api:async(path,options)=>{
      if (path.endsWith('/preview')) {
        if (scenario==='changed') state.character.character_id='b';
        return {scope:'CHARACTER',character_id:'a',history_visible:true,preview_token:scenario==='missing'?null:'preview',
          impact_version:'a'.repeat(64),affected:{assets:scenario==='empty'?0:1,candidates:0,life_events:0}};
      }
      if(path.endsWith('/commit')) return {scope:'CHARACTER',character_id:'a',deletion_job:{deletion_job_id:'j'},deletion_jobs:[{deletion_job_id:'j'}]};
      return {...pref,capabilities:['clear'],control_revision:4};
    }});
    model.install({...pref,capabilities:['clear']});
    await model.act({dataset:{action:'m41-clear',id:'a',op:'CHARACTER'}});
    if(scenario!=='valid') assert.equal(calls.length,1);
    else {
      assert.deepEqual(calls[1],['/memory-clear/commit',{scope:'CHARACTER',character_id:'a',preview_token:'preview',impact_version:'a'.repeat(64),confirm:true}]);
      assert.equal(state.assets.length,0);
    }
  }
  assert.equal(prompts,1);
});
test('T80 recap excludes paused, fictional and expired sources. Local search cannot expose restricted records',async()=>{
  const {model,state}=await fixture();
  const item={...row,category:'Q5',usage_state:'ACTIVE',source_status:'AVAILABLE',created_at:new Date(Date.now()-86400000).toISOString()};
  model.install(pref);
  state.assets=[{...item,display_text:'valid story'},{...item,display_text:'paused story',usage_state:'PAUSED'},
    {...item,display_text:'expired story',valid_until:'2020-01-01'},
    {...item,display_text:'fictional story',value:{semantic_domain:'FICTIONAL_SHARED'}},
    {...item,display_text:'revoked story',source_status:'UNAVAILABLE'}];
  await model.act({dataset:{action:'m41-recap'}});
  const html=model.records();
  const recap=html.split('七天内记录的共同经历')[1].split('</section>')[0];
  assert.match(recap,/valid story/);
  assert.doesNotMatch(recap,/paused story|expired story|fictional story|revoked story/);
  assert.match(html,/共同虚构/);
  assert.match(html,/data-m41-restricted/);
});
test('T77 presentation requires a visible complete bubble for this reply and never fires from stale markup',async(t)=>{
  const properties=['document','requestAnimationFrame','innerWidth','innerHeight','getComputedStyle'];
  const prior=Object.fromEntries(properties.map(k=>[k,global[k]]));
  t.after(()=>Object.assign(global,prior));
  const node={textContent:'显示中',isConnected:true,getBoundingClientRect:()=>({top:10,bottom:20,left:0,right:20,width:20,height:10})};
  const bubble={dataset:{messageId:'b'},querySelector:()=>node,contains:v=>v===node};
  global.document={visibilityState:'visible',elementFromPoint:()=>node};
  global.requestAnimationFrame=cb=>cb();
  global.innerWidth=300;global.innerHeight=500;
  global.getComputedStyle=()=>({visibility:'visible'});
  const f=await fixture({app:{querySelectorAll:()=>[bubble]},api:async()=>({outcome:'PRESENTED'})});
  f.model.install(pref); f.state.route='chat';
  const reply={message_id:'b',text:'呈现完整'};
  const proof={segment:'LOCAL_RENDER',version:1,token:'example'};
  f.model.presented(reply,proof);
  node.textContent=reply.text;
  global.document.visibilityState='hidden';
  f.model.presented(reply,proof);
  global.document.visibilityState='visible';
  f.model.presented({...reply,message_id:'other'},proof);
  assert.equal(f.calls.length,0);
  f.model.presented(reply,proof);
  assert.deepEqual(f.calls,[['/messages/b/memory-presentation',proof]]);
});
