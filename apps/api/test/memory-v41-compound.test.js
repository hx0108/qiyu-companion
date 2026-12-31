'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {session}=require('./support/memory-v41-session');

const response='先按截止时间排一下，再把最紧急的放到前面。';
const praise='刚才你把事情分成两步，对我有用';
const tomorrow='明天我来，继续改项目经历';
const next='下次来继续改简历第二段';

async function setup(t,categories=['Q7','Q8']) {
  const s=await session(t,{reply:()=>response});
  await s.enroll(categories);
  s.items=async()=> (await s.api('relationship-assets')).assets;
  s.kinds=async()=> (await s.items()).map(x=>x.category).sort();
  s.state=s.store.memoryV41State.get(s.accountId);
  s.account=s.store.accounts.get(s.accountId);
  s.last=await s.send('帮我拆解一下工作任务');
  return s;
}

test('§3.2 同一条明确反馈和明日接续分别验证，相关记录不保留整条混合原文',async t=>{
  const s=await setup(t);
  s.account.memory_timezone_offset_minutes=480;
  const m=await s.send(praise+'。'+tomorrow+'。');
  assert.deepEqual(await s.kinds(),['Q7','Q8']);
  const all=await s.items();
  const task=all.find(x=>x.category==='Q7');
  const review=all.find(x=>x.category==='Q8');
  assert.equal(task.value.target,'项目经历');
  assert.equal(review.value.fact_value,'HELPFUL');
  assert.equal(s.state.evidence.get(review.asset_id).sources.length,3);
  assert.equal(s.state.evidence.get(task.asset_id).sources.length,1);
  const window=s.state.continuations.get(task.asset_id);
  const created=Date.parse(s.store.messages.get(m.user_message.message_id).created_at);
  assert.equal(window.start,(Math.floor((created+28800000)/86400000)+1)*86400000-28800000);
  assert.equal(window.end-window.start,86400000);
  assert.doesNotMatch(JSON.stringify(all),/刚才你|对我有用|明天我来/u);
  await s.send('这一堆事从哪儿下手',await s.open());
  assert.match(s.sent().join(''),/分步/u);
  assert.doesNotMatch(s.sent().join(''),/项目经历/u);
});

test('T60 无可核实的时区只丢弃明日条目，反馈仍可保存',async t=>{
  const s=await setup(t);
  await s.send(praise+'；'+tomorrow);
  assert.deepEqual(await s.kinds(),['Q8']);
});
test('T57 反馈非授权类别不借约定扩权，独立接续仍保留',async t=>{
  const s=await setup(t,['Q7']);
  await s.send(praise+'。'+next);
  assert.deepEqual(await s.kinds(),['Q7']);
});
test('T73 已撤销的原助手回应不得派生反馈，独立接续可用',async t=>{
  const s=await setup(t);
  s.store.messages.get(s.last.assistant_message.message_id).memory_revoked_at=new Date().toISOString();
  await s.send(praise+'！'+next);
  assert.deepEqual(await s.kinds(),['Q7']);
});
test('T60 双重否定、没有执行的方法和引述不能被当成对实际互动的认可',async t=>{
  for (const phrase of ['刚才你没有分成两步，对我有用','刚才你并不是把事情分成两步，对我有用',
      '她的原话是。'+praise+'。'+next,'如果我这样说。'+next,'别记住这些。'+next,
      '这是我随便编的。'+next]) {
    const s=await setup(t);
    await s.send(phrase);
    assert.deepEqual(await s.kinds(),[],phrase);
  }
});
test('§3.2 冲突的同一接续整体不保存，其他独立反馈正常使用',async t=>{
  const s=await setup(t);
  s.account.memory_timezone_offset_minutes=480;
  await s.send(praise+'。'+tomorrow+'。下次来继续改项目经历');
  assert.deepEqual(await s.kinds(),['Q8']);
});
test('T58 一轮内明确的长期沟通要求与短期反馈各自保存，不能互相升级',async t=>{
  const s=await setup(t,['Q4','Q8']);
  await s.send(praise+'。以后我吐槽工作时，先听我说完');
  assert.deepEqual(await s.kinds(),['Q4','Q8']);
  await s.send('工作真烦',await s.open());
  assert.match(s.sent().join(''),/先听/u);
  assert.doesNotMatch(s.sent().join(''),/分步/u);
});
test('T23 明确独立的事实和时段限制可同时写入，不猜同一维度的相反值',async t=>{
  const s=await setup(t,['Q1','Q2']);
  await s.send('我现在住在杭州。我喜欢喝咖啡。晚上不喝咖啡。');
  assert.deepEqual(await s.kinds(),['Q1','Q2','Q2']);
  await s.send('我喜欢喝茶。我不喜欢喝茶。我的名字是小雨');
  assert.deepEqual(await s.kinds(),['Q1','Q1','Q2','Q2']);
  assert.doesNotMatch(JSON.stringify(await s.items()),/喝茶/u);
});
