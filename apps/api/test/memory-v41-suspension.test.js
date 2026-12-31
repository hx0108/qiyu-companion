'use strict';

const { test }=require('node:test');
const assert=require('node:assert/strict');
const {session}=require('./support/memory-v41-session');

function suspend(t, value) {
  const previous=process.env.QIYU_MEMORY_V41_SUSPEND;
  t.after(()=>{
    if (previous===undefined) delete process.env.QIYU_MEMORY_V41_SUSPEND;
    else process.env.QIYU_MEMORY_V41_SUSPEND=previous;
  });
  process.env.QIYU_MEMORY_V41_SUSPEND=value;
}

test('W14 停新写和轻问不影响主动读取，旧 SSE 重新核验，禁提照常执行', async t=>{
  const s=await session(t);
  await s.enroll();
  await s.send('我喜欢喝咖啡');
  await s.send('下次继续改简历第一段');
  const a=await s.send('我回来了',await s.open(),true);
  suspend(t,'PROMPT,WRITE');
  assert.equal((await s.request(a.stream.stream_url)).status,409);
  const b=await s.send('我回来了',await s.open());
  assert.equal(b.memory_presentation,undefined);
  await s.send('继续改简历第一段',await s.open());
  assert.match(s.sent().join(''),/第一段/u);
  await s.send('我喜欢喝茶',await s.open());
  await s.send('我喜欢喝什么？',await s.open());
  assert.match(s.sent().join(''),/咖啡/u);
  assert.doesNotMatch(s.sent().join(''),/喝茶/u);
  await s.send('以后别再提咖啡',await s.open());
  delete process.env.QIYU_MEMORY_V41_SUSPEND;
  await s.send('我喜欢喝什么？',await s.open());
  assert.deepEqual(s.sent(),[]);
});

test('W14 停用反馈不中断普通偏好读取，也不消耗反馈名额',async t=>{
  const s=await session(t,{reply:()=> '先列出目标，再列出任务。'});
  await s.enroll();
  await s.send('我喜欢喝茶');
  await s.send('帮我拆解一下工作任务');
  await s.send('刚才你把事情分成两步，对我有用');
  suspend(t,'FEEDBACK');
  await s.send('这一堆事从哪儿下手',await s.open());
  assert.deepEqual(s.sent(),[]);
  await s.send('我喜欢喝什么？',await s.open());
  assert.match(s.sent().join(''),/喝茶/u);
  delete process.env.QIYU_MEMORY_V41_SUSPEND;
  await s.send('这一堆事从哪儿下手',await s.open());
  assert.match(s.sent().join(''),/分步/u);
});

test('回退开关不能把新范围的资产或临时上下文交给旧检索', async t=>{
  const s=await session(t);
  await s.enroll(['Q2']);
  await s.send('我喜欢喝气泡水');
  await s.send('我喜欢喝什么？',await s.open());
  assert.match(s.sent().join(''),/气泡水/u);
  await s.api('conversations/'+s.first.conversation_id+'/memory-mode',{mode:'TEMPORARY',expected_version:0});
  await s.send('我在看沙丘');
  delete process.env.QIYU_MEMORY_V41_MODE;
  await s.send('我喜欢喝什么？');
  assert.doesNotMatch(JSON.stringify(s.context()),/气泡水|沙丘/u);
  await s.send('我喜欢喝什么？',await s.open());
  assert.deepEqual(s.sent(),[]);
});

for (const pause of [true,false]) test((pause?'暂停':'临时会话')+'先于类别授权，禁止旧写入和待办',async t=>{
  const s=await session(t);
  await s.preference({enabled:true});
  const p=await s.preference();
  if(pause) await s.preference({enabled:true,read_paused:true,expected_version:p.version});
  else await s.api('conversations/'+s.first.conversation_id+'/memory-mode',{mode:'TEMPORARY',expected_version:0});
  await s.send('我喜欢喝咖啡');
  await s.send('我现在住在北京');
  assert.deepEqual((await s.api('relationship-assets')).assets,[]);
  assert.equal(s.store.candidates.size,0);
  assert.equal(s.store.assets.size,0);
});
