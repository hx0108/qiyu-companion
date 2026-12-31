'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {catalog,rehearse,propose}=require('../src/role-creation/content');
const profile=catalog({demo:true})[0].fields;
const line='我认真准备了好久，听见这句真有点委屈。';
const sample='我练了三个星期，上台还是跑了调。';
test('少讲道理和简短都保留关系线索，不带入提示词里的他人行为和示例事实',async()=>{
  const deps=capture();
  const fields={...profile,nickname:'小苏',reply_length:'short',advice:'less'};
  await rehearse({...deps,fields,text:'搬家翻到同桌写的信，心里有点空。'});
  const {system,data}=deps.prompts[0];
  assert.match(system,/保留.*想念.*谁/);
  assert.match(system,/不猜.*动机/);
  assert.doesNotMatch(system,/看得太快|熬了一整晚|同桌写的信|小苏/);
  assert.equal(data.fields.nickname,'小苏');
  assert.equal(data.user_text,'搬家翻到同桌写的信，心里有点空。');
});
test('表达失落时优先接住具体遭遇，幽默不拿对方开玩笑，明确问题和开心的消息仍可打趣',async()=>{
  const deps=capture();
  const fields={...profile,tone:'funny'};
  for(const text of ['认真排了一个月，今天演出取消了，有点委屈。','想起以前同桌，心里空落落的。','我不难过了！','我有点委屈，能帮我写封信吗？','上午终于拿到驾照了！']){
    await rehearse({...deps,fields,text});
  }
  for(const {system,data} of deps.prompts.slice(0,2)){
    assert.match(system,/这条先回应具体遭遇/);
    assert.match(system,/不拿对方开玩笑/);
    assert.doesNotMatch(system,/演出取消|以前同桌/);
    assert.ok(data.user_text);
  }
  for(const {system} of deps.prompts.slice(2)){
    assert.doesNotMatch(system,/这条先回应具体遭遇/);
    assert.match(system,/幽默顺着原句/);
  }
});
function capture(){
  const prompts=[],moderations=[];
  return {prompts,moderations,
    async generate({system,text}){
      prompts.push({system,data:JSON.parse(text)});
      return {text:JSON.stringify({schema:'reply-preview.v1',lines:[line]})};
    },
    async moderate({direction}){moderations.push(direction);return {decision:'PASS'};}
  };
}
test('同句预览与采用后使用同一表达约束，预览不夹带早先对话，撤销不遗留幽默指令',async()=>{
  const deps=capture();
  const options={...deps,fields:profile,kind:'tune',sample,instruction:'更幽默'};
  await propose(options);
  const history=[{role:'user',content:'合成旧消息'},{role:'assistant',content:'合成旧回复'}];
  await rehearse({...deps,fields:{...profile,tone:'funny'},text:sample,history});
  await rehearse({...deps,fields:profile,text:sample,history});
  const [preview,applied,restored]=deps.prompts;
  assert.deepEqual(preview.data.history,[]);
  assert.deepEqual(applied.data.history,history);
  assert.equal(preview.system,applied.system);
  assert.match(applied.system,/轻松.*原句|幽默.*原句/);
  assert.doesNotMatch(restored.system,/轻松.*原句|幽默.*原句/);
  assert.deepEqual(deps.moderations,['INPUT','OUTPUT','INPUT','OUTPUT','INPUT','OUTPUT']);
});
test('短回复与少说教叠加时保留关心和明确求助，不强行加入笑话或额外日常',async()=>{
  const deps=capture();
  const fields={...profile,tone:'funny',reply_length:'short',advice:'less',sharing:'more',initiative:'more'};
  await rehearse({...deps,fields,text:sample});
  const {system}=deps.prompts[0];
  assert.match(system,/一句.{0,12}字/);
  assert.match(system,/明确.{0,10}(求助|提问|建议)/);
  assert.match(system,/委屈|感受/);
  assert.doesNotMatch(system,/再加一句|再聊一件|另起话题/);
});
test('风格只接收枚举，用户角色资料始终停留在数据中，必要风险响应优先，不切断完整回答',async()=>{
  const deps=capture();
  const fields={...profile,advice:'less',nickname:'测试代称',occupation:'虚构职业甲',expression_style:'本句只归角色所有'};
  const result=await rehearse({...deps,fields,text:'请帮我想一句能当面说的话'});
  const {system,data}=deps.prompts[0];
  assert.doesNotMatch(system,/测试代称|虚构职业甲|本句只归角色所有|当面说的话/);
  assert.equal(data.fields.nickname,fields.nickname);
  assert.match(system,/安全.{0,10}优先/);
  assert.equal(result.reply,line);
  assert.equal(deps.prompts.length,1);
  assert.deepEqual(deps.moderations,['INPUT','OUTPUT']);
  await assert.rejects(rehearse({...deps,fields,text:'我现在要自残'}));
  assert.equal(deps.prompts.length,1);
});
test('偏好组合不改变角色身份，不把明确问题变成安慰，默认不要求职业比喻',async()=>{
  const deps=capture();
  await rehearse({...deps,fields:{...profile,actions:false,initiative:'less'},text:'最近你在做什么？'});
  const {system,data}=deps.prompts[0];
  assert.match(system,/职业.{0,15}比喻/);
  assert.match(system,/不加动作描写/);
  assert.match(system,/减少追问/);
  assert.equal(data.fields.occupation,profile.occupation);
});
