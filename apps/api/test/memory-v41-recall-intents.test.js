'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {session}=require('./support/memory-v41-session');
const {lifeEventsForContext,planRecall}=require('../src/domain/memory-v41-recall');
const {rankAssetsForContext}=require('../src/app');
const scope=require('../src/domain/memory-v41-scope');

async function setup(t,options={}) {
  const s=await session(t,options);
  await s.enroll();
  s.probe=async text=>{
    await s.send(text,await s.open());
    return s.sent().join('');
  };
  s.legacy=(asset_id,display_text,value={},type='development_note')=>{
    const row={asset_id,account_id:s.accountId,character_id:s.role.character_id,version:1,state:'ACTIVE',
      type,display_text,value,index_state:'PENDING',created_at:'2026-01-01T00:00:00Z'};
    s.store.assets.set(asset_id,row);
    return row;
  };
  return s;
}

test('T58 工作倾诉包含上班受挫，但不把天气、气氛、别人的疲劳或其他话题当本人工作倾诉',async t=>{
  const s=await setup(t);
  await s.send('以后我抱怨工作时，先让我说完');
  for(const text of ['今天开会气死我了','今天上班受了好多委屈','今天工作真烦','同事又催我交报告了，真是心累']){
    assert.match(await s.probe(text),/先听/,text);
    assert.equal(s.context().memory_decision.action,'ADAPT');
  }
  for(const text of ['今天开会讨论天气','开会气氛很好','我同事今天工作很累','今天的工作很顺利。下班后跑步真累',
    '这周工作不累','开会没什么好烦的','今天上班一切都好'])assert.equal(await s.probe(text),'',text);
});

test('T58/T59 当前求助与明确方式覆盖工作倾诉，不取消长期要求',async t=>{
  const s=await setup(t);
  await s.send('以后我抱怨工作时，先听我说完再给建议');
  for(const help of ['给我两条建议吧','这次我想听听你的建议','能帮我想想办法吗','我该怎么做','你帮我分析一下','先别分析','让我说完就好']){
    assert.equal(await s.probe('今天工作很烦，'+help),'',help);
  }
  assert.match(await s.probe('今天又加班了，累死了'),/先听/);
  assert.equal((await s.api('relationship-assets')).assets.length,1);
});

test('T59 本轮说详细点不会混入永久简短要求，下一次普通查询仍恢复',async t=>{
  const s=await setup(t);
  await s.send('以后回答简短一点');
  assert.match(await s.probe('跟我讲讲怎么收拾桌面'),/简短/);
  for(const text of ['这次请详细一点讲给我听','这回说得细致些','能不能展开讲讲如何整理笔记']){
    assert.equal(await s.probe(text),'',text);
  }
  assert.match(await s.probe('介绍一下毛笔'),/简短/);
});

test('T60 明确本轮不列步骤、无关场景、暂缓话题不消耗弱反馈，相同任务仅一次',async t=>{
  const s=await setup(t,{reply:()=> '先列出目标，再排时间。'});
  await s.send('帮我拆解工作任务');
  await s.send('刚才你把事情分成两步，对我有用');
  for(const text of ['今天先不聊这个，任务从哪里下手下次再看','装修厨房从哪里下手','一堆任务从哪里下手，这次不用列步骤']){
    assert.equal(await s.probe(text),'',text);
  }
  assert.match(await s.probe('一堆任务从哪里下手'),/分步/);
  assert.equal(await s.probe('一堆任务从哪里下手'),'');
});

test('T63/T64 咖啡主题禁提也拦拿铁、时段限制、旧别名与重复回写，其他饮品可正常使用',async t=>{
  const s=await setup(t);
  await s.send('我喜欢喝拿铁');
  await s.send('我晚上不喝咖啡');
  await s.send('我喜欢喝茶');
  s.legacy('old','我喜欢喝美式',{fact_key:'v2:preference:美式',fact_value:'like'});
  await s.send('以后别再提咖啡了');
  const ask=await s.probe('我平时爱喝什么？');
  assert.match(ask,/喝茶/);
  assert.doesNotMatch(ask,/咖啡|拿铁|美式/);
  assert.equal(await s.probe('我晚上能喝拿铁吗'),'');
  await s.send('我喜欢喝热美式',await s.open());
  assert.equal(await s.probe('我之前喜欢喝美式吗'),'');
  assert.ok(!(await s.api('relationship-assets')).assets.some(a=>a.display_text==='我喜欢喝热美式'));
});

test('T64 单条偏好停用不等于全品类禁提，另一条限制不得被误删',async t=>{
  const s=await setup(t);
  await s.send('我喜欢喝咖啡');
  await s.send('我晚上不喝咖啡');
  const row=(await s.api('relationship-assets')).assets.find(a=>a.display_text==='我喜欢喝咖啡');
  await s.api('relationship-assets/'+row.asset_id+'/usage',{action:'SUPPRESS',expected_version:row.version,
    expected_control_revision:row.control_revision});
  assert.equal(await s.probe('我喜欢喝咖啡吗'),'我晚上不喝咖啡');
});

test('T64 管理页停用单条后不能改从相同旧版事实回流，另一种饮品不受影响',async t=>{
  const s=await setup(t);
  await s.send('我喜欢喝咖啡');
  const [row]=(await s.api('relationship-assets')).assets;
  s.legacy('duplicate','我喜欢喝咖啡');
  s.legacy('other','我喜欢喝茶');
  await s.api('relationship-assets/'+row.asset_id+'/usage',{action:'SUPPRESS',expected_version:row.version,
    expected_control_revision:row.control_revision});
  assert.equal(await s.probe('我喜欢喝什么'), '我喜欢喝茶');
});

test('T63/T64 旧版面试事实及同主题目标受禁提约束，禁止主动时仍可本人点名提问',async t=>{
  const s=await setup(t);
  const legacy=s.legacy('a','我准备星野面试');
  s.legacy('b','我准备木槿面试');
  await s.send('我最近的目标是准备面试');
  await s.send('以后别主动问面试结果');
  assert.match(await s.probe('星野面试到哪步了'),/星野/);
  assert.equal(scope.suppressed(s.store,legacy,'PROMPT'),true);
  await s.send('以后别再提星野了');
  assert.equal(await s.probe('星野面试到哪步了'),'');
  assert.match(await s.probe('木槿面试到哪步了'),/木槿/);
  await s.send('以后别再提面试了');
  assert.doesNotMatch(await s.probe('最近在忙什么'),/面试|星野|木槿/);
  assert.equal(await s.probe('木槿面试结果怎么样了？'),'');
});

test('T64 旧投影标题属于受限主题时，底层通用标题不能放行',async t=>{
  const s=await setup(t);
  const a=s.legacy('a','这件事安排好了',{},'life_event');
  s.store.lifeEvents.set('e',{event_id:'e',version:1,account_id:s.accountId,character_id:s.role.character_id,
    current_asset_id:a.asset_id,asset_version:1,domain:'REAL_LIFE',status:'PLANNED',title:'星野面试'});
  const read=()=>lifeEventsForContext(s.store,s.accountId,s.role.character_id,'星野面试怎么样');
  assert.equal(read().length,1);
  await s.send('别再提星野了');
  assert.deepEqual(read(),[]);
});

test('T66 焦点原本是两家公司，禁止使用一家不能让指代自动绑定另一家',async t=>{
  const s=await setup(t);
  await s.send('我准备星野面试');
  await s.send('我准备木槿面试');
  await s.send('别再提星野了');
  const c=await s.open();
  await s.send('星野和木槿两场面试各怎么样了',c);
  assert.match(s.sent().join(''),/木槿/);
  assert.doesNotMatch(s.sent().join(''),/星野/);
  await s.send('那场后来怎么样了',c);
  assert.deepEqual(s.sent(),[]);
  assert.doesNotMatch(JSON.stringify(s.context().memory_decision),/木槿|星野/);
});

test('T59/T66 先不聊、今天不改和不想继续不会误取接续节点，之后点名仍可用',async t=>{
  const s=await setup(t);
  await s.send('下次来继续改简历第二段');
  for(const text of ['今天先不聊这个，继续改简历第二段的事先放放','继续改简历第二段？今天不想改了']){
    assert.equal(await s.probe(text),'',text);
  }
  assert.match(await s.probe('继续改简历第二段'),/第二段/);
  // “不想继续” exits at the safety gate before retrieval. Do not bypass
  // that gate to simulate an ordinary chat dispatch.
  assert.equal(planRecall('我今天不想继续改简历第二段了').park,true);
});

test('T64/T81 被禁提的公司不能通过不含面试一词的追问送向量或带回其他公司',async t=>{
  const s=await setup(t);
  await s.send('我准备星野面试');
  await s.send('别再提星野了');
  const row=s.legacy('note','一起种花');
  row.index_state='READY';
  const identity={provider:'synthetic',modelVersion:'v1',dimensions:2,preprocessingVersion:'local'};
  let calls=0;
  const provider={...identity,embed:async()=>{calls++;return [1,0];}};
  s.store.memoryV41VectorPolicy={...identity,allowed:true};
  s.store.rankActiveAssetsByVector=async()=>[{asset_id:row.asset_id,version:1,score:0.99}];
  const query=text=>rankAssetsForContext(s.store,s.accountId,s.role.character_id,text,provider);
  assert.deepEqual(await query('星野后来怎么样了？'),[]);
  assert.equal(calls,0);
  assert.deepEqual((await query('之前学过什么园艺？')).map(a=>a.asset_id),['note']);
  assert.equal(calls,1);
});
