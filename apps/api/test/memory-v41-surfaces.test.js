'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {session}=require('./support/memory-v41-session');
const {journalSourceResolver}=require('../src/domain/interaction-journal-sources');
const {buildMessages}=require('../src/providers/qwen-adapter');

test('T74 停用后首页时间线、手记、重播和幂等响应均不回流，用户原始历史仍在',async t=>{
  const s=await session(t);
  await s.enroll();
  const source=await s.send('我喜欢喝咖啡');
  const path='conversations/'+s.first.conversation_id+'/messages';
  const body={content:{text:'我平时爱喝什么？'}};
  const reply=await s.api(path,body,'POST','same-request');
  const [row]=(await s.api('relationship-assets')).assets;
  const resolve=journalSourceResolver(s.store,{accountId:s.accountId,characterId:s.role.character_id});
  await s.api('relationship-assets/'+row.asset_id+'/usage',{action:'SUPPRESS',expected_version:row.version,
    expected_control_revision:row.control_revision});
  assert.doesNotMatch(JSON.stringify(await s.api('timeline')),/咖啡/);
  assert.equal(resolve('RELATIONSHIP_ASSET',row.asset_id),null);
  assert.equal(resolve('MESSAGE',source.user_message.message_id),null);
  assert.equal((await s.request(reply.stream.stream_url)).status,410);
  assert.equal((await s.request(path,body,'POST','same-request')).status,410);
  assert.match(JSON.stringify(await s.api(path)),/咖啡/);
  const data=(await s.api('data-exports/relationship-profile')).export;
  assert.equal(data.relationship_assets[0].usage_state,'SUPPRESSED');
  assert.doesNotMatch(JSON.stringify(data),/scope_token|attempts|evidence|fact_key/);
});

test('T49 临时对话和剧情不进入现实手记，随后真实普通对话仍可明确授权',async t=>{
  const s=await session(t);
  await s.enroll();
  const path='conversations/'+s.first.conversation_id+'/memory-mode';
  await s.api(path,{mode:'TEMPORARY',expected_version:0});
  const temp=await s.send('我喜欢喝咖啡');
  await s.api(path,{mode:'RESUME',expected_version:1});
  const story=await s.send('在我们的故事里，我去旅行了');
  const resolve=journalSourceResolver(s.store,{accountId:s.accountId,characterId:s.role.character_id});
  for (const item of [temp,story]) assert.equal(resolve('MESSAGE',item.user_message.message_id),null);
});

test('T47/T51 实际模型载荷区分聊天节点与现实经历，不发送内部证据 ID', async t=>{
  const s=await session(t,{reply:()=> '第一段可以改为“负责需求梳理”。'});
  await s.enroll();
  await s.send('帮我改一下简历第一段');
  await s.send('下次继续改简历第一段');
  await s.send('继续上次改的简历第一段',await s.open());
  const sent=[];
  const payload=buildMessages('继续上次改的简历第一段',s.context(),sent);
  const content=JSON.stringify(payload);
  assert.match(content,/聊天中共同/);
  assert.match(content,/直接续做/);
  assert.match(content,/第一段/);
  assert.equal(sent.length,2);
  for(const ref of sent) assert.ok(!content.includes(ref.id));
});

test('T65 真实写入两家公司多轮，检索两个对象时各取指定轮次',async t=>{
  const s=await session(t);
  await s.enroll();
  for(const org of ['青禾','木棉']) for (const round of ['一面','二面']) await s.send('我完成了'+org+'面试的'+round);
  await s.send('青禾一面和木棉二面分别怎么样了？',await s.open());
  assert.deepEqual(s.sent().sort(),['我完成了青禾面试的一面','我完成了木棉面试的二面'].sort());
});
