'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { session } = require('./support/memory-v41-session');

async function paired(t) {
  const s = await session(t,{ reply: async text => {
    if (text.includes('第一段')) return '第一段可以改为“负责需求梳理”。';
    if (text.includes('拆解')) return '先写最难的一句，再检查有没有说明结果。';
    return '我在听。';
  } });
  await s.enroll();
  s.assets = async type => (await s.api('relationship-assets')).assets.filter(a => a.type === type);
  return s;
}

test('T47/T48 共同改过第一段只证明讨论了第一段，单方提议和朋友的故事无效', async t => {
  const s = await paired(t);
  await s.send('要不以后一起改简历？');
  assert.equal((await s.assets('CHAT_MOMENT')).length, 0);
  await s.send('帮我改一下简历第一段');
  const moments = await s.assets('CHAT_MOMENT');
  assert.equal(moments.length, 1);
  assert.equal(moments[0].value.semantic_domain, 'CHAT_INTERACTION');
  await s.send('上次我们一起改了什么？',await s.open());
  assert.match(s.sent().join(''), /简历第一段/);
  assert.doesNotMatch(s.sent().join(''), /投递|定稿|全部完成/);
  await s.send('我和朋友在故事里改了简历第一段',await s.open());
  assert.equal((await s.assets('CHAT_MOMENT')).length, 1);
});

test('T51/T53 转题不消耗接续，直接续做关闭机会，不误标任务完成', async t => {
  const s = await paired(t);
  await s.send('下次我来，接着改简历的项目经历');
  const [task] = await s.assets('CHAT_CONTINUATION');
  assert.ok(task);
  const c = await s.open();
  await s.send('今天吃什么？',c);
  assert.deepEqual(s.sent(), []);
  await s.send('接着上次的继续',c);
  assert.match(s.sent().join(''), /项目经历/);
  const state = s.store.memoryV41State.get(s.accountId).continuations.get(task.asset_id);
  assert.equal(state.opportunity, 'CLOSED');
  assert.equal(state.task, 'OPEN');
  const greeting = await s.send('我来啦', await s.open());
  assert.doesNotMatch(greeting.assistant_message.text, /项目经历/);
});

test('T54/T56 两个设备同时回来只轻问一次，缺呈现回执不补发，伪造凭据无效', async t => {
  const s = await paired(t);
  await s.send('下次来继续改简历第二段');
  const [a,b] = await Promise.all([s.open(),s.open()]);
  const replies = await Promise.all([s.send('我来啦',a),s.send('我来啦',b)]);
  const asked = replies.filter(r=> r.assistant_message.text.includes('第二段'));
  assert.equal(asked.length,1);
  const receipt = asked[0].memory_presentation;
  assert.ok(receipt?.token);
  const path='messages/'+asked[0].assistant_message.message_id+'/memory-presentation';
  const later = await s.send('我来啦',await s.open());
  assert.doesNotMatch(later.assistant_message.text,/第二段/);
  assert.equal((await s.request(path, {...receipt,token:'invalid'})).status,404);
  assert.equal((await s.api(path,receipt)).outcome,'PRESENTED');
  assert.equal((await s.api(path,receipt)).outcome,'PRESENTED');
  assert.deepEqual((await s.api('messages/'+asked[0].assistant_message.message_id+'/memory-references')).references ?? [], []);
});

test('T55 取消使用预期版本和幂等键，旧设备不可更改后来的状态', async t => {
  const s = await paired(t);
  await s.send('下次来继续改简历第二段');
  const [task] = await s.assets('CHAT_CONTINUATION');
  assert.ok(task);
  const route = 'relationship-assets/'+task.asset_id+'/continuation-actions';
  const body = {action:'CANCEL',expected_version:task.version,expected_continuation_revision:1,
    expected_control_revision:(await s.preference()).control_revision};
  const result=await s.api(route,body,'POST','only-once');
  assert.equal(result.task_state,'CANCELLED');
  assert.deepEqual(await s.api(route,body,'POST','only-once'), result);
  assert.equal((await s.request(route,body)).status,409);
  assert.doesNotMatch((await s.send('我来啦',await s.open())).assistant_message.text,/第二段/);
});

test('T57 不把普通计划、提醒或助手提议当成一次性接续许可',async t=>{
  const s = await paired(t);
  for (const text of ['明天有面试','明天提醒我改简历第二段','下次再说','朋友说下次来继续改简历第二段']) await s.send(text);
  assert.equal((await s.assets('CHAT_CONTINUATION')).length,0);
});

test('T58/T59 工作倾诉先听，仅当前明确求助覆盖，不向其他角色传递', async t => {
  const s=await paired(t);
  await s.send('以后我抱怨工作时，先听我说完再给建议');
  await s.send('今天开会真烦', await s.open());
  assert.match(s.sent().join(''), /先听/);
  await s.send('工作真烦，这次直接给我三条建议', await s.open());
  assert.doesNotMatch(s.sent().join(''), /先听/);
  const other=(await s.api('characters',{name:'春雨'})).character;
  await s.send('今天开会真烦',await s.open(other.character_id));
  assert.deepEqual(s.sent(),[]);
});

test('T60/T61 具体方法与互动双证据，闲聊不消耗，相似任务一次生效', async t => {
  const s = await paired(t);
  await s.send('谢谢');
  assert.equal((await s.assets('INTERACTION_FEEDBACK')).length,0);
  await s.send('帮我拆解一下工作任务');
  await s.send('刚才你把事情分成两步，对我有用');
  assert.equal((await s.assets('INTERACTION_FEEDBACK')).length,1);
  await s.send('聊聊电影',await s.open());
  assert.deepEqual(s.sent(),[]);
  await s.send('这一堆事从哪儿下手',await s.open());
  assert.match(s.sent().join(''),/分步/);
  assert.doesNotMatch(s.sent().join(''),/对我有用/);
  await s.send('这一堆事从哪儿下手',await s.open());
  assert.deepEqual(s.sent(),[]);
});
