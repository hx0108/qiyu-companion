'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { DevelopmentStore } = require('../src/domain/store');
const { RealtimeCallRegistry } = require('../src/domain/realtime-call');
const { emailReplyProviders } = require('../src/providers/email-reply-providers');
const { createTencentTextModeratorFromEnvironment } = require('../src/providers/tencent-moderation-adapter');
const { moderateTextWithMetric } = require('../src/domain/operation-metrics');
const { observeReply } = require('../src/domain/chat-usage');

const PRIVATE = 'never-record-this';
function capture(t) {
  const entries = [];
  t.mock.method(console,'info',line=>{
    const parsed=JSON.parse(line);
    if (['qiyu.provider.usage','realtime.call.closed'].includes(parsed.event)) entries.push(parsed);
  });
  t.after(()=>assert.doesNotMatch(JSON.stringify(entries),/never-record-this|dev-alice-token|acct_dev_alice|user_message|providerRequestId/));
  return entries;
}
function syncResponse(usage,content) {
  const reply = {schema_version:'companion_reply.v1',reply_text:'那我先给你让个位置。',style_tags:[],emotion:'warm',
    speech:{eligible:false,style:null},image_suggestion:{eligible:false,scene_code:null},
    world_state_patch_candidate:null,reality_action_candidate:null};
  return Response.json({id:PRIVATE,model:'qwen3.8-flash',usage,choices:[{message:{content:content??JSON.stringify(reply)}}]});
}
function streamResponse(usage) {
  const data = [{id:PRIVATE,choices:[{delta:{content:'我知道了。然后呢？'}}]}, {usage,choices:[]}];
  return new Response(data.map(x=>'data: '+JSON.stringify(x)+'\n\n').join('')+'data: [DONE]\n\n',
    { headers:{'content-type':'text/event-stream'} });
}
async function setup(t,fetchImpl,moderate=async()=>({decision:'PASS'})) {
  const events = capture(t);
  const store = new DevelopmentStore();
  const providers = emailReplyProviders({QWEN_API_KEY:'dummy-offline'},null,{fetchImpl});
  const app = createApp({store,...providers,textModerator:Object.assign(moderate,{provider:'tencent-tms'})});
  await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>app.close(resolve)));
  const base='http://127.0.0.1:'+app.address().port;
  const auth={authorization:'Bearer dev-alice-token'};
  let index=0;
  async function api(path,body) {
    const response=await fetch(base+'/api/v1/'+path,{method:body?'POST':'GET',
      headers:{...auth,'content-type':'application/json','idempotency-key':'offline-test-'+(++index)},
      body:body?JSON.stringify(body):undefined});
    const result = await response.json();
    assert.ok(response.ok,result.error?.code);
    return result;
  }
  const {notices:[notice]}=await api('required-notices');
  await api('required-notices/'+notice.notice_id+'/displayed',{notice_version:notice.notice_version});
  await api('age/declarations',{date_of_birth:'1990-01-01',confirmed_18_plus:true});
  const {character}=await api('characters',{name:'林冬'});
  const {conversation}=await api('conversations',{character_id:character.character_id});
  async function send(stream) {
    return api('conversations/'+conversation.conversation_id+'/messages',{content:{text:PRIVATE},stream});
  }
  async function read(res) {
    const body=await fetch(base+res.stream.stream_url,{headers:{...auth,accept:'text/event-stream'}});
    return body.text();
  }
  return {events,store,send,read};
}

test('SSE counts the model once on consumption and the input and both fragment reviews once each',async t=>{
  let count=0;
  const sent=[];
  const {events,store,send,read}=await setup(t,async()=>{count++;return streamResponse({prompt_tokens:220,completion_tokens:12,raw:PRIVATE})},
    async args=>{sent.push(args);return {decision:'PASS',policyVersion:PRIVATE}});

  const accepted = await send(true);
  assert.equal(count,0);
  assert.equal(events.some(e=>e.channel==='model'),false);
  assert.match(await read(accepted),/event: message.completed/);
  assert.equal(count,1);
  const [entry,...others]=events.filter(e=>e.channel==='model');
  assert.equal(others.length,0);
  assert.ok(entry,'consumed stream recorded');
  assert.deepEqual([entry.stage,entry.evidence,entry.input_tokens,entry.output_tokens],['stream','provider',220,12]);
  assert.equal(new Set(events.map(e=>e.receipt_id)).size,events.length);
  for(const event of events) {
    assert.equal(event.v,1);
    assert.match(event.receipt_id,/^[a-f0-9-]{36}$/);
    assert.equal(event.scope,'formal');
    assert.ok(Number.isSafeInteger(event.latency_ms)&&event.latency_ms>=0);
  }
  assert.deepEqual(events.filter(e=>e.channel==='moderation').map(e=>e.stage),['input','fragment','fragment']);
  assert.deepEqual(sent.map(value=>value.textDeadlineMs),[3000,3000,3000]);
  assert.equal([...store.operationMetrics.values()].filter(m=>m.capability==='TEXT_MODERATION').length,1);
});

test('a schema retry records both HTTP attempts, no duplicate logical call and no quota substitutions',async t=>{
  let count=0;
  const {events,store,send}=await setup(t,async()=>++count===1
    ? syncResponse({input_tokens:18,output_tokens:2},'bad schema') : syncResponse(undefined));
  await send(false);
  assert.equal(count,2);
  const models=events.filter(e=>e.channel==='model');
  assert.deepEqual(models.map(x=>[x.evidence,x.input_tokens,x.output_tokens]),[['provider',18,2],['unknown',null,null]]);
  assert.equal([...store.operationMetrics.values()].filter(m=>m.capability==='CHAT_GENERATION').length,1);
});

test('a failed model stream and its synchronous fallback retain separate attempt counts',async t=>{
  let count=0;
  const {events,send,read}=await setup(t,async()=>++count===1
    ? new Response('down',{status:503}) : syncResponse({prompt_tokens:50,completion_tokens:9}));
  assert.match(await read(await send(true)),/event: message.completed/);
  assert.equal(count,2);
  const actual=events.filter(e=>e.channel==='model');
  assert.deepEqual(actual.map(e=>[e.stage,e.outcome,e.evidence]),[['stream','FAILED','unknown'],['fallback','COMPLETED','provider']]);
});

test('a fragment review timeout cannot trigger a second model call or expose the reply',async t=>{
  let count=0;
  const {events,send,read}=await setup(t,async()=>++count===1
    ? streamResponse({prompt_tokens:50,completion_tokens:9}) : syncResponse({prompt_tokens:12,completion_tokens:7}),
    async ({direction})=>{
      if(direction==='OUTPUT')throw Object.assign(new Error(PRIVATE),{code:'TENCENT_TIMEOUT'});
      return {decision:'PASS'};
    });
  const stream=await read(await send(true));
  assert.equal(count,1);
  assert.match(stream,/event: message.failed/);
  assert.doesNotMatch(stream,/event: message.chunk|event: message.completed|我知道了|never-record-this/);
  assert.equal(events.filter(e=>e.stage==='fragment'&&e.outcome==='FAILED'&&e.timeout===true).length,1);
});

test('production email TMS wrapper counts only outgoing requests, identifying timeout and cancellation separately',async t=>{
  const events=capture(t), store=new DevelopmentStore(), sent=[];
  t.mock.timers.enable({apis:['setTimeout']});
  const real=createTencentTextModeratorFromEnvironment({
    QIYU_TEXT_MODERATION_PROVIDER:'tencent',TENCENT_TEXT_MODERATION_BIZ_TYPE:'offline',
    TENCENT_SECRET_ID:'fixture-id',TENCENT_SECRET_KEY:'fixture-key'
  },{fetchImpl:async(url,options)=>{
    sent.push(options);
    if (sent.length===2 || sent.length===3) return new Promise(()=>{});
    return Response.json({Response:{Suggestion:'Pass',RequestId:PRIVATE}});
  }});
  const actual=Object.assign(input=>real({...input,accountId:require('node:crypto').randomUUID()}),real);
  const review=(text,scope='formal',signal)=>moderateTextWithMetric(store,{account_id:'acct_dev_alice'},actual,
    {text,direction:'INPUT',conversationId:PRIVATE},{scope,signal});
  await assert.rejects(review(' '),{code:'TENCENT_TEXT_INPUT_INVALID'});
  await assert.rejects(review(PRIVATE,'formal',AbortSignal.abort()),{code:'CLIENT_DISCONNECTED'});
  assert.equal(sent.length,0);
  assert.equal(events.length,0);
  assert.equal(store.operationMetrics.size,0);
  await review(PRIVATE);
  const slow=review(PRIVATE);
  t.mock.timers.tick(3000);
  await assert.rejects(slow,{code:'TENCENT_TIMEOUT'});
  const controller=new AbortController();
  const cancelled=review(PRIVATE,'formal',controller.signal);
  controller.abort();
  await assert.rejects(cancelled,{code:'TENCENT_ABORTED'});
  await review(PRIVATE,'realtime');
  assert.equal(sent.length,4);
  assert.equal(store.operationMetrics.size,4);
  assert.deepEqual(events.map(e=>[e.scope,e.stage,e.timeout,e.outcome]),[
    ['formal','input',false,'COMPLETED'],['formal','input',true,'FAILED'],
    ['formal','input',false,'FAILED'],['realtime','input',false,'COMPLETED']
  ]);
});

test('a blocked role grant and a pre-cancelled stream never produce model receipts',async t=>{
  const events=capture(t);
  let sent=0;
  const {replyGenerator,streamingReplyGenerator}=emailReplyProviders({QWEN_API_KEY:'dummy-offline'},null,
    {fetchImpl:async()=>{sent++;throw Error(PRIVATE)}});
  await assert.rejects(observeReply('sync',()=>replyGenerator('x',{
    [Symbol.for('qiyu.role-creation.qwen-text')]:true,ooc_repair:{}
  })),{code:'CHAT_DATA_SCOPE'});
  await assert.rejects(observeReply('stream',()=>streamingReplyGenerator.generateStream('x',{},()=>true,AbortSignal.abort())),
    {code:'QWEN_TIMEOUT'});
  assert.equal(sent,0);
  assert.equal(events.length,0);
});

test('concurrent strict V3 email SSE streams keep their own verified Qwen token pairs',async t=>{
  const events=capture(t);
  let sent=0;
  const {streamingReplyGenerator}=emailReplyProviders({QWEN_API_KEY:'dummy-offline'},null,{
    fetchImpl:async(url,init)=>{
      const n=++sent;
      assert.equal(init.redirect,'error');
      const {model}=JSON.parse(init.body);
      assert.equal(model,'qwen3.8-flash');
      const frames=[
        {id:PRIVATE,model,choices:[{delta:{content:'昨晚睡得怎么样？'}}]},
        {id:PRIVATE,model,choices:[{delta:{},finish_reason:'stop'}]},
        {choices:[],usage:{prompt_tokens:n,completion_tokens:n+1,total_tokens:2*n+1}}
      ];
      return new Response(frames.map(x=>'data: '+JSON.stringify(x)+'\n\n').join('')+'data: [DONE]\n\n');
    }
  });
  const run=()=>observeReply('stream',()=>streamingReplyGenerator.generateStream('x',{
    [Symbol.for('qiyu.role-creation.qwen-text')]:true,memory_refs:[]
  },async()=>true));
  await Promise.all(Array.from({length:30},run));
  assert.equal(sent,30);
  assert.equal(new Set(events.map(e=>e.receipt_id)).size,30);
  assert.deepEqual(events.map(e=>[e.provider,e.evidence,e.input_tokens,e.output_tokens]).sort((a,b)=>a[2]-b[2]),
    Array.from({length:30},(_,i)=>['qwen','provider',i+1,i+2]));
});

test('an input rejection and an unconsumed stream do not invent a paid model dispatch',async t=>{
  let sent=0,blocked=true;
  const {send,events}=await setup(t,async()=>{sent++;throw Error(PRIVATE)},
    async()=>({decision:blocked?'BLOCK':'PASS'}));
  await send(false);
  blocked=false;
  await send(true);
  assert.equal(sent,0);
  assert.deepEqual(events.map(e=>[e.channel,e.stage,e.outcome]),[
    ['moderation','input','BLOCKED'],['moderation','input','COMPLETED']
  ]);
});

test('network retry sends two receipts, keeping only supported provider token values',async t=>{
  let sent=0;
  const {send,events}=await setup(t,async()=>++sent===1
    ? new Response('busy',{status:503}) : syncResponse({input_tokens:84,output_tokens:-1,other:PRIVATE}));
  await send(false);
  assert.equal(sent,2);
  assert.deepEqual(events.filter(e=>e.channel==='model').map(e=>[e.outcome,e.evidence,e.input_tokens,e.output_tokens]),[
    ['FAILED','unknown',null,null],['COMPLETED','partial',84,null]
  ]);
});

test('native call usage has a bounded six-field receipt, no double settlement and no invented totals',async t=>{
  const events=capture(t);
  const receipt={input_text_tokens:1,input_audio_tokens:2,cached_text_tokens:3,cached_audio_tokens:4,output_text_tokens:5,output_audio_tokens:6};
  for(const n of [0,1,2]){
    let push;
    const registry=new RealtimeCallRegistry({transact:async()=>{},provider:{createSession:async opts=>{push=opts.onEvent;return {close(){}}}}});
    const item=registry.create({accountId:PRIVATE,conversationId:'x',context:{character:{name:'林冬',persona:{}}},reservation:{}});
    const connected=registry.connect(item,()=>{});
    await new Promise(resolve=>setImmediate(resolve));
    for(let i=0;i<n;i++)push({type:'usage',usage:{...receipt,secret:PRIVATE}});
    await registry.close(item);
    await registry.close(item);
    await connected;
    assert.equal(events.length,n+1);
    assert.equal(events[n].usage_reports,n);
    assert.deepEqual(events[n].usage,n===1?receipt:null);
  }
});

test('voice logs discard arbitrary uppercase provider codes and invalid token values',async t=>{
  const events=capture(t);
  const registry=new RealtimeCallRegistry({transact:async()=>{},provider:{}});
  const item=registry.create({accountId:PRIVATE,conversationId:'x',context:{character:{name:'林冬',persona:{}}},reservation:{}});
  require('../src/domain/chat-usage').voiceUsage(item,{output_text_tokens:-1});
  await registry.close(item,'UNTRUSTED_ERROR');
  assert.equal(events[0].usage,null);
  assert.equal(events[0].usage_evidence,'unknown');
  assert.equal(events[0].reason,'REALTIME_PROCESSING_FAILED');
});
