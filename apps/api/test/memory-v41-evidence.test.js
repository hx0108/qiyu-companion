'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {session}=require('./support/memory-v41-session');

test('T34 面试连续改期、面完待定、收到通知、接受和入职为不同阶段',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-21T01:00:00.000Z')});
  const s=await session(t);
  await s.enroll();
  s.store.account(s.accountId).memory_timezone_offset_minutes=480;
  const probe=await s.open();
  for(const [text,progress] of [
    ['这周五青禾一面','SCHEDULED'],['改下周一了','RESCHEDULED'],['一面过了，还有二面','FIRST_PASSED'],
    ['面完了，还没消息','RESULT_PENDING'],['拿到录用通知了','OFFER_RECEIVED'],['我接了','OFFER_ACCEPTED'],
    ['已经入职','JOINED']
  ]) {
    await s.send(text);
    await s.send('青禾面试进展怎么样了？',probe);
    const found=s.context().automatic_assets.map(a=>s.store.assets.get(a.asset_id));
    assert.equal(found.length,1,progress);
    assert.equal(found[0].value.event.progress,progress);
    if (progress==='OFFER_RECEIVED') assert.doesNotMatch(found[0].display_text,/已入职|已接受/);
  }
  await s.send('对了，我上周其实还在等结果');
  await s.send('青禾面试进展怎么样了？',probe);
  assert.match(s.sent().join(''),/入职/);
});

test('T47/T48 最早和最近的已证聊天节点可区分，建议本身不形成共同完成',async t=>{
  const s=await session(t,{reply:text=>text.includes('第二段')?'第二段可以改为“独立协调项目”。':'第一段可以改为“完成用户研究”。'});
  await s.enroll();
  await s.send('帮我改一下简历第一段');
  await s.send('帮我改一下简历第二段');
  await s.send('我们第一次一起改了什么？',await s.open());
  assert.match(s.sent().join(''),/第一段/);
  assert.doesNotMatch(s.sent().join(''),/第二段/);
  await s.send('上次我们一起改到哪一段了？',await s.open());
  assert.match(s.sent().join(''),/第二段/);
  await s.send('我们把周五晚上叫放空时间');
  await s.send('我们把周五晚上叫什么？',await s.open());
  assert.match(s.sent().join(''),/放空时间/);
});

test('T51/T66 不同目标同分只澄清，未关闭任一机会，不借投诉或疑问取消',async t=>{
  const s=await session(t);
  await s.enroll();
  await s.send('下次继续改简历第一段');
  await s.send('下次继续改简历第二段');
  await s.send('继续昨天的',await s.open());
  assert.equal(s.context().memory_decision.action,'CLARIFY');
  assert.deepEqual(s.sent(),[]);
  await s.send('如果我取消简历第一段呢？');
  const rows=(await s.api('relationship-assets')).assets;
  assert.ok(rows.every(a=>a.opportunity_state==='WAITING' && a.task_state==='OPEN'));
});

test('T55 取消后的明确新约定生成新版本，旧占用不复用',async t=>{
  const s=await session(t);
  await s.enroll();
  await s.send('下次继续改简历第一段');
  const [first]=(await s.api('relationship-assets')).assets;
  await s.api('relationship-assets/'+first.asset_id+'/continuation-actions',{action:'CANCEL',
    expected_version:first.version,expected_control_revision:first.control_revision,expected_continuation_revision:first.continuation_revision});
  await s.send('下次继续改简历第一段',await s.open());
  const rows=(await s.api('relationship-assets')).assets;
  assert.equal(rows.length,1);
  assert.notEqual(rows[0].asset_id,first.asset_id);
  assert.ok((await s.send('我来了',await s.open())).memory_presentation);
});

test('T60 只能从真实相邻互动形成反馈，反向反馈不被当作赞同',async t=>{
  const s=await session(t,{reply:()=> '先按优先级分组，再看每件事的期限。'});
  await s.enroll();
  await s.send('今天的工作任务有点乱');
  await s.send('刚才你把事情分成两步，对我没有帮助');
  await s.send('这一堆事从哪儿下手',await s.open());
  assert.match(s.sent().join(''),/避免分步/);
  const [a]=(await s.api('relationship-assets')).assets;
  assert.equal(s.store.memoryV41State.get(s.accountId).attempts.get(a.asset_id).outcome,'SENT');
});
