'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { session } = require('./support/memory-v41-session');

test('T71 新类别需有效范围凭据，重复开启旧开关不能获得同意或解除暂停', async t => {
  const s = await session(t);
  const before = await s.preference();
  assert.equal(before.enabled, false);
  const bad = await s.request('privacy/automatic-memory', { enabled:true, scope_version:'v4.1', categories:['Q5'],
    expected_version: before.version, scope_token:'invented' });
  assert.equal(bad.status, 409);
  await s.preference({ enabled:true });
  assert.deepEqual((await s.preference()).allowed_categories, []);
  const granted = await s.enroll(['Q2']);
  assert.deepEqual(granted.allowed_categories, ['Q2']);
  const paused = await s.preference({ enabled:true, read_paused:true, expected_version:granted.version });
  assert.equal(paused.read_paused, true);
  await s.preference({ enabled:true });
  assert.equal((await s.preference()).read_paused, true);
  assert.equal((await s.request('privacy/automatic-memory', { enabled:true, read_paused:false,
    expected_version:granted.version })).status, 409);
});

test('T21/T23 开启后仅从下一条新消息提取，普通记忆无候选审批，停新增保留读', async t => {
  const s = await session(t);
  await s.send('我爱喝咖啡');
  await s.enroll(['Q2']);
  const next = await s.open();
  await s.send('我一般喝什么？', next);
  assert.deepEqual(s.sent(), []);
  const result = await s.send('我爱喝咖啡！', next);
  assert.equal(result.memory_candidate, null);
  assert.equal((await s.api('memory-candidates')).candidates.filter(c=>c.source_message_id===result.user_message.message_id).length, 0);
  await s.preference({ enabled:false });
  await s.send('我喜欢喝茶', next);
  await s.send('我一般喝什么？', await s.open());
  assert.match(s.sent().join(''), /咖啡/);
  assert.doesNotMatch(s.sent().join(''), /喝茶/);
  const source = s.context().automatic_assets[0];
  assert.equal(source.origin, 'AUTOMATIC');
  assert.equal(s.store.assets.get(source.asset_id).automatic_source_message_id, result.user_message.message_id);
});

test('T71 暂停与临时聊天有独立的上下文边界，恢复后不补录或泄露原话', async t => {
  const s = await session(t);
  const p = await s.enroll();
  await s.send('请记住我喜欢喝咖啡！');
  const paused = await s.preference({ enabled:true, read_paused:true, expected_version:p.version });
  await s.send('我喜欢喝茶');
  assert.deepEqual(s.sent(), []);
  assert.deepEqual(s.context().recent_context, []);
  await s.preference({ enabled:true, read_paused:false, expected_version:paused.version });
  const route = 'conversations/'+s.first.conversation_id+'/memory-mode';
  const mode = await s.api(route, { mode:'TEMPORARY', expected_version:0 });
  await s.send('我喜欢拿铁');
  assert.deepEqual(s.sent(), []);
  assert.deepEqual(s.context().recent_context, []);
  await s.send('我刚才说了什么？');
  assert.match(JSON.stringify(s.context().recent_context), /拿铁/);
  await s.api(route, { mode:'RESUME', expected_version:mode.version });
  await s.send('我一般爱喝什么？');
  assert.deepEqual(s.context().recent_context, []);
  assert.match(s.sent().join(''), /咖啡/);
  assert.doesNotMatch(JSON.stringify(s.context()), /拿铁|喝茶/);
});

test('T25/T62 更正立即停用旧偏好，不能从旧引用和最近原话回流', async t => {
  const s = await session(t);
  await s.enroll();
  await s.send('我喜欢喝咖啡');
  await s.send('我喜欢喝什么？');
  assert.match(s.sent().join(''), /咖啡/);
  await s.send('我不喜欢喝咖啡了');
  assert.doesNotMatch(s.sent().join(''), /我喜欢喝咖啡/);
  assert.doesNotMatch(JSON.stringify(s.context().recent_context), /我喜欢喝咖啡/);
  await s.send('我喜欢喝什么？', await s.open());
  assert.match(s.sent().join(''), /不喜欢喝咖啡/);
  assert.doesNotMatch(s.sent().join(''), /我喜欢喝咖啡/);
});

test('T24 假设、转述、故事及误识别名字和地址均不得新增本人事实', async t => {
  const s = await session(t);
  await s.enroll();
  for (const text of ['我叫外卖','我住院了','如果我喜欢喝咖啡就好了','下面是同事的原话','我喜欢喝咖啡','在我们的故事里','我爱喝拿铁']) {
    const response = await s.send(text);
    assert.equal(response.memory_candidate, null);
  }
  assert.equal((await s.api('relationship-assets')).assets.length, 0);
});

test('T30/T71 处理中的关闭再开启使旧授权失效，不能异步补写', async t => {
  let release, entered;
  const waiting = new Promise(r => { entered = r; });
  const gate = new Promise(r => { release = r; });
  const s = await session(t, { reply: async () => { entered(); await gate; return '收到。'; } });
  await s.enroll();
  const pending = s.request('conversations/'+s.first.conversation_id+'/messages', { content:{ text:'我爱喝咖啡' } });
  await waiting;
  try { await s.preference({ enabled:false }); await s.preference({ enabled:true }); }
  finally { release(); }
  const response = await pending;
  assert.ok([201,409].includes(response.status));
  assert.equal((await s.api('relationship-assets')).assets.length, 0);
});
