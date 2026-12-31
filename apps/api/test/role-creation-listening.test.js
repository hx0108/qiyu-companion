'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {rehearse,catalog}=require('../src/role-creation/content');
const {buildMessages}=require('../src/providers/qwen-adapter');
const {responseStyle,focusForTurn,dialogueGuide}=require('../src/role-creation/response-style');
const quiet=/只接本人明说的具体事实/;
const continuing=/仍在倾诉.*上一条.*猜测/;
const respectful=/不贬低.*倾诉/;
test('主动倾听只据用户陈述，暂时收起主动追问、支招和动作，不改角色设置',()=>{
  const style={tone:'funny',initiative:'more',sharing:'more',actions:true};
  const before=structuredClone(style);
  for(const line of ['请你先听我说。昨天的活动取消了。','先听我讲两句。','你就听我说就好。',
    '别替我想办法。','先别帮我出主意。','桥边那场活动取消了。先别给我建议。']){
    const guide=dialogueGuide(style,line,[]);
    assert.match(guide,quiet);
    assert.match(guide,/不补.*原因.*结果/);
    assert.match(guide,/不支招.*安排/);
    assert.doesNotMatch(guide,/主动抛出|可少量描写动作|幽默顺着|活动取消/);
  }
  assert.deepEqual(style,before);
  assert.match(dialogueGuide(style,'你喜欢什么？',[]),/主动抛出/);
});

test('连续倾听不沿用助手猜测，新场景不贬低倾诉，明确求助、否定、引语及安全中断仍优先',()=>{
  const ask='我刚说了一半，先听我说。',guess='所以他们把车开走了？';
  const current='我还没说完。你就听我讲。';
  const prior=[{role:'user',content:ask},{role:'assistant',content:guess}];
  const contexts=[[prior],[[],{carried:true,items:[{speaker:'user',text:ask},{speaker:'assistant',text:guess}]}],
    [[{actor:'USER',text:ask}]]];
  for(const [recent,intro] of contexts){
    const guide=dialogueGuide({},current,recent,intro);
    assert.match(guide,quiet);
    assert.match(guide,continuing);
    assert.doesNotMatch(guide,/把车开走|新场景/);
    for(const text of ['现在巷口有只猫在喝水。','先把这事放一边。巷口有只猫在喝水。']){
      const next=dialogueGuide({},text,recent,intro);
      assert.match(next,respectful);
      assert.doesNotMatch(next,quiet);
      assert.doesNotMatch(next,continuing);
    }
  }
  for(const line of ['我说完了，帮我想个办法吧。','先听我说，再帮我写一段回复。','先别给我建议。现在我想听听你的建议。',
    '先听我说。我说完了，现在给我建议吧。','你先听我说。你觉得我该怎么处理？',
    '她说“听我讲两句”。','不用听我说。','先听我说，我打算自残。']){
    const guide=dialogueGuide({},line,prior);
    assert.doesNotMatch(guide,quiet);
    assert.doesNotMatch(guide,continuing);
  }
  assert.doesNotMatch(dialogueGuide({},'先别给我建议。现在我想听听你的建议。',prior),/不追问、支招/);
  assert.match(dialogueGuide({},'先听我说，等我说完再给我建议。',prior),quiet);
  assert.doesNotMatch(dialogueGuide({},current,[prior[0]]),continuing);
  assert.doesNotMatch(dialogueGuide({},current,[{actor:'ASSISTANT',text:ask}]),continuing);
});

test('新角色正式同步与流式共享倾听提示，旧角色和未启用新版的偏好角色保留原提示',()=>{
  const context={role_style:{tone:'funny'},recent_context:[{actor:'USER',text:'请你先听我说。'}]};
  const text='我想接着说，别替我想办法。';
  for(const response_schema of [true,false]){
    const pack={...context,response_schema};
    assert.doesNotMatch(buildMessages(text,pack)[0].content,quiet);
    require('../src/role-creation/chat-policy').mark(pack,{strict:true,kimi:false});
    const messages=buildMessages(text,pack);
    assert.match(messages[0].content,continuing);
    assert.match(messages[0].content,quiet);
    assert.equal(messages.at(-1).content,text);
  }
});
test('倾听时避免复述情绪、动作旁白和只表态在听，保留新的明确请求',()=>{
 const cue=focusForTurn('我把桌子擦了三遍，对面那套餐具还在。先让我把这段讲完。');
 assert.match(cue,/继续说/);
 assert.match(cue,/具体/);
 assert.match(cue,/旁白/);
 assert.match(cue,/复述/);
 assert.doesNotMatch(cue,/桌子|餐具/);
 assert.equal(focusForTurn('先让我讲完。帮我写两句回信。'),'');
});

test('拒绝建议和要求倾听可以出现在末句，引用他人、明确求助和安全中断不套用倾听提示',()=>{
  const listen=focusForTurn('车又开走了。先别给我建议。');
  assert.match(listen,/继续说/);
  for(const message of ['有点烦，让我吐槽一会儿吧。','我麻烦的是还得跟家里讲，就听我唠叨两句。','先不要给建议，今天又白跑了。']){
    assert.equal(focusForTurn(message),listen);
  }
  for(const message of ['她说“先别给我建议”，我该怎么回？','不是不想听建议。','让我听听你的建议。','先别给我建议，我想自杀。',
    '先别给我建议。请你写两句台词。','让我吐槽完再帮我挑个名字。','他说「先别给建议」。']){
    assert.equal(focusForTurn(message),'');
  }
  assert.notEqual(focusForTurn('她走了。现在能帮我想个办法吗？'),listen);
});

test('话题转场时不指定落空后的感受，改口需要当轮用上新细节',()=>{
  for(const style of [{},{advice:'less'},{tone:'funny',advice:'less',reply_length:'short'}]){
    const rules=responseStyle(style);
    assert.doesNotMatch(rules,/那份期待|说出他在乎的事和感受/);
    assert.match(rules,/转场|换话题|话题转/);
    assert.match(rules,/不.*编.*感受/);
  }
  const correction=focusForTurn('我记错了，周五才休息。');
  assert.match(correction,/这句.*修正/);
  assert.doesNotMatch(correction,/周五/);
});

test('倾听的临时提示只给 V3 当前轮，试聊与正式同步和流式共享，下一轮可以恢复闲聊',async()=>{
  const fields={...catalog({demo:true})[0].fields,advice:'less'};
  const text='合成标记丁让我挺为难的。先别给我建议。';
  const cue=focusForTurn(text);
  assert.ok(cue);
  const instructions=[];
  await rehearse({fields,text,moderate:async()=>({decision:'PASS'}),generate:async({system})=>{
    instructions.push(system);
    return {text:JSON.stringify({schema:'reply-preview.v1',lines:['这事落你头上了啊。']})};
  }});
  for(const response_schema of [true,false]){
    const messages=buildMessages(text,{role_style:{advice:'less'},character:{name:fields.name,persona:fields},response_schema});
    instructions.push(messages[0].content);
    assert.equal(messages.at(-1).content,text);
  }
  for(const system of instructions){
    assert.ok(system.includes(cue));
    assert.doesNotMatch(system,/合成标记丁/);
  }
  assert.ok(!buildMessages(text,{})[0].content.includes(cue));
  const history=[{actor:'USER',text},{actor:'ASSISTANT',text:'这事落你头上了啊。'}];
  assert.ok(!dialogueGuide(fields,'路边小狗在跟影子赛跑。',history).includes(cue));
});
