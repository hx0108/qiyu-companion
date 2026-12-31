'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {session}=require('./support/memory-v41-session');

test('T52 改期生成新版，旧端无法取消或重放，窗口前不轻问', async t=>{
  const s=await session(t);
  await s.enroll();
  await s.send('下次继续改简历第一段');
  const [row]=(await s.api('relationship-assets')).assets;
  const path='relationship-assets/'+row.asset_id+'/continuation-actions';
  const input={action:'RESCHEDULE',expected_version:row.version,expected_control_revision:row.control_revision,
    expected_continuation_revision:row.continuation_revision};
  assert.equal((await s.request(path,{...input,scheduled_at:'明天'})).status,400);
  const scheduled_at=new Date(Date.now()+300000).toISOString();
  const changed=await s.api(path,{...input,scheduled_at});
  assert.notEqual(changed.asset_id,row.asset_id);
  assert.equal((await s.request(path,{...input,action:'CANCEL'})).status,409);
  assert.equal((await s.send('我回来了',await s.open())).memory_presentation,undefined);
  const rows=(await s.api('relationship-assets')).assets;
  assert.deepEqual(rows.map(row=>row.asset_id),[changed.asset_id]);
});

test('T56 流式开场只呈现一次本地轻问，不伪造模型引用',async t=>{
  const s=await session(t);
  await s.enroll();
  await s.send('下次继续改简历第一段');
  const accepted=await s.send('我回来啦',await s.open(),true);
  const stream=await s.api(accepted.stream.stream_url);
  assert.match(stream,/接着改简历的第一段/);
  assert.match(stream,/memory_presentation/);
  assert.equal(s.requests.length,1);
  assert.equal((await s.send('我回来了',await s.open())).memory_presentation,undefined);
});

test('T56 旧客户端没有呈现凭据能力，问候不消耗主动机会',async t=>{
  const s=await session(t,{oldClient:true});
  await s.enroll();
  await s.send('下次继续改简历第一段');
  const greeting=await s.send('我来啦',await s.open());
  assert.equal(greeting.memory_presentation,undefined);
  // Only a capable client can inspect the task. The older client has no UI
  // for it and must not receive its contents, identifiers or operations.
  assert.deepEqual((await s.api('relationship-assets')).assets,[]);
  assert.equal((await s.readAs('relationship-assets',true)).assets[0].opportunity_state,'WAITING');
});

test('T71 受理后切临时模式，旧 SSE 不可派发或回填',async t=>{
  const s=await session(t);
  await s.enroll();
  const accepted=await s.send('我喜欢喝茶',s.first,true);
  await s.api('conversations/'+s.first.conversation_id+'/memory-mode',{mode:'TEMPORARY',expected_version:0});
  assert.equal((await s.request(accepted.stream.stream_url)).status,409);
  assert.equal(s.requests.length,0);
});

test('T62 指明是朋友的情况后不再当作本人的事实，保留独立偏好',async t=>{
  const s=await session(t);
  await s.enroll();
  await s.send('我爱喝咖啡');
  await s.send('我喜欢游泳');
  await s.send('那是我朋友，不是我');
  await s.send('我喜欢做什么？',await s.open());
  assert.doesNotMatch(JSON.stringify(s.context()),/游泳/);
  await s.send('我喜欢喝什么？',await s.open());
  assert.match(s.sent().join(''),/咖啡/);
});

test('T64 无资产的主题禁提不误伤独立话题，偶然再提不得入库',async t=>{
  const s=await session(t);
  await s.enroll();
  await s.send('以后不要再提咖啡了');
  await s.send('我喜欢喝咖啡');
  await s.send('我喜欢喝茶');
  await s.send('我喜欢喝什么？',await s.open());
  assert.match(s.sent().join(''),/喝茶/);
  assert.doesNotMatch(s.sent().join(''),/咖啡/);
  const controls=(await s.api('memory-controls?character_id='+s.role.character_id)).controls;
  assert.equal(controls.length,1);
  assert.doesNotMatch(JSON.stringify(controls),/咖啡/);
});

test('Q6 结束的目标退出当前事项，不能因再次检索而恢复',async t=>{
  const s=await session(t);
  await s.enroll();
  await s.send('我最近的目标是找工作');
  await s.send('我最近在忙什么？',await s.open());
  assert.match(s.sent().join(''),/找工作/);
  await s.send('我已经找到工作了');
  await s.send('我最近在忙什么？',await s.open());
  assert.doesNotMatch(s.sent().join(''),/目标是找工作/);
});
