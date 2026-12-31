'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {session}=require('./support/memory-v41-session');
const {canExtract}=require('../src/domain/memory-turn');

test('T23 茶和咖啡两项偏好同时成立，复述不重复创建，删除一项保留另一项',async t=>{
  const s=await session(t);
  await s.enroll();
  await s.send('茶和咖啡我都喜欢。');
  await s.send('请记住，我爱喝咖啡！');
  const {assets}=await s.api('relationship-assets');
  assert.equal(assets.length,2);
  assert.deepEqual(new Set(assets.map(r=>r.value.object)),new Set(['茶','咖啡']));
  const coffee=assets.find(a=>a.value.object==='咖啡');
  await s.api('relationship-assets/'+coffee.asset_id,{},'DELETE');
  await s.send('我喜欢喝什么？',await s.open());
  assert.match(s.sent().join(''),/茶/);
  assert.doesNotMatch(JSON.stringify(s.context()),/咖啡/);
});

test('T27 搬家只更新现居，明确否认后旧城市不能作为过去的经历',async t=>{
  const s=await session(t);
  await s.enroll();
  await s.send('我住在杭州');
  await s.send('我从杭州搬到上海了');
  await s.send('我现在住在哪个城市？',await s.open());
  assert.match(s.sent().join(''),/上海/);
  assert.doesNotMatch(s.sent().join(''),/杭州/);
  await s.send('我以前住在哪个城市？',await s.open());
  assert.match(s.sent().join(''),/杭州/);
  assert.doesNotMatch(s.sent().join(''),/上海/);
  await s.send('我从没住过杭州');
  await s.send('我以前住在哪个城市？',await s.open());
  assert.doesNotMatch(s.sent().join(''),/杭州/);
});

test('T28 跨主题拒记定位面试，不误伤后说的咖啡',async t=>{
  const s=await session(t);
  await s.enroll();
  await s.send('我准备青禾面试');
  await s.send('我喜欢喝咖啡');
  await s.send('刚才说面试那件事别记');
  await s.send('我忘了刚才说到哪了');
  await s.send('青禾面试怎么样了？',await s.open());
  assert.doesNotMatch(s.sent().join(''),/青禾/);
  await s.send('我喜欢喝什么？',await s.open());
  assert.match(s.sent().join(''),/咖啡/);
});

test('T29 两个可能目标的拒记只加可撤销保护，不猜上一条',async t=>{
  const s=await session(t);
  await s.enroll();
  await s.send('我准备青禾面试');
  await s.send('我爱喝咖啡');
  const result=await s.send('那个别记');
  assert.equal(result.memory_control.clarification_required,true);
  const {controls}=await s.api('memory-controls?character_id='+s.role.character_id);
  assert.equal(controls.length,2);
  assert.equal((await s.api('memory-recall')).assets.length,0);
  for (const item of controls) {
    await s.api('memory-controls/'+item.control_id+'/release',{expected_version:item.version,
      expected_control_revision:(await s.preference()).control_revision});
  }
  assert.equal((await s.api('memory-recall')).assets.length,2);
});

test('T30 口语开启及恢复临时区间，不将该区间投给旧提取器',async t=>{
  const s=await session(t);
  await s.enroll();
  const mode=async()=>(await s.api('privacy/automatic-memory?conversation_id='+s.first.conversation_id)).memory_mode;
  await s.send('接下来都别记');
  assert.equal((await mode()).mode,'TEMPORARY');
  const user=(await s.send('我喜欢喝咖啡')).user_message;
  assert.equal(canExtract(s.store.account(s.accountId),s.store.messages.get(user.message_id)),false);
  await s.send('结束临时聊天');
  assert.equal((await mode()).mode,'RESUME');
  await s.send('我喜欢喝什么？');
  assert.doesNotMatch(JSON.stringify(s.context()),/咖啡/);
});

test('T64 具名公司禁提跨会话，别家公司不受影响，恢复只能读合法事实',async t=>{
  const s=await session(t);
  await s.enroll();
  await s.send('我准备青禾面试');
  await s.send('我准备木棉面试');
  await s.send('别再提青禾了');
  await s.send('青禾面试怎么样了？',await s.open());
  assert.doesNotMatch(s.sent().join(''),/青禾/);
  await s.send('木棉面试怎么样了？',await s.open());
  assert.match(s.sent().join(''),/木棉/);
});

test('T82 只用新授权下的新证据重新保存，不恢复已删除的正文',async t=>{
  const s=await session(t);
  await s.enroll();
  await s.send('我喜欢喝咖啡');
  const [a]=(await s.api('relationship-assets')).assets;
  await s.api('relationship-assets/'+a.asset_id,{},'DELETE');
  await s.send('我喜欢喝咖啡');
  assert.equal((await s.api('relationship-assets')).assets.length,0);
  const fresh=await s.send('请重新记住，我爱喝咖啡');
  const {assets}=await s.api('relationship-assets');
  assert.equal(assets.length,1);
  assert.notEqual(assets[0].asset_id,a.asset_id);
  assert.equal(assets[0].automatic_source_message_id,fresh.user_message.message_id);
});
