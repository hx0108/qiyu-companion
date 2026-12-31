'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const {randomUUID}=require('node:crypto');
const vm=require('node:vm');
const {session}=require('./support/memory-v41-session');

// Real client controller and service handlers. Requests remain inside the
// development server's request emitter. No HTTP sockets, models or user data.
const read=name=>readFileSync(resolve(__dirname,'../../..',name),'utf8');
const panel=import('data:text/javascript;base64,'+Buffer.from(read('apps/web/memory-panel.js')).toString('base64'));
const entries=['apps/web/app.js','development/.email-release/candidate/apps/web/app.js'];
const route=c=>'conversations/'+c.conversation_id+'/messages';
const assets=async s=>(await s.api('relationship-assets?character_id='+s.role.character_id)).assets;
const usage=(row,action)=>({action,expected_version:row.version,expected_control_revision:row.control_revision});
const reference=r=>'messages/'+r.assistant_message.message_id+'/memory-references';

async function view(s,conversation,entry=entries[1]){
  const {createMemoryV41}=await panel;
  const state={route:'chat',character:s.role,conversation,messages:(await s.api(route(conversation))).messages,
    assets:[],timeline:[],candidates:[],memoryView41:Symbol()};
  const mutations=[];
  const env={state,characterId:()=>state.character.character_id,conversationId:()=>state.conversation.conversation_id,
    bearerToken:()=>'synthetic',uuid:randomUUID,setToast:value=>{state.toast=value;},setBusy:value=>{state.busy=value;},
    render(){},serverMessage:e=>e.message,app:{querySelector:()=>null,querySelectorAll:()=>[]},
    api:async(path,opts={})=>{
      const {status,data}=await s.request(path.slice(1),opts.body,opts.method,opts.idempotent);
      if(opts.method)mutations.push({path,body:opts.body,status});
      if(status>=400)throw Object.assign(Error(data.error.code),{status});
      return data;
    },
    refreshMemoryAndAssets:async()=>{
      await model.refresh();
      state.assets=await assets(s);
    }};
  const model=createMemoryV41(env);
  model.install(await s.preference());
  state.assets=await assets(s);
  const source=read(entry).match(/async function openMemoryReferences\([^\n]*\r?\n[\s\S]*?\r?\n\}/)?.[0];
  assert.ok(source);
  const open=vm.runInNewContext('('+source+')',{...env,memory41:model});
  return {state,model,open,mutations};
}

async function twoTopics(t,entry){
  const s=await session(t);
  await s.enroll(['Q2']);
  await s.send('我喜欢喝咖啡');
  await s.send('我喜欢游泳');
  const chat=await s.open();
  const early=await s.send('我喜欢喝什么？',chat);
  const last=await s.send('我喜欢什么运动？',chat);
  const ui=await view(s,chat,entry);
  const selected=early.assistant_message.message_id;
  await ui.open(selected);
  const reply=ui.state.memoryRefsPanel;
  assert.equal(reply?.message_id,selected);
  const html=ui.model.references(reply);
  assert.match(html,/咖啡/);
  assert.doesNotMatch(html,/游泳/);
  const action=html.match(/<button[^>]+data-correction="true"[^>]*>记错了<\/button>/u)?.[0];
  assert.ok(action);
  const dataset=Object.fromEntries(Array.from(action.matchAll(/data-(\w+)="([^"]+)"/gu),m=>[m[1],m[2]]));
  assert.equal(dataset.message,selected);
  const old=global.window;
  global.window={confirm:()=>true};
  t.after(()=>{if(old===undefined)delete global.window;else global.window=old;});
  return {s,ui,early,last,reply,button:{dataset}};
}

for(const entry of entries)test('T79/T74 '+entry+' earlier reply correction targets the rendered version and preserves the last topic',async t=>{
  const {s,ui,early,last,reply,button}=await twoTopics(t,entry);
  const [first]=reply.references;
  const latest=(await s.api(reference(last))).references[0];
  assert.notEqual(first.id,latest.id);
  await ui.model.act(button);
  assert.equal(ui.mutations.length,1);
  const {path,body,status}=ui.mutations[0];
  assert.equal(path,'/relationship-assets/'+first.id+'/usage');
  assert.equal(status,200);
  assert.deepEqual(body,{action:'SUPPRESS',expected_version:first.version,expected_control_revision:reply.control_revision,
    message_id:early.assistant_message.message_id,reply_version:early.assistant_message.version});
  assert.equal(ui.state.memoryRefsPanel,null);
  const rows=await assets(s);
  assert.equal(rows.find(r=>r.asset_id===first.id).usage_state,'SUPPRESSED');
  assert.equal(rows.find(r=>r.asset_id===latest.id).usage_state,'ACTIVE');
  for(const capable of [false,true]){
    assert.doesNotMatch(JSON.stringify(await s.readAs(reference(early),capable)),/咖啡/);
    assert.doesNotMatch(JSON.stringify(await s.readAs('memory-recall',capable)),/咖啡/);
  }
  await s.send('我喜欢什么运动？',await s.open());
  assert.match(s.sent().join(''),/游泳/);
  assert.doesNotMatch(JSON.stringify(s.context()),/咖啡/);
});

for(const change of ['removed','replaced','revoked'])test('T42/T79 a detached correction cannot act on a '+change+' reply',async t=>{
  const {s,ui,reply,button}=await twoTopics(t);
  const selected=ui.state.messages.find(m=>m.message_id===reply.message_id);
  if(change==='removed')ui.state.messages=ui.state.messages.filter(m=>m!==selected);
  if(change==='replaced')selected.version++;
  if(change==='revoked')selected.memory_revoked_at=new Date().toISOString();
  assert.doesNotMatch(ui.model.references(reply),/咖啡|记错了/);
  await ui.model.act(button);
  assert.equal(ui.mutations.length,0);
  assert.ok((await assets(s)).every(row=>row.usage_state==='ACTIVE'));
});

test('T42/T79 two views of the same source cannot commit a stale correction after a different device changes its use',async t=>{
  const {s,ui,reply,button}=await twoTopics(t);
  const target=ui.state.assets.find(r=>r.asset_id===reply.references[0].id);
  await s.api('relationship-assets/'+target.asset_id+'/usage',usage(target,'NO_PROMPT'));
  await ui.model.act(button);
  assert.equal(ui.mutations[0].status,409);
  assert.match(ui.state.toast,/已变化/);
  assert.equal(ui.state.memoryRefsPanel,null);
  assert.equal((await assets(s)).find(x=>x.asset_id===target.asset_id).usage_state,'NO_PROMPT');
});

test('T42 a network failure cannot report correction success, and a later role switch invalidates the original button',async t=>{
  const {s,ui,button}=await twoTopics(t);
  const request=s.request;
  s.request=async()=>{throw Object.assign(Error('offline'),{status:0});};
  try{await ui.model.act(button);}finally{s.request=request;}
  assert.match(ui.state.toast,/待核实/);
  assert.equal(ui.state.busy,false);
  ui.state.character=(await s.api('characters',{name:'切换后的角色'})).character;
  ui.state.conversation=await s.open(ui.state.character.character_id);
  await ui.model.act(button);
  assert.equal(ui.mutations.length,0);
  assert.ok((await assets(s)).every(row=>row.usage_state==='ACTIVE'));
});

async function lifecycle(t){
  const old=process.env.QIYU_CHARACTER_LIFECYCLE;
  process.env.QIYU_CHARACTER_LIFECYCLE='enabled';
  t.after(()=>{if(old===undefined)delete process.env.QIYU_CHARACTER_LIFECYCLE;else process.env.QIYU_CHARACTER_LIFECYCLE=old;});
  const s=await session(t);
  await s.enroll();
  const other=(await s.api('characters',{name:'另一位'})).character;
  await s.send('下次继续改简历第二段',await s.open(other.character_id));
  await s.send('下次继续改简历第一段');
  const [task]=await assets(s);
  const path='characters/'+s.role.character_id;
  const policy=s.store.memoryV41State.get(s.accountId);
  return {s,other,task,path,policy};
}

test('T72 archive closes the original opportunity only, late SSE cannot write and a replacement slot cannot inherit it',async t=>{
  const {s,other,task,path,policy}=await lifecycle(t);
  const pending=await s.send('我喜欢喝咖啡',s.first,true);
  const before=s.requests.length;
  const archive=()=>s.api(path+'/archive',{expected_version:s.role.version},'POST','archive-once');
  const a=await archive();
  assert.equal(a.character.status,'ARCHIVED');
  const [snapshot]=await assets(s);
  assert.equal(snapshot.task_state,'OPEN');
  assert.equal(snapshot.opportunity_state,'CLOSED');
  assert.ok(!snapshot.allowed_actions.includes('RESCHEDULE'));
  await archive();
  assert.equal(policy.continuations.get(task.asset_id).opportunity,'CLOSED');
  assert.equal(policy.continuations.get(task.asset_id).revision,task.continuation_revision+1);
  assert.equal([...policy.continuations.values()].find(v=>v.character_id===other.character_id).opportunity,'WAITING');
  const replacement=(await s.api('characters',{name:'新角色'})).character;
  assert.notEqual(replacement.character_id,s.role.character_id);
  const restored=await s.api(path+'/restore',{expected_version:a.character.version});
  assert.equal(restored.character.character_id,s.role.character_id);
  assert.equal((await s.request(pending.stream.stream_url)).status,409);
  assert.equal(s.requests.length,before);
  assert.doesNotMatch(JSON.stringify(await assets(s)),/咖啡/);
  assert.equal((await s.send('我回来啦',await s.open(replacement.character_id))).memory_presentation,undefined);
  assert.doesNotMatch(JSON.stringify(s.context()),/第一段|第二段|咖啡/);
  assert.equal((await s.send('我回来啦',await s.open())).memory_presentation,undefined);
  const b=await s.send('我回来啦',await s.open(other.character_id));
  assert.match(b.assistant_message.text,/第二段/);
  assert.ok(b.memory_presentation);
});

test('T72/T51 restored role never replays an old promise, but a fresh matching agreement gets one new opportunity',async t=>{
  const {s,path,task}=await lifecycle(t);
  const a=await s.api(path+'/archive',{expected_version:s.role.version});
  await s.api(path+'/restore',{expected_version:a.character.version});
  const chat=await s.open();
  assert.equal((await s.send('我回来啦',chat)).memory_presentation,undefined);
  await s.send('下次继续改简历第一段',chat);
  const [active]=await assets(s);
  assert.notEqual(active.asset_id,task.asset_id);
  assert.equal(active.opportunity_state,'WAITING');
  const first=await s.send('我回来啦',await s.open());
  assert.ok(first.memory_presentation);
  assert.match(first.assistant_message.text,/第一段/);
  assert.equal((await s.send('我回来啦',await s.open())).memory_presentation,undefined);
});

test('T72 a stale role-version snapshot cannot advertise a schedulable opportunity or prevent a fresh promise',async t=>{
  const {s,task}=await lifecycle(t);
  // Historical snapshots predating cancellation can still say WAITING.
  s.store.characters.get(s.role.character_id).version+=2;
  const [old]=await assets(s);
  assert.equal(old.opportunity_state,'CLOSED');
  assert.ok(!old.allowed_actions.includes('RESCHEDULE'));
  await s.send('下次继续改简历第一段',await s.open());
  assert.notEqual((await assets(s))[0].asset_id,task.asset_id);
  assert.ok((await s.send('我回来啦',await s.open())).memory_presentation);
});

test('T72/T77 a version change between reserve and binding stops the local output',async t=>{
  const {s}=await lifecycle(t);
  const {reservePrompt,bindPrompt}=require('../src/domain/memory-v41-interactions');
  const conversation=await s.open(),account=s.store.account(s.accountId);
  const prompt=reservePrompt(s.store,account,conversation,'我回来啦',{character:s.role,confirmed_assets:[]});
  assert.ok(prompt);
  s.store.characters.get(s.role.character_id).version+=2;
  assert.throws(()=>bindPrompt(s.store,account,prompt,{message_id:randomUUID(),text:prompt.reply.reply_text,version:1}),
    {status:409,code:'MEMORY_CONTEXT_CHANGED'});
  assert.equal(prompt.attempt.message_id,undefined);
});

test('T72 a closed promise with an explicit no-prompt restriction cannot be renewed across a role generation',async t=>{
  const {s,path,task}=await lifecycle(t);
  await s.api('relationship-assets/'+task.asset_id+'/usage',usage(task,'NO_PROMPT'));
  const a=await s.api(path+'/archive',{expected_version:s.role.version});
  await s.api(path+'/restore',{expected_version:a.character.version});
  await s.send('下次继续改简历第一段',await s.open());
  assert.deepEqual((await assets(s)).map(x=>[x.asset_id,x.usage_state]),[[task.asset_id,'NO_PROMPT']]);
  assert.equal((await s.send('我回来啦',await s.open())).memory_presentation,undefined);
});

for(const presented of [false,true])test('T72/T77 archive does not overwrite the terminal evidence of '+(presented?'a rendered':'an unacknowledged')+' question',async t=>{
  const {s,path,task,policy}=await lifecycle(t);
  const reply=await s.send('我回来啦',await s.open());
  assert.ok(reply.memory_presentation);
  if(presented)await s.api('messages/'+reply.assistant_message.message_id+'/memory-presentation',reply.memory_presentation);
  const expected=presented?'PRESENTED':'UNKNOWN';
  const revision=policy.continuations.get(task.asset_id).revision;
  const archive=await s.api(path+'/archive',{expected_version:s.role.version});
  await s.api(path+'/restore',{expected_version:archive.character.version});
  const row=(await assets(s))[0];
  assert.deepEqual([row.opportunity_state,row.continuation_revision],[expected,revision]);
  assert.equal((await s.send('我回来啦',await s.open())).memory_presentation,undefined);
});

test('T38 repeated sync and SSE message acceptance produce one effective change per source, never from interrupted acceptance',async t=>{
  const s=await session(t);
  await s.enroll();
  for(const stream of [false,true]){
    const c=await s.open();
    const input={content:{text:stream?'我喜欢游泳':'我喜欢喝咖啡'},stream};
    const send=()=>s.api(route(c),input,'POST','same-key-'+stream);
    const accepted=await send();
    if(stream){
      assert.equal((await assets(s)).length,1);
      assert.match(await s.api(accepted.stream.stream_url),/message.completed/);
      assert.equal((await s.request(accepted.stream.stream_url)).status,409);
    }
    const duplicate=await send();
    assert.equal(accepted.user_message.message_id,duplicate.user_message.message_id);
    assert.equal((await assets(s)).filter(r=>r.automatic_source_message_id===accepted.user_message.message_id).length,1);
  }
  const pending=await s.send('我喜欢远足',s.first,true);
  const p=await s.preference();
  await s.preference({enabled:true,expected_version:p.version,read_paused:true});
  assert.equal((await s.request(pending.stream.stream_url)).status,409);
  assert.equal(s.requests.length,2);
  assert.equal((await assets(s)).length,2);
});

test('T51/T53 an unrelated opening keeps the task, explicit continuation in the same chat closes just its opportunity',async t=>{
  const s=await session(t);
  await s.enroll();
  await s.send('下次继续改简历第一段');
  const c=await s.open();
  for(const text of ['今天晚饭吃什么？','今天有点难过，想聊聊天']){
    const response=await s.send(text,c);
    assert.equal(response.memory_presentation,undefined);
    assert.doesNotMatch(JSON.stringify(s.context()),/简历第一段/);
    assert.equal((await assets(s))[0].opportunity_state,'WAITING');
  }
  const explicit=await s.send('继续改简历第一段',c);
  assert.equal(explicit.memory_presentation,undefined);
  assert.match(s.sent().join(''),/第一段/);
  const [row]=await assets(s);
  assert.deepEqual([row.task_state,row.opportunity_state],['OPEN','CLOSED']);
  assert.equal((await s.send('我回来啦',await s.open())).memory_presentation,undefined);
});

test('T54/T56/T77 SSE replay and a new chat do not retry a question with unknown presentation or close the task',async t=>{
  const s=await session(t);
  await s.enroll();
  await s.send('下次继续改简历第一段');
  const accepted=await s.send('我回来啦',await s.open(),true);
  const wire=await s.api(accepted.stream.stream_url);
  assert.match(wire,/接着改简历的第一段/);
  assert.match(wire,/memory_presentation/);
  assert.equal((await s.request(accepted.stream.stream_url)).status,409);
  for(let n=0;n<2;n++){
    const later=await s.send('我回来啦',await s.open());
    assert.equal(later.memory_presentation,undefined);
    assert.doesNotMatch(later.assistant_message.text,/第一段/);
  }
  const [row]=await assets(s);
  assert.deepEqual([row.task_state,row.opportunity_state],['OPEN','UNKNOWN']);
  assert.equal(s.store.memoryV41State.get(s.accountId).attempts.size,1);
});

test('T55 cancellation and two retries preserve a separate, verifiable chat memory',async t=>{
  const s=await session(t,{reply:()=> '第一段可以改为“负责需求梳理”。'});
  await s.enroll();
  await s.send('帮我改一下简历第一段');
  await s.send('下次继续改简历第一段');
  const rows=await assets(s);
  const moment=rows.find(r=>r.category==='Q5'),task=rows.find(r=>r.category==='Q7');
  assert.ok(moment&&task);
  const url='relationship-assets/'+task.asset_id+'/continuation-actions';
  const body={...usage(task,'CANCEL'),expected_continuation_revision:task.continuation_revision};
  const cancel=()=>s.api(url,body,'POST','device-one');
  const result=await cancel();
  assert.equal(result.task_state,'CANCELLED');
  assert.deepEqual(await cancel(),result);
  assert.equal((await s.request(url,body,'POST','device-two')).status,409);
  assert.equal((await s.send('我回来啦',await s.open())).memory_presentation,undefined);
  const current=(await assets(s)).find(r=>r.asset_id===moment.asset_id);
  assert.deepEqual([current.version,current.usage_state],[moment.version,'ACTIVE']);
  await s.send('我们上次一起改了什么？',await s.open());
  assert.match(s.sent().join(''),/简历第一段/);
});

test('T80 an on-demand recap re-reads real chat moments and removes a suppressed source until nothing eligible remains',async t=>{
  const s=await session(t,{reply:()=> '第一段可以改为“负责需求梳理”。'});
  await s.enroll();
  await s.send('帮我改一下简历第一段');
  await s.send('我们把周五晚上叫放空时间');
  const {state,model}=await view(s,s.first);
  state.route='assets';
  const toggle=()=>model.act({dataset:{action:'m41-recap'}});
  const story=()=>model.records().split('七天内记录的共同经历')[1]?.split('</section>')[0];
  assert.equal(story(),undefined);
  await toggle();
  assert.match(story(),/简历第一段/);
  assert.match(story(),/放空时间/);
  for(const text of ['简历第一段','放空时间']){
    await toggle();
    const source=(await assets(s)).find(row=>row.display_text.includes(text));
    await s.api('relationship-assets/'+source.asset_id+'/usage',usage(source,'SUPPRESS'));
    await toggle();
    assert.ok(!story().includes(text));
  }
  assert.match(story(),/暂无可回顾的内容/);
});

function emailHome(t,s){
  const {Readable,PassThrough}=require('node:stream');
  const {createApp}=require('../src/app');
  // Use the same local records with only a synthetic session and a feature
  // consent reader. Fail on any attempt to access other persistent state.
  const store=Object.assign(Object.create(s.store),{memoryV41Loaded:true,client:{async query(sql,params){
    assert.match(sql,/^SELECT .* FROM companion_feature_access WHERE account_id=/);
    assert.deepEqual(params,[s.accountId]);
    return {rows:[]};
  }}});
  const server=createApp({store,publicProfile:'email-companion',summaryEnabled:false,mediaStore:{},imageStore:{},
    publicRequestPolicy:({method,pathname})=>method==='GET'&&pathname==='/api/v1/home-bootstrap',
    emailSessionReader:{resolveSession:value=>value==='synthetic-session'?{account_id:s.accountId,has_trial_access:false}:null}});
  t.after(()=>server.emit('close'));
  return capable=>new Promise((resolve,reject)=>{
    const req=Object.assign(Readable.from([]),{method:'GET',url:'/api/v1/home-bootstrap?character_id='+s.role.character_id,
      headers:{authorization:'Bearer synthetic-session',...(capable?{'x-memory-scope':'v4.1'}:{})}});
    const res=new PassThrough();
    let body='';
    res.writeHead=status=>{res.statusCode=status;};
    res.on('data',chunk=>{body+=chunk;});
    res.on('end',()=>{
      try{
        const result=JSON.parse(body);
        assert.equal(res.statusCode,200,result?.error?.code);
        resolve(result);
      }catch(err){reject(err);}
    });
    server.emit('request',req,res);
  });
}

test('T74 email bootstrap, timeline, recall, history and management export apply different visibility rules on both clients',async t=>{
  const s=await session(t);
  const p=await s.enroll(['Q2']);
  await s.send('我喜欢喝咖啡');
  const home=emailHome(t,s);
  const preview=data=>JSON.stringify([data.assets,data.timeline]);
  assert.match(preview(await home(true)),/咖啡/);
  const old=await home(false);
  assert.doesNotMatch(preview(old),/咖啡/);
  assert.equal(old.memory_preference,undefined);
  const paused=await s.preference({enabled:true,read_paused:true,expected_version:p.version});
  async function checkRestricted(state){
    for(const capable of [false,true]){
      const result=await home(capable);
      assert.doesNotMatch(preview(result),/咖啡/);
      assert.ok(result.messages.some(m=>m.actor==='USER'&&m.text==='我喜欢喝咖啡'));
      for(const name of ['timeline','memory-recall']){
        assert.doesNotMatch(JSON.stringify(await s.readAs(name,capable)),/咖啡/);
      }
    }
    const data=(await s.api('data-exports/relationship-profile')).export;
    assert.equal(data.relationship_assets[0].usage_state,state);
    assert.doesNotMatch(JSON.stringify(data),/scope_token|evidence|fact_key|attempts/);
  }
  await checkRestricted('PAUSED');
  await s.preference({enabled:true,read_paused:false,expected_version:paused.version});
  const [row]=await assets(s);
  await s.api('relationship-assets/'+row.asset_id+'/usage',usage(row,'SUPPRESS'));
  await checkRestricted('SUPPRESSED');
});

test('T38/T56/T76 native interruption, revocation and reconnection preserve a pending Q7 without exposing it',{timeout:10000},async t=>{
  const s=await session(t);
  const p=await s.enroll();
  await s.send('下次继续改简历第一段');
  const [task]=await assets(s);
  const {Readable,PassThrough}=require('node:stream');
  const {createApp}=require('../src/app');
  const handshakes=[];
  let uploads=0;
  const server=createApp({store:s.store,summaryEnabled:false,trialAuthEnabled:true,
    trialAuth:{resolveAccessToken:async token=>token==='local-only'?s.accountId:null},
    realtimeCallEnabled:true,textModerator:async()=>({decision:'PASS'}),
    realtimeProvider:{model:'synthetic',async createSession(input){
      handshakes.push(input);
      return {sendAudio:async()=>{uploads++;},close(){}};
    }}});
  t.after(()=>server.emit('close'));
  async function call(url,body){
    const req=Object.assign(Readable.from(body?[Buffer.from(JSON.stringify(body))]:[]),{
      url,method:body?'POST':'GET',headers:{authorization:'Bearer local-only','x-memory-scope':'v4.1',
        'content-type':'application/json','idempotency-key':randomUUID()}});
    const res=new PassThrough();
    res.writeHead=status=>{res.statusCode=status;};
    server.emit('request',req,res);
    if(url.endsWith('/stream'))return res;
    let wire='';
    for await(const chunk of res)wire+=chunk;
    return {status:res.statusCode,data:JSON.parse(wire)};
  }
  const connect=async()=>{
    const c=await s.open();
    const created=await call('/api/v1/conversations/'+c.conversation_id+'/realtime-calls',{});
    assert.equal(created.status,201,created.data.error?.code);
    const stream=await call(created.data.stream_url);
    const iterator=stream[Symbol.asyncIterator]();
    let wire='';
    const until=async name=>{
      while(!wire.includes('event: realtime.'+name)){
        const {done,value}=await iterator.next();
        assert.ok(!done,'stream ended before '+name);
        wire+=value;
      }
      return wire;
    };
    await until('ready');
    const input=handshakes.at(-1);
    assert.doesNotMatch(JSON.stringify([input.instructions,input.speakingStyle,input.context]),/简历|第一段/);
    const base='/api/v1/realtime-calls/'+created.data.session_id;
    return {until,emit:input.onEvent,upload:()=>call(base+'/audio',{sequence:0,audio_base64:Buffer.alloc(3200).toString('base64')}),
      end:()=>call(base+'/end',{})};
  };
  const first=await connect();
  first.emit({type:'speech-start',questionId:'one'});
  first.emit({type:'transcript',questionId:'one',role:'user',text:'我喜欢喝咖啡',final:false});
  first.emit({type:'speech-start',questionId:'two'});
  await first.until('interrupt');
  await s.preference({enabled:true,read_paused:true,expected_version:p.version});
  assert.equal((await first.upload()).status,409);
  assert.match(await first.until('closed'),/REALTIME_CONTEXT_CHANGED/);
  assert.equal(uploads,0);
  const resumed=await connect();
  assert.equal((await resumed.upload()).status,200);
  assert.equal(uploads,1);
  await resumed.end();
  await resumed.until('closed');
  const rows=await assets(s);
  assert.deepEqual(rows.map(r=>[r.asset_id,r.task_state,r.opportunity_state,r.continuation_revision]),
    [[task.asset_id,'OPEN','WAITING',task.continuation_revision]]);
  assert.equal(s.store.memoryV41State.get(s.accountId).attempts.size,0);
});
