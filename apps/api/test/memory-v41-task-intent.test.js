'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {session}=require('./support/memory-v41-session');

async function setup(t,text='下次继续改简历第二段') {
  const s=await session(t);
  await s.enroll(['Q7']);
  await s.send(text);
  s.tasks=async()=>(await s.api('relationship-assets')).assets.filter(row=>row.category==='Q7');
  return s;
}

test('明确别再问简历第二段只停止追问，仍能主动续做，与取消任务分开',async t=>{
  const s=await setup(t);
  await s.send('别再问简历第二段了');
  const [row]=await s.tasks();
  assert.equal(row.task_state,'OPEN');
  assert.equal(row.opportunity_state,'CLOSED');
  assert.equal((await s.send('我回来啦',await s.open())).memory_presentation,undefined);
  await s.send('接着改简历第二段',await s.open());
  assert.match(s.sent().join(''),/第二段/);
  await s.send('取消简历第二段的约定');
  assert.equal((await s.tasks())[0].task_state,'CANCELLED');
});

test('明确别再问面试结果只停主动机会，不误伤另一项等待中的约定',async t=>{
  const s=await setup(t,'下次问我面试结果');
  await s.send('下次继续改简历第一段');
  await s.send('别再问面试结果了');
  const rows=await s.tasks();
  assert.equal(rows.length,2);
  assert.ok(rows.every(row=>row.task_state==='OPEN'));
  assert.equal(rows.find(row=>row.value.target==='面试').opportunity_state,'CLOSED');
  assert.equal(rows.find(row=>row.value.target==='第一段').opportunity_state,'WAITING');
});

test('紧接本轮下次约定撤回追问，阻止下次开场重放，保留用户主动续做',async t=>{
  const s=await setup(t);
  await s.send('不用再问了');
  const [row]=await s.tasks();
  assert.equal(row.task_state,'OPEN');
  assert.equal(row.opportunity_state,'CLOSED');
  assert.equal((await s.send('我回来啦',await s.open())).memory_presentation,undefined);
});

test('取消简历的约定不能误用唯一的面试约定',async t=>{
  const s=await setup(t,'下次问我面试结果');
  await s.send('取消简历的约定');
  const [row]=await s.tasks();
  assert.equal(row.task_state,'OPEN');
  assert.equal(row.opportunity_state,'WAITING');
});

for (const [text,expected] of [['不用再问了','OPEN'],['已经做完了','DONE'],['改到周六再说','OPEN']]) {
  test('针对本轮真实轻问回复“'+text+'”，只变更所指机会，迟到回执不复开',async t=>{
    const s=await setup(t);
    const c=await s.open();
    const reply=await s.send('我回来啦',c);
    assert.ok(reply.memory_presentation?.token);
    await s.send(text,c);
    await s.api('messages/'+reply.assistant_message.message_id+'/memory-presentation',reply.memory_presentation);
    const [row]=await s.tasks();
    assert.equal(row.task_state,expected);
    assert.equal(row.opportunity_state,'CLOSED');
  });
}

test('没有当前约定依据的省略回复、否定取消不得修改另一个会话的任务',async t=>{
  const s=await setup(t);
  const c=await s.open();
  for (const text of ['已经做完了','不用再问了','不要取消简历第二段','我并没有说要取消简历第二段']) {
    await s.send(text,c);
    const [row]=await s.tasks();
    assert.equal(row.task_state,'OPEN');
    assert.equal(row.opportunity_state,'WAITING');
  }
});

test('重新约定明天停止旧下次窗口，缺少可信时区不能沿用旧机会或新建自动机会',async t=>{
  const s=await setup(t);
  await s.send('明天继续改简历第二段');
  const rows=await s.tasks();
  assert.equal(rows.length,1);
  assert.equal(rows[0].opportunity_state,'CLOSED');
  assert.equal((await s.send('我回来了',await s.open())).memory_presentation,undefined);
});

test('重新约定明天使用可信时区生成独立新版本，旧会话开场不能提前触发',async t=>{
  const s=await setup(t);
  const [prior]=await s.tasks();
  s.store.account(s.accountId).memory_timezone_offset_minutes=480;
  await s.send('明天继续改简历第二段');
  const rows=await s.tasks();
  assert.equal(rows.length,1);
  assert.notEqual(rows[0].asset_id,prior.asset_id);
  assert.equal(rows[0].value.trigger,'TOMORROW');
  assert.equal(rows[0].opportunity_state,'WAITING');
  assert.equal((await s.send('我回来了',await s.open())).memory_presentation,undefined);
});
