'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const path = require('node:path');
const {readFileSync} = require('node:fs');
const read = file => readFileSync(path.resolve(__dirname,'../../..',file),'utf8');
const panel=import('data:text/javascript;base64,'+Buffer.from(read('apps/web/memory-panel.js')).toString('base64'));
const pref={enabled:true,version:3,scope_version:'v4.1',control_revision:4,allowed_categories:['Q5','Q7']};
const asset={asset_id:'i',character_id:'a',state:'ACTIVE',display_text:'合成片段',origin:'AUTOMATIC',
  created_at:new Date(Date.now()-2000).toISOString(),version:2,category:'Q5',control_revision:4,
  source_status:'AVAILABLE',usage_state:'ACTIVE',allowed_actions:['SUPPRESS'],can_delete:true};
const message={message_id:'m',conversation_id:'c',actor:'ASSISTANT',text:'合成回复',version:1};
const proof={segment:'LOCAL_RENDER',token:'fixture',version:1};
const reference={message_id:'m',reply_version:1,control_revision:4,
  references:[{kind:'ASSET',available:true,id:'i',version:2,display_text:asset.display_text}]};

async function setup(options={}){
  const calls=[],events={},focused=[];
  const state={token:'fixture',route:'chat',messages:[message],character:{character_id:'a',version:1},
    conversation:{conversation_id:'c',character_id:'a'},assets:[{...asset}],timeline:[],candidates:[],
    audioUrls:new Map(),imageUrls:new Map(),trialAccess:{},pendingImages:[]};
  const app={querySelector:()=>null,querySelectorAll:()=>[],
    ownerDocument:{visibilityState:'visible',addEventListener:(name,fn)=>{events[name]=fn;}},
    addEventListener:(name,fn)=>{events[name]=fn;}};
  const env={state,app,uuid:()=> 'request',characterId:()=>state.character.character_id,bearerToken:()=>state.token,
    conversationId:()=>state.conversation.conversation_id,setBusy:b=>{state.busy=b;},setToast:t=>{state.toast=t;},
    serverMessage:e=>e.message,render:()=>calls.push('render'),refreshMemoryAndAssets:async()=>calls.push('refresh'),
    stopPrivateAudioPlayback:()=>calls.push('stopAudio'),api:async route=>{calls.push(route);return pref;},...options};
  const model=(await panel).createMemoryV41(env);
  model.install(pref);
  return {model,state,events,app,env,calls,focused};
}
test('T73 an open reference and local evidence cannot retain revoked, suppressed, replaced or expired material',async()=>{
  for(const change of [{deleted_at:'2024-01-01'},{version:3},{source_status:'UNAVAILABLE'},{usage_state:'SUPPRESSED'},
    {valid_until:'2000-01-01'},{character_id:'b'}]){
    const {state,model}=await setup();
    assert.match(model.references(reference),/合成片段/);
    Object.assign(state.assets[0],change);
    for(const view of [reference,{...reference,references:[],local_source:reference.references[0]}]){
      const html=model.references(view);
      assert.doesNotMatch(html,/合成片段|m41-usage/);
      assert.match(html,/失效|不可用/);
    }
  }
});
test('T71/T80 pause or temporary chat suppresses generation surfaces, preserves management of permitted records',async()=>{
  for(const temporary of [true,false]){
    const {state,model}=await setup();
    model.install({...pref,version:4,control_revision:5,read_paused:!temporary},temporary?{mode:'TEMPORARY',version:2}:undefined);
    assert.equal(state.assets.length,0,'revision changes must discard previously cached records');
    // A fresh scoped management read returns the same permitted fact. In a
    // temporary chat even a normally active record is management-only.
    state.assets=[{...asset,control_revision:5,usage_state:temporary?'ACTIVE':'PAUSED'}];
    state.memoryRecap41=Date.now();
    const html=model.records();
    assert.match(html,/合成片段/);
    assert.doesNotMatch(html,/七天内记录|m41-recap/);
    assert.doesNotMatch(model.references({...reference,control_revision:5}),/合成片段/);
  }
});
test('T72/T74 switching account or changing the role generation invalidates prior cards, archive material and references',async()=>{
  for(const swap of [s=>s.token='other',s=>s.character.version++,s=>s.memoryView41=Symbol()]){
    const {state,model}=await setup();
    state.characterManagement={archived_characters:[{character_id:'archived',name:'旧角色'}]};
    state.memoryArchive41={id:'archived',rows:[asset]};
    state.memoryRecap41=Date.now();
    swap(state);
    assert.doesNotMatch(model.records()+model.privacy()+model.references(reference),/合成片段/);
  }
});
test('T73 disabling an asset and failing to re-read cannot leave dependent story cards or held audio available',async()=>{
  const {state,model,calls}=await setup({api:async()=>({result:'APPLIED'}),refreshMemoryAndAssets:async()=>{throw Error('offline');}});
  state.route='assets';
  state.assets.push({...asset,asset_id:'dependent',display_text:'派生片段'});
  state.audioUrls.set('m',{url:'blob:synthetic'});
  await model.act({dataset:{action:'m41-usage',id:'i',op:'SUPPRESS'}});
  assert.doesNotMatch(model.records(),/派生片段/);
  assert.match(model.records(),/刷新|核实/);
  assert.equal(state.audioUrls.size,0);
  assert.ok(calls.includes('stopAudio'));
  assert.equal(state.messages[0].text,'合成回复');
});
test('T74 return from a hidden tab clears stale cached views before loading fresh management records',async()=>{
  const {state,model,app,events,calls}=await setup();
  state.route='assets';state.memoryRecap41=Date.now();state.memoryRefsPanel=reference;
  app.ownerDocument.visibilityState='hidden';await events.visibilitychange();
  assert.equal(state.memoryRefsPanel,null);
  assert.doesNotMatch(model.records(),/合成片段/);
  app.ownerDocument.visibilityState='visible';await events.visibilitychange();
  assert.ok(calls.includes('refresh'));
});
test('T74 foregrounding while a different operation is busy offers a retry instead of a stalled read',async()=>{
  const {state,model,app,events,calls}=await setup();
  state.route='assets';state.busy=true;
  app.ownerDocument.visibilityState='hidden';await events.visibilitychange();
  app.ownerDocument.visibilityState='visible';await events.visibilitychange();
  state.busy=false;
  assert.ok(!calls.includes('refresh'));
  assert.doesNotMatch(model.records(),/合成片段|正在核对/);
  assert.match(model.records(),/刷新/);
});
test('T73 deleting or replacing the selected reply retracts the open source, even if a separate copy of the fact remains',async()=>{
  const {model,state}=await setup();
  state.memoryRefsPanel=reference;
  assert.match(model.references(reference),/合成片段/);
  state.messages=[{...message,version:2}];
  assert.doesNotMatch(model.references(reference),/合成片段/);
  state.messages=[];
  assert.doesNotMatch(model.references(reference),/合成片段/);
});
test('T79 after a control changes focus falls back to a visible summary instead of a button in collapsed details',async()=>{
  const {model,app,focused,state}=await setup({api:async()=>({result:'APPLIED'})});
  state.route='assets';
  const summary={focus:()=>focused.push('summary')};
  const detail={open:false,querySelector:()=>summary};
  const hidden={dataset:{action:'m41-usage',id:'i',op:'SUPPRESS'},closest:()=>detail,focus:()=>focused.push('hidden')};
  app.querySelectorAll=()=>[hidden];
  await model.act(hidden);
  assert.deepEqual(focused,['summary']);
});
test('T77 control changes between paint and callback invalidate completion despite a matching stale DOM node',async t=>{
  const keys=['document','requestAnimationFrame','innerWidth','innerHeight','getComputedStyle'];
  const prior=Object.fromEntries(keys.map(k=>[k,global[k]]));
  t.after(()=>Object.assign(global,prior));
  const {model,app,calls}=await setup();
  const frames=[];
  const node={textContent:message.text,isConnected:true,getBoundingClientRect:()=>({top:10,bottom:20,left:10,right:30,width:20,height:10})};
  const bubble={dataset:{messageId:'m'},querySelector:()=>node,contains:v=>v===node};
  app.querySelectorAll=()=>[bubble];
  Object.assign(global,{requestAnimationFrame:cb=>frames.push(cb),document:{visibilityState:'visible',elementFromPoint:()=>node},
    innerWidth:400,innerHeight:800,getComputedStyle:()=>({visibility:'visible'})});
  model.presented(message,proof);
  frames.shift()();
  model.install({...pref,control_revision:5,read_paused:true});
  frames.shift()();
  assert.ok(!calls.some(route=>route.includes('memory-presentation')));
});

async function sendFixture(entry,mode){
  const {state,env,model,calls}=await setup();
  const code=read(entry);
  state.messages=[];
  const old=state.messages;
  const live=mode!=='failedReplay';
  const result=live?{status:'ACCEPTED',stream:{mode:'live',stream_url:'/stream'}}:
    {assistant_message:message,memory_presentation:proof,stream:{stream_url:'/stream'}};
  const images=[];
  const ctx=vm.createContext({...env,ensureConversation:async()=>state.conversation,featureReady:()=>true,imageDraft:()=>images,
    pendingMemoryCandidates:()=>[],primeMessageAudioContext(){},autosizeMessageInput(){},noteMemoryDecision(){},
    messageId:m=>m.message_id,prewarmLatestMessageAudio:()=>calls.push('audio'),unwrap:(r,k)=>r[k],
    memory41:{...model,presented:()=>calls.push('presented')},
    api:async route=>{
      if(route.endsWith('/messages'))return result;
      if(route.includes('messages?limit='))return {messages:[message]};
      if(route==='/messages/m'){
        if(mode==='historyFallback')throw Error('offline');
        if(mode==='switched'){state.token='other';state.messages=[];}
        return {message:mode==='invalid'?{...message,text:null}:message};
      }
      throw Error('unexpected request');
    },
    consumeSseStream:async(_,emit)=>{
      if(mode==='failedReplay')throw Error('network');
      if(mode==='failed')emit('message.failed',{});
      emit('message.completed',{message_id:'m',memory_presentation:proof});
    }
  });
  vm.runInContext(code.slice(code.indexOf('async function sendMessage(form)'),code.indexOf('async function resumeInteraction()')),ctx);
  await ctx.sendMessage({elements:{message:{value:'你好'}}});
  return {state,calls,old};
}
for(const entry of ['apps/web/app.js','development/.email-release/candidate/apps/web/app.js']){
  test(entry+' T72 delayed attachment reads after an account switch cannot repopulate the new image cache',async()=>{
    const {state,env,model}=await setup();
    let finish;
    const revoked=[];
    const body=read(entry).match(/async function hydrateContextImages\(\) \{[\s\S]*?\n\}/)[0];
    const context=vm.createContext({...env,memory41:model,apiImage:()=>new Promise(resolve=>{finish=resolve;}),
      URL:{revokeObjectURL:url=>revoked.push(url)}});
    state.messages=[{...message,attachments:[{asset_id:'image'}]}];
    state.deletedImageIds=new Set();
    vm.runInContext(body,context);
    const loading=context.hydrateContextImages();
    state.token='other';
    finish('blob:fixture');
    await loading;
    assert.equal(state.imageUrls.size,0);
    assert.deepEqual(revoked,['blob:fixture']);
  });
  test(entry+' T77 failed replay, failed stream or invalid final cannot attest presentation; current successful final can',async()=>{
    const good=await sendFixture(entry,'ok');
    assert.equal(good.calls.filter(x=>x==='presented').length,1);
    for(const mode of ['failedReplay','failed','invalid']){
      const f=await sendFixture(entry,mode);
      assert.ok(!f.calls.includes('presented'),mode);
    }
  });
  test(entry+' null or withdrawn message never falls back to stale text, media or source controls',async()=>{
    const {env,model}=await setup();
    const body=read(entry).match(/function messageMarkup\([^\n]+\{\r?\n[\s\S]*?\n\}/)[0];
    const context=vm.createContext({...env,memory41:model,messageId:m=>m.message_id,escapeHtml:String,replyTextMarkup:String,
      formatVoiceDuration:()=>'',prototypeIcon:()=>''});
    vm.runInContext(body,context);
    for(const flag of [{text:null},{deleted_at:'now'},{revoked_at:'now'},{source_invalidated:true}]){
      const html=context.messageMarkup({...message,content:'旧内容',...flag});
      assert.doesNotMatch(html,/旧内容|open-memory-refs|synthesize-message-audio|praise-message/);
    }
  });
}
test('email T77 history recovery and a role switch during final read cannot attest or prewarm the prior reply',async()=>{
  const entry='development/.email-release/candidate/apps/web/app.js';
  const replay=await sendFixture(entry,'historyFallback');
  assert.ok(!replay.calls.includes('presented'));
  const switched=await sendFixture(entry,'switched');
  assert.ok(!switched.calls.includes('audio'));
  assert.equal(switched.state.messages.length,0);
});
