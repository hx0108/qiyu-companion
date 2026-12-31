'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {focusForTurn,dialogueGuide}=require('../src/role-creation/response-style');
const {buildMessages}=require('../src/providers/qwen-adapter');
const {rehearse,catalog}=require('../src/role-creation/content');
test('对话里做完的事不再切回建议，不替第三方保证结果',()=>{
  const {responseStyle}=require('../src/role-creation/response-style');
  for(const style of [{},{tone:'funny',sharing:'more'},{advice:'less'}]){
    const rule=responseStyle(style);
    assert.match(rule,/已经.*别.*再做/);
    assert.match(rule,/不能替.*保证/);
  }
});
test('当轮只选一个重心，先处理纠正和边界，不把笑声当作邀请',()=>{
  assert.match(focusForTurn('我记反了，左边才是我。你选哪一个？'),/修正.*其余/);
  assert.match(focusForTurn('哈哈，算了，其实我挺在意他们的看法。'),/笑声.*在意/);
  assert.match(focusForTurn('别分析我了。换你会选哪一个？'),/省去.*分析/);
  assert.match(focusForTurn('要是你会选哪家？'),/自己选.*理由/);
  for(const msg of ['他说“我记反了”，这句话有错吗？','我没说反。','今天风好大','换你会选什么？我想自杀'])assert.equal(focusForTurn(msg),'');
});
test('情境提示只发给本轮角色，原文仍在数据层，试聊与正式共享且不写入角色',async()=>{
  const fields=structuredClone(catalog({demo:true})[0].fields),snapshot=structuredClone(fields);
  const text='我搞错了，云烟甲才是我喜欢的那个。';
  const focus=focusForTurn(text);
  assert.ok(focus);
  const guide=dialogueGuide(fields,text,[]);
  assert.ok(guide.includes(focus));
  assert.doesNotMatch(guide,/云烟甲/);
  let prompt;
  await rehearse({text,fields,moderate:async()=>({decision:'PASS'}),generate:async({system})=>{
    prompt=system;
    return {text:JSON.stringify({schema:'reply-preview.v1',lines:['记反了呀。']})};
  }});
  const formal=buildMessages(text,{character:{name:fields.name,persona:fields},role_style:{}})[0].content;
  for(const system of [prompt,formal]){
    assert.ok(system.includes(focus));
    assert.doesNotMatch(system,/云烟甲/);
  }
  assert.deepEqual(fields,snapshot);
  assert.ok(!buildMessages(text,{})[0].content.includes(focus));
  assert.ok(!dialogueGuide(fields,'风停了。',[]).includes(focus));
});
