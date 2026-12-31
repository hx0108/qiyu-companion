'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createRoleGenerator, rehearse, propose, catalog } = require('../src/role-creation/content');
const { VERIFY_OUTBOUND, SENT_MEMORY_REFS } = require('../src/domain/memory-reference-service');

const grant = Symbol.for('qiyu.role-creation.kimi-granted');
const kimi = 'kimi-k3', qwen = 'qwen3.8-flash';
const env = { QWEN_API_KEY:'offline-fictional', QWEN_BASE_URL:'https://invalid.example', QWEN_MODEL:'invalid' };
const active = { dialogueModel:kimi };
const pack = { role_style:{tone:'gentle'}, [grant]:true, memory_refs:[] };
const usage = {prompt_tokens:41, completion_tokens:8, total_tokens:49};
const companion = {schema_version:'companion_reply.v1',reply_text:'好巧。',style_tags:[],emotion:'calm',
  speech:{eligible:false,style:null},image_suggestion:{eligible:false,scene_code:null},
  world_state_patch_candidate:null,reality_action_candidate:null};
const preview = {schema:'reply-preview.v1',lines:['好巧。']};
const completion = (model,output=companion)=>({model,id:'test-ref',usage,
  choices:[{finish_reason:'stop',message:{content:JSON.stringify(output)}}]});
const chunk = {model:kimi,id:'test-ref',choices:[{delta:{content:'好巧。'}}]};
const stop = {model:kimi,id:'test-ref',choices:[{delta:{},finish_reason:'stop'}]};
const tail = [stop,{choices:[],usage},'[DONE]'];
const stream = frames=>new Response(frames.map(x=>'data: '+(typeof x==='string'?x:JSON.stringify(x))+'\n\n').join(''),
  {headers:{'content-type':'text/event-stream'}});
function fixture(respond,config=active) {
  const sent=[];
  const fetchImpl=async(url,init)=>{
    const body=JSON.parse(init.body);
    sent.push({url,body,redirect:init.redirect});
    return respond(body);
  };
  return { sent, fetchImpl, get formal(){
    return require('../src/providers/email-reply-providers').emailReplyProviders(env,config,{fetchImpl});
  }};
}

test('邮箱 V3 试聊与同句预览走 Kimi，创作走 Qwen，回执记录实际模型和审核顺序',async()=>{
  const {sent,fetchImpl}=fixture(body=>Response.json(completion(body.model,body.model===kimi?preview:{})));
  const generate=createRoleGenerator({bailianKey:env.QWEN_API_KEY,fetchImpl,...active});
  const order=[];
  const deps={generate,fields:catalog({demo:true})[0].fields,
    moderate:async ({direction})=>{order.push(direction);return {decision:'PASS'};},
    onUsage:async e=>{if(e.kind==='model')order.push(e.modelVersion);}};
  assert.equal((await rehearse({...deps,text:'你也在？'})).reply,preview.lines[0]);
  await propose({...deps,kind:'tune',instruction:'更温柔',sample:'你也在？'});
  assert.deepEqual(order,['INPUT',kimi,'OUTPUT','INPUT',kimi,'OUTPUT']);
  const setting=await generate({system:'role-patch.v1',text:'{}'});
  assert.equal(setting.modelVersion,qwen);
  assert.deepEqual(sent.map(s=>s.body.model),[kimi,kimi,qwen]);
  assert.equal(sent.at(-1).body.max_tokens,2048);
  assert.ok(sent.every(s=>s.redirect==='error'));
});

test('自由微调附上最后一句时使用已绑定的回复模型，旧角色与无原句创作仍用 Qwen',async()=>{
  const patch={schema:'role-patch.v1',changes:[{field:'tone',op:'set',value:'gentle'}],unresolved:[],preview:'好巧。'};
  const {sent,fetchImpl}=fixture(body=>Response.json(completion(body.model,patch)));
  const generate=createRoleGenerator({bailianKey:env.QWEN_API_KEY,fetchImpl,...active});
  const deps={generate,fields:{...catalog({demo:true})[0].fields,tone:'default'},kind:'tune',
    instruction:'这次说话更温柔些',moderate:async()=>({decision:'PASS'})};
  const sample='这是合成的上一句';
  await propose({...deps,sample});
  await propose({...deps,sample,generate:input=>generate({...input,legacyDialogue:true})});
  await propose(deps);
  assert.deepEqual(sent.map(s=>s.body.model),[kimi,qwen,qwen]);
  assert.deepEqual(sent.map(s=>s.body.messages.some(m=>m.content.includes(sample))),[true,true,false]);
});

test('超限请求和撤权先于模型调用，创作与试聊不得接受另一模型的回执',async()=>{
  const {formal,sent,fetchImpl}=fixture(body=>Response.json(completion(body.model===kimi?qwen:kimi,preview)));
  await assert.rejects(formal.replyGenerator('字'.repeat(96*1024),pack),{code:'CHAT_DATA_SCOPE'});
  const stale={...pack,[VERIFY_OUTBOUND]:async()=>{throw Object.assign(Error(),{code:'MEMORY_CONTEXT_CHANGED'});}};
  await assert.rejects(formal.replyGenerator('已撤回',stale),{code:'MEMORY_CONTEXT_CHANGED'});
  await assert.rejects(formal.streamingReplyGenerator.generateStream('已撤回',stale,()=>true),{code:'MEMORY_CONTEXT_CHANGED'});
  assert.equal(sent.length,0);
  const generate=createRoleGenerator({bailianKey:env.QWEN_API_KEY,fetchImpl,...active});
  await assert.rejects(generate({system:'role-patch.v1',text:'{}'}),{code:'ROLE_RESPONSE_UNVERIFIED'});
  await assert.rejects(generate({system:'reply-preview.v1',dialogue:true,
    text:JSON.stringify({fields:{},history:[],user_text:'你也在？'})}),{code:'ROLE_RESPONSE_UNVERIFIED'});
  assert.deepEqual(sent.map(s=>s.body.model),[qwen,kimi]);
});

test('配置关闭和普通旧角色维持 Qwen，授权状态与路由不一致时拒绝发送',async()=>{
  for(const cfg of [null,{},active]){
    const {formal,sent}=fixture(b=>Response.json(completion(b.model)),cfg);
    assert.equal((await formal.replyGenerator('你好',{})).model_version,qwen);
    // A tuned legacy character has style metadata but no Kimi dispatch grant.
    for(const context of [{role_style:{}},{role_style:{},[grant]:false}]){
      assert.equal((await formal.replyGenerator('你好',context)).model_version,qwen);
    }
    const n=sent.length;
    for(const denied of cfg?.dialogueModel?
      [{role_style:{},[grant]:'true'},{[grant]:true},{...pack,interaction_journal:{}},{...pack,context_images:[{}]}]:[pack]){
      await assert.rejects(formal.replyGenerator('消息',denied),{code:'CHAT_DATA_SCOPE'});
      await assert.rejects(formal.streamingReplyGenerator.generateStream('消息',denied,()=>true),{code:'CHAT_DATA_SCOPE'});
    }
    assert.equal(sent.length,n);
  }
  assert.throws(()=>fixture(()=>assert.fail(),{dialogueModel:'oops'}).formal);
  assert.throws(()=>createRoleGenerator({bailianKey:env.QWEN_API_KEY,dialogueModel:'oops'}));
});

const qwenPack={role_style:{tone:'gentle'},memory_refs:[]};
require('../src/role-creation/chat-policy').mark(qwenPack,{strict:true,kimi:false});

const exchange=(user,assistant)=>[{role:'user',content:user},{role:'assistant',content:assistant}];
const asRecent=items=>items.map(({role,content})=>({actor:role.toUpperCase(),text:content}));
const asIntro=items=>({carried:true,items:items.map(({role,content})=>({speaker:role,text:content}))});
const oldTopic=exchange('被退稿后，桌上那支蓝钢笔看着真刺眼。先听我讲完。','蓝钢笔还是签约时买的。');
const shift='先把这事放一边。渡口的小船说只收邮票。你猜为什么？';
const newTopic=exchange(shift,'船长想集邮？');
const fix='哎，看岔了，只收笑话。你讲个笑话吧，只讲那句。';
const afterFix=exchange(fix,'船长，不好笑能游过去吗？');
const more='现在让那条船自己说句台词。';
const oldWords=/退稿|蓝钢笔|签约/;
const wire=()=>fixture(b=>b.stream?stream([chunk,...tail].map(x=>x.model?{...x,model:qwen}:x)):
  Response.json(completion(qwen,b.messages[0].content.includes('reply-preview.v1')?preview:companion)),{enabled:true});

test('Qwen 试聊外发从用户搁置处起算，换题、改口和继续玩笑时都隔离旧经历，不改审核与原记录',async()=>{
  const {sent,fetchImpl}=wire();
  const generate=createRoleGenerator({bailianKey:env.QWEN_API_KEY,verifyQwen:true,fetchImpl});
  const fields={...catalog({demo:true})[0].fields,tone:'funny',actions:true};
  const history=oldTopic.slice(),order=[];
  const moderate=async ({text,direction})=>{
    if(direction==='INPUT')assert.deepEqual(JSON.parse(text).history,history);
    order.push(direction);
    return {decision:'PASS'};
  };
  for(const [text,next] of [[shift,newTopic],[fix,afterFix],[more,[]]]){
    const before=structuredClone(history);
    await rehearse({fields,generate,text,history,moderate});
    assert.deepEqual(history,before);
    const {messages}=sent.at(-1).body;
    assert.doesNotMatch(JSON.stringify(messages),oldWords);
    assert.match(messages[0].content,/搁下.*动作/);
    assert.ok(messages.at(-1).content.endsWith(text));
    if(text!==shift)assert.match(JSON.stringify(messages),/渡口/);
    history.push(...next);
  }
  assert.deepEqual(order,['INPUT','OUTPUT','INPUT','OUTPUT','INPUT','OUTPUT']);
  assert.equal(sent.length,3);
});

test('Qwen 正式同步和流式共用临时窗口，隔离带入、摘录、摘要及召回，重开才恢复原可见上下文与引用',async()=>{
  const {formal,sent}=wire();
  const asset={display_text:'用户退稿',asset_id:'a',version:2};
  const context={...qwenPack,role_style:{tone:'funny',actions:true},user_preferences:{taboos:['不催进度']},
    confirmed_assets:[asset],automatic_assets:[{...asset,asset_id:'b'}],active_life_events:[{event_id:'e',title:'退稿'}],
    memory_refs:[{kind:'ASSET',id:'a',version:2},{kind:'ASSET',id:'b',version:2},{kind:'LIFE_EVENT',id:'e',version:1}],
    unsummarized_context:asRecent(oldTopic),conversation_summary:{text:'蓝钢笔'},shared_sources:[{text:'退稿'}],
    role_intro:asIntro(oldTopic),recent_context:asRecent([...oldTopic,...newTopic,...afterFix])};
  const before=structuredClone(context);
  let verified=0;
  const guarded={...context,[VERIFY_OUTBOUND]:async()=>{verified++;}};
  for(const send of [formal.replyGenerator,(text,pack)=>formal.streamingReplyGenerator.generateStream(text,pack,()=>true)]){
    const result=await send(more,guarded);
    const {messages}=sent.at(-1).body;
    assert.doesNotMatch(JSON.stringify(messages),oldWords);
    assert.deepEqual(messages.slice(1),[...newTopic,...afterFix,{role:'user',content:more}]);
    assert.match(messages[0].content,/不催进度/);
    assert.match(messages[0].content,/搁下.*动作/);
    assert.deepEqual(result[SENT_MEMORY_REFS],[]);
    assert.equal(result.promptVersion,'conversation-persona.v9.1.3');
    for(const prompt of ['我们还是聊聊刚才那件事吧。','之前那件事该怎么办？帮我想想。']){
      const resumed=await send(prompt,guarded);
      assert.deepEqual(resumed[SENT_MEMORY_REFS],context.memory_refs);
      assert.match(JSON.stringify(sent.at(-1).body.messages),oldWords);
      assert.doesNotMatch(sent.at(-1).body.messages[0].content,/搁下/);
    }
  }
  assert.equal(verified,6);
  assert.equal(sent.length,6);
  assert.deepEqual(structuredClone(context),before);
});

test('换题在带入轮或只剩用户消息时仍生效，不把引语、否定和助手当作重开，不改变旧角色',async()=>{
  const {formal,sent}=wire();
  const shifted=exchange('这事暂时搁置吧。渡口的小船在招人。','招什么人呀？');
  const ask='她说“还是聊聊刚才那件事”。我没打算聊，给渡口写条标语吧。';
  for(const source of [
    {role_intro:asIntro([...oldTopic,...shifted]),recent_context:asRecent(exchange('我先猜猜。','我们还是聊聊刚才那件事吧。'))},
    {role_intro:asIntro(oldTopic),recent_context:asRecent([shifted[0]])}
  ]){
    for(const text of [ask,'不要说回刚才那件事。帮我想个渡口的笑话。']){
      await formal.replyGenerator(text,{...qwenPack,...source});
      const body=JSON.stringify(sent.at(-1).body.messages);
      assert.doesNotMatch(body,oldWords);
      assert.match(body,/小船在招人/);
    }
  }
  for(const role_style of [undefined,{tone:'gentle'}]){
    const legacy=await formal.replyGenerator(fix,{role_style,recent_context:asRecent([...oldTopic,...newTopic])});
    assert.match(JSON.stringify(sent.at(-1).body.messages),oldWords);
    if(role_style){
      assert.equal(legacy.promptVersion,'conversation-persona.v9.1.1');
      assert.match(sent.at(-1).body.messages[0].content,/尤其别用作笑料。对方主动重提才接。/);
    }
  }
});
test('生产模式下新角色确认通义版本、用量与终止，错误身份或超时不重发，旧角色保留原请求',async()=>{
  const {formal,sent}=fixture(b=>b.stream?stream([chunk,...tail]):Response.json(completion(kimi)),{enabled:true});
  await assert.rejects(formal.replyGenerator('新角色',qwenPack),{code:'ROLE_RESPONSE_UNVERIFIED'});
  await assert.rejects(formal.streamingReplyGenerator.generateStream('新角色',qwenPack,()=>assert.fail()));
  assert.equal(sent.length,2);
  for(const {body} of sent){
    assert.equal(body.model,qwen);
    assert.equal(body.max_tokens,384);
    assert.equal(body.enable_thinking,false);
    assert.equal(body.preserve_thinking,false);
    assert.ok(!body.max_completion_tokens);
  }
  const valid=fixture(b=>b.stream?stream([chunk,...tail].map(x=>x.model?{...x,model:qwen}:x)):Response.json(completion(qwen)),{enabled:true});
  assert.equal((await valid.formal.replyGenerator('新角色',qwenPack)).model_version,qwen);
  assert.equal((await valid.formal.streamingReplyGenerator.generateStream('新角色',qwenPack,()=>true)).provider,'qwen');
  await valid.formal.replyGenerator('老角色',{role_style:{}});
  assert.ok(!valid.sent.at(-1).body.max_tokens);
  const unavailable=fixture(()=>new Response(null,{status:503}),{enabled:true});
  await assert.rejects(unavailable.formal.replyGenerator('新角色',qwenPack));
  assert.equal(unavailable.sent.length,1);
});
test('正式通义同步及流式有独立的十秒渠道截止，禁止超时重试或接收迟到的首段',async t=>{
  const deadlines=[];
  t.mock.method(AbortSignal,'timeout',ms=>{
    deadlines.push(ms);
    return AbortSignal.abort(new DOMException('模拟超时','TimeoutError'));
  });
  const {formal,sent}=fixture(body=>body.stream?stream([chunk,...tail]):Response.json(completion(body.model)));
  await assert.rejects(formal.replyGenerator('同步',qwenPack),{code:'ROLE_RESPONSE_UNVERIFIED',retryable:false});
  await assert.rejects(formal.streamingReplyGenerator.generateStream('流式',qwenPack,()=>assert.fail()),{code:'ROLE_RESPONSE_UNVERIFIED',retryable:false});
  assert.deepEqual(deadlines,[10000,10000]);
  assert.equal(sent.length,0);
  assert.equal((await formal.replyGenerator('原有角色',{})).provider,'qwen');
  assert.equal(sent.length,1);
  assert.equal(deadlines.length,2);
});
test('正式流式的上游开始后卡住，原请求中断且不发送第二次',async t=>{
  const stop=new AbortController();
  t.mock.method(AbortSignal,'timeout',()=>stop.signal);
  let calls=0;
  const {formal}=fixture(()=>{
    calls++;
    const body=new ReadableStream({start(controller){
      controller.enqueue(new TextEncoder().encode('data: '+JSON.stringify({...chunk,model:qwen})+'\n\n'));
    }});
    return new Response(body,{headers:{'content-type':'text/event-stream'}});
  });
  const seen=[];
  const pending=formal.streamingReplyGenerator.generateStream('超时',qwenPack,s=>{seen.push(s);stop.abort();return true;});
  assert.equal(stop.signal.aborted,false);
  await assert.rejects(pending,{code:'ROLE_RESPONSE_UNVERIFIED',retryable:false});
  assert.deepEqual(seen,['好巧。']);
  assert.equal(calls,1);
});
test('邮箱 V9.1 正式同步和流式保持记忆边界，使用同一北京模型和采样约束',async()=>{
  const {formal,sent}=fixture(b=>b.stream?stream([chunk,...tail]):Response.json(completion(kimi)));
  let checked=0;
  const context={...pack,[VERIFY_OUTBOUND]:async()=>{checked++;}};
  const fragments=[];
  for(const result of [await formal.replyGenerator('在吗',context),
    await formal.streamingReplyGenerator.generateStream('在吗',context,value=>fragments.push(value))]){
    assert.equal(result.provider,'kimi');
    assert.equal(result.model_version,kimi);
    assert.equal(result.promptVersion,'conversation-persona.v9.1.3');
    assert.deepEqual(result[SENT_MEMORY_REFS],[]);
    assert.deepEqual(result.usage,usage);
    assert.equal(result.reply_text,'好巧。');
    assert.equal(result.ai_generated,true);
    assert.match(result.disclaimer,/Kimi K3/);
  }
  assert.equal(checked,2);
  assert.deepEqual(fragments,['好巧。']);
  assert.deepEqual(sent.map(s=>s.body.stream),[false,true]);
  for(const {url,body,redirect} of sent){
    assert.equal(url,'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions');
    assert.equal(redirect,'error');
    assert.equal(body.model,kimi);
    assert.equal(body.temperature,1);
    assert.equal(body.top_p,0.95);
    assert.equal(body.enable_thinking,false);
    assert.equal(body.max_completion_tokens,384);
    assert.ok(!('max_tokens' in body || 'preserve_thinking' in body));
    assert.doesNotMatch(JSON.stringify(body),/kimi-granted/);
    if(body.stream)assert.equal(body.stream_options.include_usage,true);
    else assert.deepEqual(body.response_format,{type:'json_object'});
  }
});

test('身份错误、结构无效、未完成、缺失用量及网络中断均不投递，正式同步不自动重试',async()=>{
  const valid=completion(kimi);
  for(const response of [
    ()=>{throw new Error('synthetic');},()=>new Response('',{status:429}),()=>new Response('',{status:503}),
    ...[completion(qwen),completion(kimi,{}),{...valid,id:''},{...valid,usage:null},
      {...valid,choices:[{...valid.choices[0],finish_reason:'length'}]},
      {...valid,usage:{...usage,total_tokens:47}},{...valid,error:{message:'synthetic'}}].map(data=>()=>Response.json(data))
  ]){
    const {formal,sent}=fixture(response);
    await assert.rejects(formal.replyGenerator('测试',pack));
    assert.deepEqual(sent.map(x=>x.body.model),[kimi]);
  }
});

test('Kimi 人格越界直接走固定安全回复，不追加收费修复；旧角色沿用原修复策略',async()=>{
  const {guardPersonaReply}=require('../src/domain/persona-output-guard');
  for(const [context,repair] of [[pack,false],[{role_style:{}},true]]){
    const {formal,sent}=fixture(body=>Response.json(completion(body.model)));
    const first=await formal.replyGenerator('合成消息',context);
    const result=await guardPersonaReply(first,{text:'合成消息',contextPack:context,
      replyGenerator:formal.replyGenerator,violationCode:'IDENTITY_DRIFT'});
    assert.deepEqual(sent.map(({body})=>body.model),repair?[qwen,qwen]:[kimi]);
    assert.equal(result.provider,repair?'qwen':'ooc-guard');
    assert.equal(result.ai_generated,repair);
  }
});

test('流片须先验证，停止、用量和终止三项缺一不可，中止后不投递后续内容',async()=>{
  for(const [frames,expected] of [
    [[{...chunk,model:qwen},...tail],[]],[[{...chunk,id:undefined},...tail],[]],
    [[chunk,{...chunk,id:'different'},...tail],['好巧。']],
    [[chunk,...tail.slice(1)],['好巧。']],[[chunk,stop,'[DONE]'],['好巧。']],
    [[chunk,...tail.slice(0,2)],['好巧。']],[[chunk,...tail,chunk],['好巧。']],
    [[chunk,stop,{choices:[],usage:{...usage,total_tokens:42}},'[DONE]'],['好巧。']]
  ]){
    const {formal,sent}=fixture(()=>stream(frames));
    const received=[];
    await assert.rejects(formal.streamingReplyGenerator.generateStream('测试',pack,v=>received.push(v)));
    assert.deepEqual(received,expected);
    assert.equal(sent.length,1);
  }
  const {formal,sent}=fixture(()=>stream([chunk,chunk,...tail]));
  const controller=new AbortController();
  const received=[];
  await assert.rejects(formal.streamingReplyGenerator.generateStream('测试',pack,v=>{
    received.push(v);controller.abort();
  },controller.signal));
  assert.deepEqual(received,['好巧。']);
  assert.equal(sent.length,1);
});
