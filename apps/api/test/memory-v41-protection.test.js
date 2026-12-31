'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {session}=require('./support/memory-v41-session');

async function legacy(t) {
  const s=await session(t);
  const item=await s.send('我喜欢喝咖啡');
  const [candidate]=(await s.api('memory-candidates')).candidates;
  assert.ok(candidate?.candidate_id);
  assert.equal(candidate.source_message_id,item.user_message.message_id);
  return {...s,candidate};
}

test('T74 只清候选也收回拒绝快照，保留幂等摘要阻止再次执行',async t=>{
  const s=await legacy(t);
  const path='memory-candidates/'+s.candidate.candidate_id+'/reject';
  const body={expected_version:s.candidate.version};
  const request=()=>s.request(path,body,'POST','saved-reject');
  const rejected=await request();
  assert.equal(rejected.status,200);
  assert.match(JSON.stringify(rejected.data),/咖啡/u);
  for(const [key,item] of s.store.idempotency)s.store.idempotency.set(key,structuredClone(item));
  await s.enroll();
  const input={scope:'CHARACTER',character_id:s.role.character_id};
  const previous=s.accountId;
  const before=s.store.accounts.get(previous).revocation_epoch;
  const preview=await s.api('memory-clear/preview',input);
  assert.deepEqual(preview.affected,{assets:0,life_events:0,candidates:1});
  await s.api('memory-clear/commit',{...input,confirm:true,impact_version:preview.impact_version,preview_token:preview.preview_token});
  const replay=await request();
  assert.equal(replay.status,410);
  assert.doesNotMatch(JSON.stringify(replay.data),/咖啡/u);
  assert.ok(s.store.accounts.get(previous).revocation_epoch>before);
  assert.equal((await s.request(path,{},'POST','saved-reject')).status,409);
});

test('T71 回退停用新范围时，旧资产、旧上下文和旧写入不能绕过已有暂停',async t=>{
  const s=await session(t);
  await s.preference({enabled:true});
  await s.send('我喜欢喝咖啡');
  const [old]=(await s.api('relationship-assets')).assets;
  assert.ok(old && old.automatic_policy_version!=='v4.1');
  const p=await s.enroll();
  await s.preference({enabled:true,read_paused:true,expected_version:p.version});
  delete process.env.QIYU_MEMORY_V41_MODE;
  await s.send('我喜欢喝什么？',await s.open());
  assert.doesNotMatch(JSON.stringify(s.context()),/咖啡/u);
  assert.deepEqual((await s.api('memory-recall')).assets,[]);
  assert.deepEqual((await s.api('timeline')).entries,[]);
  const candidates=s.store.candidates.size;
  await s.send('我喜欢喝茶');
  assert.equal(s.store.assets.size,1);
  assert.equal(s.store.candidates.size,candidates);
  process.env.QIYU_MEMORY_V41_MODE='isolated';
  await s.send('刚才说了什么？');
  assert.doesNotMatch(JSON.stringify(s.context()),/我喜欢喝茶/u);
});

test('T71 模拟重新加载后仅有持久化隔离标记，按账号阻断旧路径',async t=>{
  const s=await session(t);
  await s.preference({enabled:true});
  await s.send('我喜欢喝咖啡');
  assert.equal(s.store.assets.size,1);
  s.store.memoryV41State.clear();
  s.store.memoryV41GuardedId=s.accountId;
  delete process.env.QIYU_MEMORY_V41_MODE;
  await s.send('我喜欢喝什么？',await s.open());
  assert.deepEqual(s.sent(),[]);
  await s.send('我喜欢喝茶');
  assert.equal(s.store.assets.size,1);
  assert.deepEqual((await s.api('memory-recall')).assets,[]);
});

for(const category of ['Q4','Q7','Q8'])test('T73 混合声明只删除 '+category+'，保留其他目标，整句不得回流',async t=>{
  const s=await session(t,{reply:()=> '先列出任务，再按期限排序。'});
  await s.enroll();
  await s.send('帮我拆解工作任务');
  await s.send('刚才你把事情分成两步，对我有用。以后我吐槽工作时先听我说完。下次继续改简历第二段');
  const rows=(await s.api('relationship-assets')).assets;
  assert.equal(rows.length,3);
  const target=rows.find(a=>a.category===category);
  const path='relationship-assets/'+target.asset_id;
  const preview=await s.api(path+'/deletion-impact');
  await s.api(path,{impact_version:preview.impact_version},'DELETE');
  const retained=(await s.api('relationship-assets')).assets;
  assert.equal(retained.length,2);
  for(const a of retained)assert.equal(a.source_status,'AVAILABLE',a.category);
  await s.send('最近怎么样');
  assert.doesNotMatch(JSON.stringify(s.context()),/对我有用/u);
  if(category!=='Q7'){
    await s.send('继续改简历第二段',await s.open());
    assert.match(s.sent().join(''),/第二段/u);
  }
});
