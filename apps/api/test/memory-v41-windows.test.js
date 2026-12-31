'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {session}=require('./support/memory-v41-session');
const start=Date.parse('2026-12-21T14:00:00Z'); // Monday 22:00, UTC+8
const tomorrow=Date.parse('2026-12-21T16:00:00Z');
const evening=Date.parse('2026-12-22T10:00:00Z');
const DAY=86400000;

async function fixture(t,{offset=480,hours=false}={}) {
  t.mock.timers.enable({apis:['Date'],now:start});
  const old=process.env.QIYU_MEMORY_V41_EVENING;
  delete process.env.QIYU_MEMORY_V41_EVENING;
  if(hours)process.env.QIYU_MEMORY_V41_EVENING='isolated-18-22';
  t.after(()=>{if(old===undefined)delete process.env.QIYU_MEMORY_V41_EVENING;else process.env.QIYU_MEMORY_V41_EVENING=old;});
  const s=await session(t);
  await s.enroll(['Q7']);
  s.zone=n=>s.api('proactive-preferences',{timezone_offset_minutes:n},'PUT');
  if(offset!==null)await s.zone(offset);
  s.tasks=async()=>(await s.api('relationship-assets')).assets.filter(a=>a.category==='Q7');
  s.state=()=>s.store.memoryV41State.get(s.accountId);
  s.window=row=>s.state().continuations.get(row.asset_id);
  s.arrive=async()=>s.send('我回来了',await s.open());
  return s;
}

test('T52 明天按用户明确设置的本地日历，不使用服务器日期或默认零时区',async t=>{
  const s=await fixture(t);
  await s.send('明天我来，接着改第二段吧');
  const [row]=await s.tasks();
  assert.ok(row);
  assert.equal(s.window(row).start,tomorrow);
  assert.equal(s.window(row).end,tomorrow+DAY);
  assert.equal((await s.arrive()).memory_presentation,undefined);
  t.mock.timers.setTime(tomorrow);
  assert.ok((await s.arrive()).memory_presentation);
});

for (const phrase of ['就按这个来，明晚接着改项目经历','明晚我来时问问我面得怎么样']) {
  test('T51/T52 '+phrase+'，只有明确的晚间窗口才可提问',async t=>{
    const s=await fixture(t,{hours:true});
    await s.send(phrase);
    const [row]=await s.tasks();
    assert.ok(row);
    assert.equal(s.window(row).start,evening);
    assert.equal(s.window(row).end,evening+4*3600000);
    t.mock.timers.setTime(evening-1);
    assert.equal((await s.arrive()).memory_presentation,undefined);
    t.mock.timers.setTime(evening);
    assert.ok((await s.arrive()).memory_presentation);
    assert.equal((await s.arrive()).memory_presentation,undefined);
  });
}
test('T52 晚间窗口右端和时钟回拨不得复活主动机会',async t=>{
  const s=await fixture(t,{hours:true});
  await s.send('明晚接着改第二段');
  assert.equal((await s.tasks()).length,1);
  t.mock.timers.setTime(evening+4*3600000);
  assert.equal((await s.arrive()).memory_presentation,undefined);
  t.mock.timers.setTime(evening+1800000);
  assert.equal((await s.arrive()).memory_presentation,undefined);
});

test('未配置晚间规则、默认零时区或缺少明确授权时都不自定明晚时间',async t=>{
  const s=await fixture(t,{offset:null});
  await s.send('明天我来，接着改第二段吧');
  assert.equal((await s.tasks()).length,0);
  await s.zone(480);
  await s.send('明晚接着改项目经历');
  assert.equal((await s.tasks()).length,0);
  process.env.QIYU_MEMORY_V41_EVENING='isolated-18-22';
  await s.send('明晚提醒我改简历第一段');
  await s.send('我明晚有面试');
  await s.send('假如明晚我来时问问我面得怎么样');
  assert.equal((await s.tasks()).length,0);
});

for(const phrase of ['今天先不聊这个','今天不想改了']){
  test('T53 '+phrase+'只暂缓至下一本地日，不延长原始有效期',async t=>{
    const s=await fixture(t);
    await s.send('下次来继续改第二段');
    const [row]=await s.tasks();
    const old=s.window(row).end;
    await s.send(phrase,await s.open());
    const task=s.window(row);
    assert.equal(task.task,'OPEN');
    assert.equal(task.end,old);
    t.mock.timers.setTime(tomorrow-1);
    assert.equal((await s.arrive()).memory_presentation,undefined);
    t.mock.timers.setTime(tomorrow);
    assert.ok((await s.arrive()).memory_presentation);
  });
}
test('T53 暂缓缺时区时停止自动问，用户仍可自己接续',async t=>{
  const s=await fixture(t,{offset:null});
  await s.send('下次回来接着改简历第二段');
  await s.send('今天先不聊这个',await s.open());
  const [row]=await s.tasks();
  assert.equal(row.opportunity_state,'CLOSED');
  assert.equal(row.task_state,'OPEN');
  assert.equal((await s.arrive()).memory_presentation,undefined);
  await s.send('接着改简历第二段',await s.open());
  assert.match(s.sent().join(''),/第二段/u);
});
test('T52 明确改期到本周六，新版本保留原约定及改期的证据，旧机会关闭',async t=>{
  const s=await fixture(t);
  await s.send('下次来继续改第二段');
  const [old]=await s.tasks();
  await s.send('改到周六再说');
  const rows=await s.tasks();
  assert.equal(rows.length,1);
  const [row]=rows;
  assert.notEqual(row.asset_id,old.asset_id);
  assert.equal(s.window(old).opportunity,'CLOSED');
  assert.equal(s.window(old).task,'SUPERSEDED');
  assert.equal(s.state().evidence.get(row.asset_id).sources.length,2);
  assert.equal(s.window(row).start,tomorrow+4*DAY);
  assert.equal((await s.arrive()).memory_presentation,undefined);
  t.mock.timers.setTime(tomorrow+4*DAY);
  assert.ok((await s.arrive()).memory_presentation);
});
test('T52 时区改变后不得在原本地时间窗口自动询问',async t=>{
  const s=await fixture(t);
  await s.send('明天继续改简历第二段');
  assert.equal((await s.tasks()).length,1);
  await s.zone(-480);
  t.mock.timers.setTime(tomorrow+1000);
  assert.equal((await s.arrive()).memory_presentation,undefined);
});
