'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { getEventListeners } = require('node:events');
const { setImmediate: flush } = require('node:timers/promises');
const { createTencentTextModeratorFromEnvironment } = require('../src/providers/tencent-moderation-adapter');
const { task } = require('../src/role-creation/content/provider');
const content = require('../src/role-creation/content');
const ops = require('../src/role-creation/operations');
const { scope, usage } = require('../src/role-creation/core');
const { DevelopmentStore } = require('../src/domain/store');

const env = {
  QIYU_TEXT_MODERATION_PROVIDER:'tencent', TENCENT_TEXT_MODERATION_BIZ_TYPE:'offline',
  TENCENT_SECRET_ID:'fixture-id', TENCENT_SECRET_KEY:'fixture-key'
};
const input = {text:'测试',accountId:'fixture',direction:'INPUT',textDeadlineMs:3000};
const body = (Suggestion='Pass') => ({Response:{Suggestion,RequestId:'fixture'}});
const response = decision => ({ok:true,json:async()=>body(decision)});

function fixture(fetch,config={}) {
  const calls=[];
  const moderate=createTencentTextModeratorFromEnvironment({...env,...config},{
    fetchImpl:async (url,options)=>{
      calls.push({url,options});
      return fetch(options);
    }
  });
  return {moderate,calls};
}

test('文字审核逐次发送，原有审核决策不变，内部时限及取消标记不传腾讯',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const results=['Pass','Review','Block','Unexpected'];
  const {moderate,calls}=fixture(()=>response(results.shift()));
  const controller=new AbortController();
  for(const expected of ['PASS','REVIEW','BLOCK']){
    const result=await moderate({...input,signal:controller.signal});
    assert.equal(result.decision,expected);
  }
  await assert.rejects(moderate({...input,signal:controller.signal}),{code:'TENCENT_MODERATION_RESPONSE_INVALID'});
  assert.equal(calls.length,4);
  assert.equal(getEventListeners(controller.signal,'abort').length,0);
  t.mock.timers.tick(15000);
  for(const {url,options} of calls){
    assert.equal(url,'https://tms.tencentcloudapi.com');
    assert.equal(options.signal.aborted,false);
    assert.deepEqual(JSON.parse(options.body),{
      Content:Buffer.from(input.text).toString('base64'),BizType:'offline',DataId:'msg-fixture',Type:'TEXT',SourceLanguage:'zh'
    });
  }
});

test('取消的文字审核不再派发，在途取消中止同一请求，迟到通过无效',async()=>{
  const late=Promise.withResolvers();
  const {moderate,calls}=fixture(()=>late.promise);
  const controller=new AbortController();
  const pending=moderate({...input,signal:controller.signal});
  assert.equal(calls.length,1);
  controller.abort();
  late.resolve(response());
  await assert.rejects(pending,{code:'TENCENT_ABORTED',status:499});
  assert.equal(calls[0].options.signal.aborted,true);
  await assert.rejects(moderate({...input,signal:controller.signal}),{code:'TENCENT_ABORTED'});
  assert.equal(calls.length,1);
});

for (const phase of ['连接','正文']) test('文字审核在同一 3000 ms 时限内结束，'+phase+'卡住也不等待迟到数据',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const late=Promise.withResolvers();
  const {moderate,calls}=fixture(async()=>{
    if(phase==='连接')return late.promise;
    await new Promise(resolve=>setTimeout(resolve,1700));
    return {ok:true,json:()=>late.promise};
  });
  const result=[];
  const pending=moderate({...input,direction:'OUTPUT'}).then(v=>result.push(v.decision),e=>result.push(e.code));
  t.mock.timers.tick(1700);await flush();
  t.mock.timers.tick(1299);await flush();
  assert.deepEqual(result,[]);
  t.mock.timers.tick(1);await flush();
  const atLimit=result.slice();
  late.resolve(phase==='连接'?response():body());
  await pending;
  assert.deepEqual(atLimit,['TENCENT_TIMEOUT']);
  assert.equal(calls.length,1);
  assert.equal(calls[0].options.signal.aborted,true);
  assert.deepEqual(result,['TENCENT_TIMEOUT']);
});

test('事件循环阻塞导致计时器未及时执行时，逾期的 Pass 仍按审核超时处理',async t=>{
  let tick=19;
  t.mock.method(performance,'now',()=>tick);
  const {moderate,calls}=fixture(()=>({ok:true,json:async()=>{tick+=11485;return body()}}));
  await assert.rejects(moderate(input),{code:'TENCENT_TIMEOUT',status:502});
  assert.equal(calls.length,1);
});

test('已有更短审核时限不延长，未指定文字时限的通话路径保留原规则',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const late=Promise.withResolvers();
  const {moderate,calls}=fixture(()=>late.promise,{TENCENT_MODERATION_TIMEOUT_MS:'1000'});
  const pending=moderate(input);
  t.mock.timers.tick(1000);late.resolve(response());
  await assert.rejects(pending,{code:'TENCENT_TIMEOUT'});
  assert.equal(calls.length,1);
  const voice=fixture(()=>new Promise(resolve=>setTimeout(()=>resolve(response()),4000)));
  const result=voice.moderate({text:'通话模拟',accountId:'fixture',direction:'OUTPUT'});
  t.mock.timers.tick(4000);
  assert.equal((await result).decision,'PASS');
  assert.equal(voice.calls.length,1);
});

test('创作生成和试聊的输入、输出审核均带上同一限制，超时不修复也不重发',async()=>{
  for(const failAt of ['INPUT','OUTPUT']){
    const steps=[];
    const controller=new AbortController();
    const pending=task({
      signal:controller.signal,allowRepair:true,
      moderate: async arg=>{
        steps.push([arg.direction,arg.textDeadlineMs,arg.signal===controller.signal]);
        if(arg.direction===failAt)throw Object.assign(Error(),{code:'TENCENT_TIMEOUT'});
        return {decision:'PASS'};
      },
      generate:async()=>{steps.push('model');return {text:'{"reply":"你好"}'};}
    },'合成',{user:'你好'},out=>out,{dialogue:failAt==='OUTPUT'});
    await assert.rejects(pending,{code:'DEPENDENCY_UNAVAILABLE',unknown:true});
    const first=['INPUT',3000,true];
    assert.deepEqual(steps,failAt==='INPUT'?[first]:[first,'model',['OUTPUT',3000,true]]);
  }
});

test('描述解析、提交前审核、创作、同句预览和试聊透传外层取消信号与单次时限',async()=>{
  const catalog=content.catalog({demo:true}), fields=catalog[0].fields;
  const cases=[
    [content.parseIntent,{text:'想认识一位会静静听我说话的人',catalog}],
    [content.review,{fields}],
    [content.propose,{kind:'generate',fields:{},description:'30岁女摄影师'}],
    [content.propose,{kind:'tune',fields,formal:true,instruction:'少讲道理',sample:'工作太累'}],
    [content.rehearse,{fields,text:'你好',history:[]}]
  ];
  for(const [run,args] of cases){
    const signal=new AbortController().signal;
    const calls=[];
    await assert.rejects(run({...args,signal,
      generate:async()=>{calls.push('model')},
      moderate:async arg=>{
        calls.push([arg.direction,arg.textDeadlineMs,arg.signal===signal]);
        return {decision:'BLOCK'};
      }
    }),{code:'POLICY_BLOCKED'});
    assert.deepEqual(calls,[['INPUT',3000,true]]);
  }
});

test('腾讯未回执时创作与试聊记为 UNKNOWN，预占保留，同一请求不再外发',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  for (const isTurn of [false,true]) {
    const store=new DevelopmentStore(), id='acct_dev_alice';
    store.account(id).age_status='AGE_PASS';
    Object.assign(store.noticeFor(id),{state:'DISPLAYED',displayed_at:new Date().toISOString()});
    store.roleCreation={operations:new Map(),usage:new Map(),
      consent:new Map([['creation',{enabled:true,version:'role-creation-v1'}]])};
    const late=Promise.withResolvers();
    let checks=0,generated=0,committed=false;
    const {moderate,calls}=fixture(()=>++checks===1 && isTurn?response():late.promise);
    const config={demo:true,enabled:true,maxExternalCalls:16,textConsent:true,moderate,
      generate:async()=>{generated++;return {text:'{"reply":"你好"}'}}};
    const x=await scope(store,id,config,'PRIVATE_REAL',false);
    const identity=['POST',isTurn?'/role-rehearsals/test/turns':'/role-proposals','fixed-id',{}];
    const {op}=ops.entry(x,...identity);
    const quota=isTurn?'rehearsal':'creative';
    const reserved=ops.queue(x,op,{
      kind:isTurn?'turn':'generate',purpose:isTurn?'text':'creation',quota,
      run:deps=>task(deps,'合成',{text:'你好'},result=>result,{dialogue:isTurn}),
      finish:()=>{committed=true}
    });
    ops.save(x,op,reserved);
    const pending=ops.execute(async callback=>callback(x),config,reserved.job);
    await flush();
    assert.equal(calls.length,isTurn?2:1);
    t.mock.timers.tick(3000);
    await pending;
    late.resolve(response());await flush();
    const {existing}=ops.entry(x,...identity);
    const view=ops.present(x,existing);
    assert.equal(view.phase,'UNKNOWN');
    assert.equal(view.error.code,'DEPENDENCY_UNAVAILABLE');
    assert.equal(view.result_ref,undefined);
    assert.equal(committed,false);
    assert.equal(existing.attempted,existing.charges.length+1);
    assert.equal(usage(x)[quota+'_reserved'],1);
    assert.equal(usage(x).external_calls,isTurn?3:1);
    assert.equal(generated,isTurn?1:0);
    assert.equal(calls.length,isTurn?2:1);
  }
});
