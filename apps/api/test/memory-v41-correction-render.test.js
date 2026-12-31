'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {session}=require('./support/memory-v41-session');
const {buildMessages}=require('../src/providers/qwen-adapter');

function render(s,text) {
  const sent=[];
  const [system]=buildMessages(text,s.context(),sent);
  return {system:system.content,sent};
}

test('跨会话问现状时，百炼实际发送资料明示用户喜恶，纠正前后每次只引用一条有效版本',async t=>{
  const s=await session(t);
  await s.enroll(['Q2']);
  const streamed=async(text,c)=>{
    const accepted=await s.send(text,c,true);
    const events=await s.api(accepted.stream.stream_url);
    assert.match(events,/event: message.completed/u);
    assert.doesNotMatch(events,/event: message.failed/u);
  };
  await streamed('我喜欢喝气泡水。',s.first);
  const [old]=(await s.api('relationship-assets')).assets;
  const question='我平时喜欢喝什么？';
  await streamed(question,await s.open());
  const before=render(s,question);
  assert.ok(before.sent.some(ref=>ref.id===old.asset_id));
  assert.match(before.system,/用户偏好 · 喜欢/u);
  await s.send('我不喜欢喝气泡水了。');
  const [now]=(await s.api('relationship-assets')).assets;
  const check='我现在还喜欢喝气泡水吗？';
  await s.send(check,await s.open());
  const after=render(s,check);
  assert.deepEqual(after.sent.map(ref=>[ref.id,ref.version]),[[now.asset_id,now.version]]);
  assert.match(after.system,/用户偏好 · 不喜欢/u);
  assert.doesNotMatch(after.system,/我喜欢喝气泡水/u);
  assert.doesNotMatch(after.system,/sparkling_water|user\.preference\.drink/u);
  const route='relationship-assets/'+now.asset_id;
  const impact=await s.api(route+'/deletion-impact');
  await s.api(route,{impact_version:impact.impact_version},'DELETE');
  const recovered=await s.send(question,await s.open());
  const last=render(s,question);
  assert.deepEqual(last.sent,[]);
  assert.doesNotMatch(last.system,/气泡水|用户偏好 ·/u);
  const messageId=recovered.assistant_message.message_id;
  const path='messages/'+messageId;
  assert.equal((await s.api(path)).message.message_id,messageId);
  assert.equal([...s.store.messageMemoryRefs.values()].some(ref=>ref.message_id===messageId),false);
  const empty=await s.request(path+'/memory-references');
  assert.equal(empty.status,200);
  assert.deepEqual(empty.data.references,[]);
  assert.equal(empty.data.message_id,messageId);
  assert.ok(Number.isInteger(empty.data.reply_version) && empty.data.reply_version>0);
  assert.ok(Number.isInteger(empty.data.control_revision));
  assert.equal((await s.request('messages/missing')).status,404);
});

test('只有仍可见的本人助手回复能返回空引用，失效或错配快照不降级为空',async t=>{
  const s=await session(t);
  await s.enroll(['Q2']);
  const turn=await s.send('嗨。');
  const id=turn.assistant_message.message_id, path='messages/'+id+'/memory-references';
  const reply=s.store.messages.get(id);
  const chat=s.store.conversations.get(reply.conversation_id);
  const role=s.store.characters.get(chat.character_id);
  const checkMissing=async (target=path)=>{
    const r=await s.request(target);
    assert.equal(r.status,404);
    assert.equal(r.data.error.code,'RESOURCE_NOT_FOUND');
  };
  await checkMissing('messages/missing/memory-references');
  await checkMissing('messages/'+turn.user_message.message_id+'/memory-references');
  for (const [record,key,value] of [[chat,'account_id','acct_dev_bob'],[chat,'status','DELETED'],
    [role,'account_id','acct_dev_bob'],[role,'status','ARCHIVED'],[reply,'deleted_at',new Date().toISOString()],
    [reply,'retention_expires_at','2000-01-01T00:00:00Z'],[reply,'memory_revoked_at',new Date().toISOString()]]) {
    const original=record[key];
    record[key]=value;
    try {await checkMissing();} finally {record[key]=original;}
  }
  s.store.messageMemoryRefs.set('bad',{message_id:id,account_id:s.accountId,character_id:null});
  await checkMissing();
  s.store.messageMemoryRefs.delete('bad');
  assert.deepEqual((await s.api(path)).references,[]);
  const legacy=await s.readAs(path,false);
  assert.deepEqual(legacy.references,[]);
  assert.equal(legacy.control_revision,undefined);
  assert.equal(s.store.messageMemoryRefs.size,0);
});

test('条件限制不渲染成全局厌恶，旧版本渲染保留原语义',async t=>{
  const s=await session(t);
  await s.enroll(['Q2']);
  await s.send('我晚上不喝咖啡');
  const text='晚上可以喝咖啡吗？';
  await s.send(text,await s.open());
  const {system}=render(s,text);
  assert.match(system,/晚上不喝咖啡/u);
  assert.doesNotMatch(system,/用户偏好 · 不喜欢/u);
  const [legacy]=buildMessages(text,{automatic_assets:[{type:'PREFERENCE',display_text:'我喜欢咖啡'}]});
  assert.doesNotMatch(legacy.content,/用户偏好 ·/u);
});
