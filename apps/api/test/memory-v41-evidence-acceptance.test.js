'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {session}=require('./support/memory-v41-session');
const {buildMessages}=require('../src/providers/qwen-adapter');
const {VERIFY_OUTBOUND}=require('../src/domain/memory-reference-service');

const ask='这一堆事从哪儿下手';
const praise='刚才你把事情分成两步，对我有用';
const criticism='刚才你把事情分成两步，对我没有帮助';
const edit='帮我改一下简历第二段';

test('T26 反复更正同一偏好按全新用户原话生成当前版本，不复用或恢复旧来源',async t=>{
  const s=await session(t);
  await s.enroll(['Q2']);
  const versions=[];
  for (const text of ['我喜欢喝咖啡','我不喜欢喝咖啡了','我喜欢喝咖啡','不喜欢喝咖啡了','我喜欢喝咖啡']) {
    const answer=await s.send(text,await s.open());
    const rows=list(s,'PREFERENCE');
    assert.equal(rows.length,1,'one current row on change '+versions.length);
    const current=rows[0];
    assert.equal(current.automatic_source_message_id,answer.user_message.message_id);
    assert.equal(current.value.fact_value,text.includes('不喜欢')?'dislike':'like');
    assert.ok(!versions.includes(current.asset_id));
    if(versions.length){
      const prior=s.store.assets.get(versions.at(-1));
      assert.equal(prior.state,'SUPERSEDED');
      assert.equal(prior.superseded_by,current.asset_id);
    }
    await s.send('我现在喜欢喝咖啡吗？',await s.open());
    assert.deepEqual(s.context().memory_refs.map(r=>r.id),[current.asset_id]);
    versions.push(current.asset_id);
  }
  await remove(s,list(s,'PREFERENCE')[0]);
  await s.send('我不喜欢喝咖啡了',await s.open());
  await s.send('我喜欢喝咖啡',await s.open());
  assert.equal(list(s,'PREFERENCE').length,0);
});

test('T40 删除一项或其来源会话会使正在生成的跨会话引用失效，独立事实仍可召回',async t=>{
  for(const kind of ['relationship-assets','conversations']){
    let during;
    const s=await session(t,{reply:async()=>{
      if(during)await during();
      return '我在听。';
    }});
    await s.enroll(['Q2']);
    await s.send('我喜欢喝咖啡');
    const [coffee]=list(s,'PREFERENCE');
    await s.send('我喜欢喝茶',await s.open());
    const path=kind+'/'+(kind==='conversations'?s.first.conversation_id:coffee.asset_id);
    const destination=await s.open();
    const r='conversations/'+destination.conversation_id+'/messages';
    const body={content:{text:'我平时喜欢喝什么？'},stream:false};
    during=async()=>{
      const expected=await s.api(path+'/deletion-impact');
      assert.equal(expected.affected.assets,1);
      await s.api(path,{impact_version:expected.impact_version},'DELETE');
    };
    const cancelled=await s.request(r,body,'POST','prior-deletion');
    assert.equal(cancelled.status,409);
    assert.equal(cancelled.data.error.code,'MEMORY_CONTEXT_CHANGED');
    during=null;
    await s.send(body.content.text,await s.open());
    assert.match(s.sent().join(''),/茶/u);
    assert.doesNotMatch(JSON.stringify(s.context()),/咖啡/u);
    assert.equal(s.context().memory_refs.some(a=>a.id===coffee.asset_id),false);
    await assert.rejects(async()=>s.requests[2][VERIFY_OUTBOUND](),{code:'MEMORY_CONTEXT_CHANGED'});
  }
});

test('T41 原始消息的保留期已过，回拨墙钟也不恢复反馈或旧终稿发送权',async t=>{
  const s=await setup(t);
  const row=await s.add('我的工作任务很乱');
  const now=Date.now();
  t.mock.timers.enable({apis:['Date'],now});
  const ref=s.p.evidence.get(row.asset_id).sources[2];
  const answer=s.store.messages.get(ref.id);
  const permitted=()=>require('../src/domain/memory-v41-scope').eligibleTyped(s.store,row);
  assert.ok(permitted());
  answer.retention_expires_at=new Date(now+60000).toISOString();
  const {refs}=await s.ask();
  assert.deepEqual(refs.map(r=>r.id),[row.asset_id]);
  const issued=s.context()[VERIFY_OUTBOUND];
  t.mock.timers.setTime(now+60000);
  assert.equal(permitted(),false);
  await assert.rejects(async()=>issued(),{code:'MEMORY_CONTEXT_CHANGED'});
  t.mock.timers.setTime(now+1000);
  assert.equal(permitted(),false);
  assert.deepEqual((await s.ask()).refs,[]);
  await assert.rejects(async()=>issued(),{code:'MEMORY_CONTEXT_CHANGED'});
});
const list=(s,type)=>[...s.store.assets.values()].filter(a=>a.type===type && a.state==='ACTIVE');
const request=s=>{
  const refs=[];
  const system=buildMessages(ask,s.context(),refs)[0].content;
  return {system,refs};
};
async function remove(s,row) {
  const path='relationship-assets/'+row.asset_id;
  const impact=await s.api(path+'/deletion-impact');
  await s.api(path,{impact_version:impact.impact_version},'DELETE');
}
async function setup(t,enable=true) {
  const flag='QIYU_MEMORY_V41_FEEDBACK_RANKING',before=process.env[flag];
  if(enable)process.env[flag]='isolated';else delete process.env[flag];
  t.after(()=>{if(before===undefined)delete process.env[flag];else process.env[flag]=before;});
  const s=await session(t,{reply:text=>text.includes('论文')?'先列出论文提纲，再整理引用。':'先按截止日期排好，再处理紧急任务。'});
  await s.enroll(['Q8','Q4']);
  s.add=async (task,feedback=praise)=>{
    const conversation=await s.open();
    await s.send(task,conversation);
    await s.send(feedback,conversation);
    return list(s,'INTERACTION_FEEDBACK').at(-1);
  };
  s.ask=async()=>{await s.send(ask,await s.open());return request(s);};
  s.p=s.store.memoryV41State.get(s.accountId);
  return s;
}

for (const [title,input,reply] of [
  ['只提到另一段',edit,'第二段先放一放。第一段可以改为“开展项目复盘”。'],
  ['否定实际改写',edit,'我还没看到第二段，不能改成“完成复盘”。'],
  ['只有未来建议',edit,'等你发来第二段，我再看看可以改成什么。'],
  ['没有实际改写内容',edit,'第二段可以改为……'],
  ['用户明确拒绝','不用帮我改一下简历第二段','第二段可以改为“开展项目复盘”。'],
  ['反问','你没有帮我改一下简历第二段吧','第二段可以改为“开展项目复盘”。']
]) test('T48 '+title+'不构成共同经历',async t=>{
  const s=await session(t,{reply:()=>reply});
  await s.enroll(['Q5']);
  await s.send(input);
  assert.equal(list(s,'CHAT_MOMENT').length,0);
  await s.send('上次我们一起改到哪一段了？',await s.open());
  assert.deepEqual(s.sent(),[]);
});

test('T47/T73 实际改写只支持共同讨论，任一必要来源失效后下一轮立即退出',async t=>{
  const s=await session(t,{reply:()=> '第二段可以改为“负责需求梳理和项目复盘”。'});
  await s.enroll(['Q5']);
  const turn=await s.send(edit);
  const [row]=list(s,'CHAT_MOMENT');
  assert.ok(row);
  await s.send('上次我们一起改到哪一段了？',await s.open());
  const {system,refs}=request(s);
  assert.deepEqual(refs.map(r=>r.id),[row.asset_id]);
  assert.match(system,/第二段/u);
  assert.match(system,/不虚构现实参与、完成或投递/u);
  const outbound=s.context()[VERIFY_OUTBOUND];
  s.store.messages.get(turn.assistant_message.message_id).deleted_at=new Date().toISOString();
  await assert.rejects(async()=>outbound(),{code:'MEMORY_CONTEXT_CHANGED'});
  await s.send('上次我们一起改到哪一段了？',await s.open());
  assert.deepEqual(request(s).refs,[]);
});

test('T48 SSE 中断不发布双方共同经历，恢复查询也没有旧记录',async t=>{
  const s=await session(t,{reply:()=>{throw new Error('synthetic-interruption');}});
  await s.enroll(['Q5']);
  const accepted=await s.send(edit,s.first,true);
  const stream=await s.api(accepted.stream.stream_url);
  assert.match(stream,/event: message.failed/);
  assert.doesNotMatch(stream,/event: message.completed/);
  assert.deepEqual((await s.api('relationship-assets')).assets,[]);
});

test('T60 只讨论没有执行的方法不能成为有效反馈',async t=>{
  const s=await session(t,{reply:()=> '我没有先列出清单再排序，只提了个问题。'});
  await s.enroll(['Q8']);
  await s.send('帮我整理工作任务');
  await s.send(praise);
  assert.equal(list(s,'INTERACTION_FEEDBACK').length,0);
});

for (const [polarity,expected] of [[praise,/本轮可优先尝试分步说明/u],[criticism,/本轮可优先考虑不分步的说明/u]]) {
  test('T60 P1 同向反馈按情境排序，仅一次新机会，不外发旧证据 '+(polarity===praise?'正向':'反向'),async t=>{
    const s=await setup(t);
    const first=await s.add('我的工作任务很乱',polarity);
    const weak=await s.ask();
    assert.deepEqual(weak.refs.map(r=>r.id),[first.asset_id]);
    assert.doesNotMatch(weak.system,/本轮可优先/u);
    const second=await s.add('我的论文任务排不开',polarity);
    assert.notEqual(first.asset_id,second.asset_id);
    const before=[first.valid_until,second.valid_until];
    const current=await s.ask();
    assert.deepEqual(current.refs.map(r=>r.id),[second.asset_id]);
    assert.match(current.system,expected);
    assert.doesNotMatch(current.system,/论文提纲|截止日期|对我有用|没有帮助/u);
    assert.equal(current.system.includes(first.asset_id),false);
    assert.deepEqual((await s.ask()).refs,[]);
    assert.deepEqual([first.valid_until,second.valid_until],before);
    assert.equal(s.p.attempts.size,2);
    assert.equal(list(s,'PREFERENCE').length,0);
  });
}

for (const scenario of ['disabled','copy','expired','deleted','conflict']) {
  test('T60/T73 P1 关闭、复制、失效或双向证据禁止归纳 '+scenario,async t=>{
    const s=await setup(t,scenario!=='disabled');
    const first=await s.add('我的工作任务很乱');
    await s.ask();
    const second=await s.add(scenario==='copy'?'我的工作任务很乱':'我的论文任务排不开',scenario==='conflict'?criticism:praise);
    if(scenario==='expired')first.valid_until=new Date(Date.now()-5000).toISOString();
    if(scenario==='deleted')await remove(s,first);
    const {refs,system}=await s.ask();
    assert.doesNotMatch(system,/本轮可优先/u);
    assert.deepEqual(refs.map(r=>r.id),scenario==='conflict'?[]:[second.asset_id]);
    assert.equal(s.p.attempts.has(second.asset_id),scenario!=='conflict');
  });
}

test('T40/T60/T73 旧反馈只在本地影响排序，来源在发送前消失则拒绝在途请求',async t=>{
  const s=await setup(t);
  const first=await s.add('我的工作任务很乱');
  await s.ask();
  const second=await s.add('我的论文任务排不开');
  const {system,refs}=await s.ask();
  assert.match(system,/本轮可优先/u);
  assert.deepEqual(refs.map(r=>r.id),[second.asset_id]);
  const outbound=s.context()[VERIFY_OUTBOUND];
  const original=s.p.evidence.get(first.asset_id).sources[2];
  s.store.messages.get(original.id).memory_revoked_at=new Date().toISOString();
  await assert.rejects(async()=>outbound(),{code:'MEMORY_CONTEXT_CHANGED'});
  assert.deepEqual((await s.ask()).refs,[]);
});
