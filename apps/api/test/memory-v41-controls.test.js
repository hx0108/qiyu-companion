'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { session } = require('./support/memory-v41-session');

const assets = async (s) => (await s.api('relationship-assets?character_id='+s.role.character_id)).assets;
const op = (row, action) => ({ action, expected_version:row.version, expected_control_revision:row.control_revision });

test('相同范围再次授权保留已有事实，撤销后重新授权不回填', async t => {
  const s = await session(t);
  await s.enroll(['Q2']);
  await s.send('我喜欢喝咖啡');
  await s.enroll(['Q1','Q2']);
  await s.send('我喜欢喝什么？',await s.open());
  assert.match(s.sent().join(''),/咖啡/);
  await s.enroll(['Q1']);
  await s.enroll(['Q1','Q2']);
  await s.send('我喜欢喝什么？',await s.open());
  assert.deepEqual(s.sent(),[]);
});

test('停用后历史、检索、引用均无正文，过期版本不能解除限制', async t => {
  const s = await session(t,{reply:()=> '喜欢喝咖啡。'});
  await s.enroll();
  await s.send('我喜欢喝咖啡');
  const m = await s.send('我喜欢喝什么？');
  const [row] = await assets(s);
  assert.equal(row.category,'Q2');
  assert.ok(row.allowed_actions.includes('SUPPRESS'));
  const path = 'relationship-assets/'+row.asset_id+'/usage';
  const detail = 'messages/'+m.assistant_message.message_id+'/memory-references';
  const refs = await s.api(detail);
  assert.equal(refs.references[0].available,true);
  const linked = {message_id:refs.message_id,reply_version:refs.reply_version};
  const bad = await s.request(path,{ ...op(row,'SUPPRESS'),...linked,reply_version:45 });
  assert.equal(bad.status,409);
  await s.api(path,{ ...op(row,'SUPPRESS'),...linked });
  const stale = await s.request(path,op(row,'RESTORE'));
  assert.equal(stale.status,409);
  await s.send('我喜欢喝什么？');
  assert.doesNotMatch(JSON.stringify(s.context()),/咖啡/);
  assert.deepEqual((await s.api('memory-recall')).assets,[]);
  assert.doesNotMatch(JSON.stringify(await s.api(detail)),/咖啡/);
  const c = (await s.api('memory-controls?character_id='+s.role.character_id)).controls[0];
  assert.equal(c.kind,'SUPPRESS');
  await s.api('memory-controls/'+c.control_id+'/release',{
    expected_version:c.version, expected_control_revision:(await s.preference()).control_revision });
  await s.send('我喜欢喝什么？',await s.open());
  assert.match(s.sent().join(''),/咖啡/);
});

test('T63 禁止主动提起不影响明确查询，解除后不再打开旧机会', async t => {
  const s = await session(t);
  await s.enroll();
  await s.send('下次继续改简历第一段');
  const [row] = await assets(s);
  const path='relationship-assets/'+row.asset_id+'/usage';
  await s.api(path,op(row,'NO_PROMPT'));
  assert.equal((await s.send('我回来了',await s.open())).memory_presentation,undefined);
  await s.send('继续改简历第一段',await s.open());
  assert.match(s.sent().join(''),/第一段/);
  await s.api(path,op((await assets(s))[0],'ALLOW_PROMPT'));
  assert.equal((await s.send('我回来了',await s.open())).memory_presentation,undefined);
});

test('清除预览绑定范围和当前依赖，提交只清该角色且原历史可见',async t=>{
  const s=await session(t);
  await s.enroll();
  await s.send('我爱喝咖啡');
  const b=(await s.api('characters',{name:'小池'})).character;
  await s.send('我喜欢喝茶',await s.open(b.character_id));
  const input={scope:'CHARACTER',character_id:s.role.character_id};
  const preview=()=>s.api('memory-clear/preview',input);
  const before=await preview();
  assert.equal(before.affected.assets,1);
  await s.send('我喜欢游泳');
  const commit=p=>s.request('memory-clear/commit',{...input,confirm:true,impact_version:p.impact_version,preview_token:p.preview_token});
  assert.equal((await commit(before)).status,409);
  assert.equal((await assets(s)).length,2);
  const done=await commit(await preview());
  assert.equal(done.status,200);
  assert.ok(done.data.deletion_job.deletion_job_id);
  assert.equal((await assets(s)).length,0);
  assert.equal((await s.api('relationship-assets?character_id='+b.character_id)).assets.length,1);
  assert.match(JSON.stringify((await s.api('conversations/'+s.first.conversation_id+'/messages')).messages),/咖啡/);
  await s.send('我爱喝咖啡');
  assert.equal((await assets(s)).length,0);
});
