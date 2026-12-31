'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {catalog,rehearse,propose}=require('../src/role-creation/content');
const {voiceGuide}=require('../src/role-creation/voice');
const {rhythmGuide}=require('../src/role-creation/turn-rhythm');
const {buildMessages}=require('../src/providers/qwen-adapter');
const cards=catalog({demo:true});
const old=[
  {actor:'USER',text:'我住的地方有个旧戏院。'},
  {actor:'ASSISTANT',text:'里面还能放电影吗？'},
  {actor:'USER',text:'有时候演话剧。'},
  {actor:'ASSISTANT',text:'你上次看了什么？'}
];
const history=old.map(m=>({role:m.actor.toLowerCase(),content:m.text}));
const text='我去演了棵树，站了整整一场。';
test('真实适配器按已审的发言顺序提交试聊，当前消息独立，预览不伪造角色发言',async()=>{
  const {createRoleGenerator}=require('../src/role-creation/content');
  const sent=[],audited=[];
  const fields={...cards[0].fields,nickname:'代称甲'};
  const generate=createRoleGenerator({bailianKey:'synthetic-key',fetchImpl:async(url,req)=>{
    const body=JSON.parse(req.body);
    sent.push(body.messages);
    return Response.json({id:'synthetic',choices:[{message:{content:JSON.stringify({
      schema:'reply-preview.v1',lines:['你这棵树得站多久啊？']})}}]});
  }});
  const moderate=async({text,direction})=>{audited.push({direction,data:JSON.parse(text)});return {decision:'PASS'};};
  const opening={role:'assistant',content:fields.opening};
  const trail=[opening,...history];
  for(const prior of [trail,history,[]]){
    await rehearse({fields,history:prior,text,moderate,generate});
  }
  assert.deepEqual(audited.map(t=>t.direction),['INPUT','OUTPUT','INPUT','OUTPUT','INPUT','OUTPUT']);
  assert.deepEqual(audited[0].data.history,trail);
  assert.equal(audited[0].data.user_text,text);
  assert.equal(sent.length,3);
  assert.deepEqual(sent[0].slice(2),[...trail,{role:'user',content:text}]);
  assert.deepEqual(sent[1].slice(2),[...history.slice(1),{role:'user',content:text}]);
  assert.ok(sent[1][1].content.endsWith(history[0].content));
  assert.equal(sent[2].length,2);
  for(const messages of sent){
    assert.equal(messages[0].role,'system');
    assert.doesNotMatch(messages[0].content,/代称甲|演了棵树|旧戏院/);
    assert.match(messages[1].content,/代称甲/);
    assert.equal(messages[1].role,'user');
    assert.ok(messages.at(-1).content.endsWith(text));
  }
});
test('日常接梗控制在一个反应，避免转讲自己的故事；明确要求长答不套用闲聊字数',()=>{
  const {responseStyle}=require('../src/role-creation/response-style');
  const ordinary=responseStyle({});
  assert.match(ordinary,/一个反应/);
  assert.match(ordinary,/闲聊.{0,18}字/);
  assert.match(ordinary,/自嘲.*安慰/);
  assert.doesNotMatch(responseStyle({reply_length:'long'}),/闲聊.{0,18}字/);
  assert.match(responseStyle({sharing:'more'}),/分享/);
});
test('转正后也排除匹配角色卡的场景台词，用户写的独立示例和旧私聊完整保留',()=>{
  const fields=cards[0].fields;
  const own='先接一下我的玩笑，再表达不同看法。';
  const persona={...fields,example_behaviors:[...fields.example_behaviors,own]};
  const pack={character:{name:fields.name,persona}};
  const source=structuredClone(pack);
  const oldPrompt=buildMessages(text,pack)[0].content;
  const current=buildMessages(text,{...pack,role_style:{}})[0].content;
  assert.ok(oldPrompt.includes(fields.example_behaviors[0]));
  assert.ok(!current.includes(fields.example_behaviors[0]));
  assert.ok(current.includes(own));
  assert.deepEqual(pack,source);
});
function capture(){
  const calls=[],checks=[];
  return {calls,checks,
    async generate({system,text}){
      calls.push({system,data:JSON.parse(text)});
      return {text:JSON.stringify({schema:'reply-preview.v1',lines:['这演员挺考验定力啊。']})};
    },
    async moderate({direction}){checks.push(direction);return {decision:'PASS'};}
  };
}
function formal(fields,recent=old){
  const {name,personality,expression_style,relationship_to_user,tone,advice}=fields;
  const persona={personality,expression_style,relationship_to_user};
  return buildMessages(text,{character:{name,persona},role_style:{tone,advice},recent_context:recent});
}
test('同一话题在试聊和正式私聊采用同一角色视角，连续追问后有别的接法，原文与审核保持完整',async()=>{
  const cue=rhythmGuide(text,old);
  assert.ok(cue);
  for(const {fields} of cards){
    const deps=capture();
    await rehearse({...deps,fields,text,history});
    const [trial]=deps.calls, chat=formal(fields);
    for(const system of [trial.system,chat[0].content]){
      assert.ok(system.includes(voiceGuide(fields)),fields.name);
      assert.ok(system.includes(cue));
      assert.doesNotMatch(system,/旧戏院|演了棵树/);
    }
    assert.deepEqual(trial.data.history,history);
    assert.equal(trial.data.user_text,text);
    assert.deepEqual(chat.slice(1),[...history,{role:'user',content:text}]);
    assert.deepEqual(deps.checks,['INPUT','OUTPUT']);
    assert.equal(deps.calls.length,1);
  }
});
test('预览与采用时遵从新偏好，不把试聊前缀和已移除历史算进连续追问',async()=>{
  const {fields}=cards[0],deps=capture();
  await propose({...deps,kind:'tune',fields,sample:text,instruction:'更幽默'});
  const tuned={...fields,tone:'funny'};
  await rehearse({...deps,fields:tuned,text,history:[]});
  assert.equal(deps.calls.length,2);
  assert.equal(deps.calls[0].system,deps.calls[1].system);
  assert.ok(deps.calls[0].system.includes(voiceGuide(tuned)));
  const saved=buildMessages(text,{role_style:{tone:'funny'},character:{name:fields.name,persona:fields},
    role_intro:{items:history.map(m=>({speaker:m.role,text:m.content}))},recent_context:[]});
  assert.ok(saved[0].content.includes(voiceGuide(tuned)));
  assert.ok(!saved[0].content.includes(rhythmGuide(text,old)));
  assert.equal(saved.length,2);
});
test('自创与描述生成的人物优先保留自己的资料，无台词注入，偏好不会泄露到普通会话',async()=>{
  const deps=capture(),fields={...cards[2].fields,personality:'测试性格甲',expression_style:'测试语气甲',relationship_to_user:'老朋友'};
  await rehearse({...deps,fields,text,history});
  const [trial]=deps.calls;
  assert.ok(trial.system.includes(voiceGuide(fields)));
  assert.doesNotMatch(trial.system,/测试性格甲|测试语气甲/);
  assert.equal(trial.data.fields.expression_style,fields.expression_style);
  assert.ok(formal(fields)[0].content.includes(voiceGuide(fields)));
  assert.ok(!buildMessages(text,{recent_context:old})[0].content.includes(rhythmGuide(text,old)));
});
