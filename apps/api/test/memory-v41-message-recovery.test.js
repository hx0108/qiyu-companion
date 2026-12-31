'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {session}=require('./support/memory-v41-session');

test('单条恢复与消息列表一致，失去被分享来源时不再返回派生正文',async t=>{
  const s=await session(t);
  await s.enroll(['Q2']);
  const reply=await s.send('我喜欢喝茶');
  const m=s.store.messages.get(reply.assistant_message.message_id);
  const path='messages/'+m.message_id;
  assert.equal((await s.api(path)).message.text,m.text);
  m.shared_dependencies=[{source_type:'MESSAGE',source_id:'no-longer-present',source_version:1}];
  const list=await s.api('conversations/'+s.first.conversation_id+'/messages');
  assert.equal(list.messages.find(row=>row.message_id===m.message_id).text,null);
  assert.equal((await s.api(path)).message.text,null);
  assert.ok(m.text);
});

test('单条恢复拒绝已删除的消息，撤销记忆引用不删除本人原始聊天',async t=>{
  const s=await session(t);
  await s.enroll(['Q2']);
  const turn=await s.send('我喜欢喝茶');
  const m=s.store.messages.get(turn.user_message.message_id);
  const path='messages/'+m.message_id;
  const [asset]=(await s.api('relationship-assets')).assets;
  const route='relationship-assets/'+asset.asset_id;
  const impact=await s.api(route+'/deletion-impact');
  await s.api(route,{impact_version:impact.impact_version},'DELETE');
  assert.equal((await s.api(path)).message.text,'我喜欢喝茶');
  // Revoking a memory replaces the stored message with a marked copy.
  const current=s.store.messages.get(m.message_id);
  assert.ok(current.memory_revoked_at);
  current.deleted_at=new Date().toISOString();
  assert.equal((await s.request(path)).status,404);
});
