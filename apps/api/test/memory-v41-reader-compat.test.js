'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {session}=require('./support/memory-v41-session');

test('T74 不具备新类别能力的列表、时间线与引用只呈现安全兼容记录',async t=>{
  const s=await session(t);
  await s.preference({enabled:true});
  await s.send('我喜欢喝茶');
  await s.enroll(['Q2','Q7']);
  await s.send('我喜欢喝咖啡');
  await s.send('下次继续改简历第二段');
  const response=await s.send('我爱喝咖啡吗？',await s.open());
  const path='messages/'+response.assistant_message.message_id+'/memory-references';
  assert.match(JSON.stringify(await s.readAs(path,true)),/咖啡/u);
  assert.doesNotMatch(JSON.stringify(await s.readAs(path,false)),/咖啡|asset_id|control_revision/u);
  for(const group of ['relationship-assets','memory-recall','timeline']){
    const old=await s.readAs(group,false);
    assert.match(JSON.stringify(old),/饮品偏好：茶/u,group);
    assert.doesNotMatch(JSON.stringify(old),/咖啡|第二段|continuation_revision|control_revision|allowed_actions|scope_token/u,group);
    assert.match(JSON.stringify(await s.readAs(group,true)),/第二段/u,group);
  }
  assert.equal((await s.readAs('relationship-assets',false)).upgrade_required,true);
  const greeting=await s.send('我回来了',await s.open());
  const local='messages/'+greeting.assistant_message.message_id+'/memory-references';
  assert.match(JSON.stringify(await s.readAs(local,true)),/第二段/u);
  assert.equal((await s.request(local,undefined,'GET',undefined,false)).status,404);
});

async function projection(t){
  const s=await session(t);
  for(const [key,value] of Object.entries({QIYU_MEMORY_V3_MODE:'active',QIYU_MEMORY_V3_ACCOUNTS:s.accountId,QIYU_MEMORY_V3_RECALL:'on'})){
    const old=process.env[key];
    process.env[key]=value;
    t.after(()=>{if(old==null)delete process.env[key];else process.env[key]=old;});
  }
  await s.enroll();
  const id=randomUUID(),thread_id=randomUUID();
  s.store.characters.set(id,{...s.store.characters.get(s.role.character_id),character_id:id});
  const item={account_id:s.accountId,character_id:id,state:'ACTIVE',asset_id:randomUUID(),type:'PREFERENCE',
    origin:'USER_CONFIRMED',value:{fact_key:'topic:test'},version:2,display_text:'合成项目'};
  s.store.assets.set(item.asset_id,item);
  const row={asset_id:item.asset_id,asset_version:'2',display_text:item.display_text,thread_id,version:2};
  const stale={...row,display_text:'已撤销的内容',asset_version:'1'};
  s.store.loadMemoryV3Recall=async()=>({topicAssets:[],threads:[]});
  s.store.listMemoryTopics=async()=>[{topic_key:'goals',entries:[row,stale]}];
  s.store.listMemoryThreads=async()=>[row];
  s.store.listMemoryThreadEntries=async()=>[row,stale];
  const query='?character_id='+id;
  return {s,item,topics:'memory-topics'+query,threads:'memory-threads'+query,detail:'memory-threads/'+thread_id+query};
}
test('T74 专题和事件线索只保留当前版本且获准展示的正文；停用后旧端和新版均不可读',async t=>{
  const {s,item,topics,threads,detail}=await projection(t);
  for(const path of [topics,threads,detail]){
    const out=JSON.stringify(await s.api(path));
    assert.match(out,/合成项目/u);
    assert.doesNotMatch(out,/已撤销的内容/u);
  }
  await s.api('relationship-assets/'+item.asset_id+'/usage',{action:'SUPPRESS',expected_version:2,
    expected_control_revision:s.store.memoryV41State.get(s.accountId).revision});
  for(const header of [false,true]){
    assert.deepEqual((await s.readAs(topics,header)).topics,[]);
    assert.deepEqual((await s.readAs(threads,header)).threads,[]);
    assert.equal((await s.request(detail,undefined,'GET',undefined,header)).status,404);
  }
});
test('T74 线索当前阶段不可用时不回退到历史阶段，旧端不串另一角色',async t=>{
  const {s,item,topics,threads,detail}=await projection(t);
  item.character_id=s.role.character_id;
  assert.equal((await s.request(detail)).status,404);
  assert.deepEqual((await s.api(topics)).topics,[]);
  assert.deepEqual((await s.api(threads)).threads,[]);
});
