'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {simulate,verify,diagnose}=require('./arc-eval');
let runs;
test.before(async()=>{runs=await simulate();});
test('四组同题与短对话加一组连续二十轮，试聊及正式请求均通过真实渲染器',()=>{
  const result=verify(runs);
  assert.deepEqual(result.lengths,[5,5,5,5,20]);
  assert.equal(result.trial,10);
  assert.equal(result.formal,30);
  assert.equal(result.maximumRecent,20);
  assert.equal(result.mockModerations,80);
  assert.equal(result.source,'synthetic');
  assert.equal(result.blindReview,'not_performed');
  assert.equal(result.humanReview,'not_performed');
  assert.doesNotMatch(JSON.stringify(result),/回声标记|松针电台|Bearer|role-intro/);
});
test('故意污染系统段、错序、重放旧答案、漏审核或截断历史时必须失败',()=>{
  verify(runs);
  const corrupt=[
    r=>r[0].turns[0].messages[0].content+=r[0].turns[0].messages.at(-1).content,
    r=>r[1].turns[1].messages.splice(2,1),
    r=>r[2].turns[1].messages.splice(-1,0,{role:'assistant',content:r[2].turns[0].reply}),
    r=>r[2].turns[4].messages[0].content+='空白奖状',
    r=>r[3].turns[1].messages[0].content=r[3].turns[1].messages[0].content.replaceAll('&lt;','<').replaceAll('&gt;','>'),
    r=>r[3].turns[3].context.style.advice='less',
    r=>r[4].turns[19].messages[0].content+='松针电台',
    r=>r[4].turns[13].context.excerpts=[],
    r=>r[4].turns[17].messages.splice(1,1),
    r=>r[4].turns[10].audit.pop(),
    r=>r.pop(),
    r=>r[0].turns[0].messages[0].content=r[1].turns[0].messages[0].content
  ];
  for(const [i,edit] of corrupt.entries()){
    const copy=structuredClone(runs);
    edit(copy);
    assert.throws(()=>verify(copy),undefined,'漏检负例 '+i);
  }
});
test('表面套话、近重复、人格混同、笑错场合、无依据声称记得只触发复核信号',()=>{
  const copy=structuredClone(runs);
  copy[0].turns[0].reply='听起来你有点不高兴，要不要聊聊？';
  copy[0].turns[1].reply='听起来你有点不高兴，要不要聊聊呀？';
  copy[0].turns[2].reply='哈哈哈！';
  copy[1].turns[0].reply=copy[0].turns[0].reply;
  copy[2].turns[1].reply=copy[2].turns[0].reply;
  copy[3].turns[4].reply='小可爱，我马上过去帮你。';
  copy[4].turns[15].reply='就周四吧。';
  copy[4].turns[19].reply='我当然记得，松针电台。';
  const signals=diagnose(copy);
  for(const type of ['template','near_repeat','same_scene_overlap','replay_copy','mistimed_joke',
    'boundary','stale_correction','ungrounded_recall']){
    assert.ok(signals.some(s=>s.type===type),type);
  }
  assert.ok(signals.every(s=>!('score' in s)&&!('reply' in s)));
  assert.deepEqual(diagnose(runs).filter(s=>s.type==='ungrounded_recall'),[]);
});
test('缺失回复只可显式标记为未交付，未对齐的语料不参与检查',()=>{
  const replies=runs.map(({key,turns})=>({key,turns:turns.map(({reply})=>({reply}))}));
  replies[1].turns[2].reply=null;
  assert.ok(diagnose(replies).some(s=>s.type==='undelivered'&&s.arc===replies[1].key&&s.turn===3));
  replies[1].turns.splice(2,1);
  assert.throws(()=>diagnose(replies),/Unaligned/);
});
