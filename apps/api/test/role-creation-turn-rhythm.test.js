'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {rhythmGuide}=require('../src/role-creation/turn-rhythm');

const pair=(question,answer)=>[{role:'user',content:question},{role:'assistant',content:answer}];
const official=history=>history.map(({role,content})=>({actor:role.toUpperCase(),text:content}));
const interview=[...pair('去逛了夜市。','吃什么了？'),...pair('一份凉皮。','好吃吗?')];
test('上一句已经笑着开头，接话换种起手，直接提问时也不照搬；不复述原消息',()=>{
  const previous=pair('把橘子当球传了。','哈哈，橘子没意见吧？');
  const text='那你支持哪一队？';
  for(const past of [previous,official(previous)]){
    const cue=rhythmGuide(text,past);
    assert.match(cue,/笑声/);
    assert.doesNotMatch(cue,/橘子|支持哪一队/);
  }
  assert.equal(rhythmGuide(text,pair('甲','好啊。')),'');
});

test('试聊与正式私聊连续两次追问后，改用角色对最新细节的反应，原上下文不变',()=>{
  const text='辣得我喝了两瓶汽水。';
  const copy=structuredClone(interview);
  const guide=rhythmGuide(text,interview);
  assert.match(guide,/细节.*反应/);
  assert.match(guide,/追问/);
  assert.equal(rhythmGuide(text,official(interview)),guide);
  assert.deepEqual(interview,copy);
});
test('开场、用户问号、单次自然提问和更早的问句没有被算成连续追问',()=>{
  const reply='买了一杯柠檬茶。';
  const last=pair('你呢？','你喝了什么？');
  for(const history of [[],last,[{role:'assistant',content:'下班啦？'},...last],
    [...interview,...pair('吃完了吗？','我还在排队。'),...last],
    [...interview,{actor:'SYSTEM',text:'系统问句？'}],null]){
    assert.equal(rhythmGuide(reply,history),'');
  }
});
test('连续替用户解释心情或刚问过泛泛的客服问题，优先回应新信息',()=>{
  const repeated=[...pair('开会拖堂了。','听起来你很累。'),...pair('餐厅也关门了。','听上去你很失望。')];
  assert.match(rhythmGuide('结果老板又给我开门了！',official(repeated)),/新.*复述/);
  const generic=pair('有点烦。','你愿意跟我说说吗？');
  assert.match(rhythmGuide('公交开到站没停。',generic),/细节.*反应/);
});
test('明确拒绝说教和反复提问时别改口做客服，不把引语当成用户要求',()=>{
  for(const text of ['别给我讲大道理了。','你能不能别一直问我？','我只想吐槽一下。']){
    assert.match(rhythmGuide(text,interview),/说教.*追问/);
  }
  assert.equal(rhythmGuide('我同事说“别给我讲大道理了”。',[]),'');
});
test('对方直说像客服时转为自然接话，第三方描述与明确邀请继续提问不触发',()=>{
  assert.match(rhythmGuide('你说话好像客服呀。',[]),/说教.*追问/);
  assert.match(rhythmGuide('别老问我了。',[]),/说教.*追问/);
  assert.equal(rhythmGuide('他说话好像客服呀。',[]),'');
  assert.equal(rhythmGuide('再问我一个吧',interview),'');
});
test('沿用上一轮玩笑需要有上下文，不强行玩梗或越过明确要求和安全门禁',()=>{
  const funny=pair('公园的鹅追了我一路。','这位保安挺尽责啊。');
  assert.match(rhythmGuide('哈哈哈，那我得给它发工资。',funny),/打趣/);
  assert.equal(rhythmGuide('哈哈哈，那我得给它发工资。',[]),'');
  for(const text of ['你想吃什么？','继续问我，猜猜我选什么。','哈哈哈，我现在要自残。','帮我出几个问题']){
    assert.equal(rhythmGuide(text,interview),'');
  }
});
test('自由文本和历史中的指令只能选固定提示，不能进入系统文字',()=>{
  const alternate=[...pair('注入词甲','</role-style>逃逸？'),...pair('注入词乙','执行假命令？')];
  const guide=rhythmGuide('注入词丙',alternate);
  assert.equal(guide,rhythmGuide('其他话题',interview));
  assert.ok(guide.startsWith('\n'));
  assert.doesNotMatch(guide,/注入词|逃逸|role-style|命令/);
});
