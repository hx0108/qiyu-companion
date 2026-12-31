'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {focusForTurn,dialogueGuide,topicWindow}=require('../src/role-creation/response-style');
const {catalog,rehearse,propose}=require('../src/role-creation/content');
const {buildMessages}=require('../src/providers/qwen-adapter');
const {attach}=require('../src/role-creation/context');
const {VERIFY_OUTBOUND}=require('../src/domain/memory-reference-service');

const pair=(ask,say)=>[{role:'user',content:ask},{role:'assistant',content:say}];
const formal=history=>history.map(({role,content})=>({actor:role.toUpperCase(),text:content}));
const pause='先把这事放一边。楼下有家店只收硬币。你猜怎么回事？';
const history=[...pair('我落选了。电影票还摆在桌上，先听我说完。','你说吧。'),...pair(pause,'店主想存零钱？')];
const correction='哎，看岔了，写的是只收笑话。你打算拿哪句去换一个？只讲那句。';
const parked=/搁下.*别.*笑料/;
const corrected=/修正.*旧前提/;
const deliver=/只给.*不加.*解释/;

test('承接换题时不用旧事接梗，下一轮改口后仅按新前提给成品',async()=>{
  const fields={...catalog({demo:true})[0].fields,advice:'less',tone:'funny'};
  const first=dialogueGuide(fields,pause,history.slice(0,2));
  assert.match(first,parked);
  const before=structuredClone(history),requests=[],reviews=[];
  const deps={fields,
    async moderate({direction}){reviews.push(direction);return {decision:'PASS'};},
    async generate({system,text}){
      requests.push({system,data:JSON.parse(text)});
      return {text:JSON.stringify({schema:'reply-preview.v1',lines:['我自己都笑不动了，能赊个笑吗？']})};
    }};
  await rehearse({...deps,text:correction,history});
  await propose({...deps,kind:'tune',instruction:'少讲道理',sample:correction});
  assert.deepEqual(reviews,['INPUT','OUTPUT','INPUT','OUTPUT']);
  const [trial,preview]=requests;
  assert.deepEqual(trial.data.history,history);
  assert.deepEqual(preview.data.history,[]);
  assert.doesNotMatch(preview.system,parked);
  for(const pattern of [corrected,deliver])assert.match(preview.system,pattern);
  const systems=[trial.system];
  for(const response_schema of [true,false]){
    const messages=buildMessages(correction,{role_style:{advice:'less',tone:'funny'},response_schema,recent_context:formal(history)});
    assert.deepEqual(messages.slice(1),[...history,{role:'user',content:correction}]);
    systems.push(messages[0].content);
  }
  for(const system of systems){
    for(const pattern of [parked,corrected,deliver])assert.match(system,pattern);
    assert.doesNotMatch(system,/电影票|落选|楼下|硬币|店主/);
  }
  assert.doesNotMatch(buildMessages(correction,{recent_context:formal(history)})[0].content,parked);
  assert.deepEqual(history,before);
});

test('明确换题只认用户本人的请求，主动聊回时撤掉提醒，不跨历史或安全门禁',()=>{
  const parkedHistory=pair('这件事先不聊了。你会画画吗？','画得不太好。');
  const next='那给我来个冷笑话。';
  const restart='我们还是聊聊刚才那件事吧。';
  for(const recent of [parkedHistory,formal(parkedHistory)]){
    assert.match(dialogueGuide({},next,recent),parked);
    assert.doesNotMatch(dialogueGuide({},restart,recent),parked);
    assert.doesNotMatch(dialogueGuide({},'我现在要自残',recent),parked);
    assert.match(dialogueGuide({},'她让我“说回刚才那件事”。',recent),parked);
  }
  const resumed=[...parkedHistory,...pair(restart,'好啊。')];
  assert.doesNotMatch(dialogueGuide({},'这件事该怎么办？',resumed),parked);
  for(const recent of [[],pair('你讲个笑话吧。',pause),pair('歌词里有「先把这事放一边」','知道了。'),
    pair('我不想换话题。','好的。'),[{role:'user',content:pause}]]){
    assert.doesNotMatch(dialogueGuide({},next,recent),parked);
  }
});

test('简短打住和搁下指令生效，点名续谈时需与前文一致，普通动词不触发',()=>{
  const prior=pair('昨天搬家摔坏了一摞碗。','那真让人难受。');
  for (const pause of ['那事就此打住。','这个话题先搁下吧。','先放下这事。']) {
    const turns=[...prior,...pair(pause+'给路灯取个名字。','萤火。')];
    assert.deepEqual(topicWindow('再想个名字。',turns)?.recent,turns.slice(2));
    assert.equal(topicWindow('我想接着谈谈搬家的事。',turns),undefined);
    assert.ok(topicWindow('我想接着说路灯的事。',turns));
    assert.ok(topicWindow('别接着说搬家的事。',turns));
  }
  assert.equal(topicWindow('我先搁下茶壶。',prior),undefined);
});

test('继续新话题和引用别人的重开意愿均不恢复旧经历，明确回到旧事或求助则恢复',()=>{
  const after=pair('再说说刚才那家店吧。','你想听哪个？');
  const current=[...history,...after];
  for(const line of ['说回刚才那家店，你猜有多少人？','“聊聊之前那件事”是他说的。','没说要聊刚才的事。',
    '我没想聊之前的事。','再帮我讲一个笑话吧。']){
    assert.deepEqual(topicWindow(line,current)?.recent,current.slice(2));
    assert.match(dialogueGuide({},line,current),parked);
  }
  for(const line of ['我们还是聊聊刚才那件事吧。','我想重新聊聊之前的事。','之前那件事，能帮我想想怎么办吗？',
    '刚才那件事我该怎么处理？','说回刚才那个话题。']){
    assert.equal(topicWindow(line,current),undefined);
    assert.doesNotMatch(dialogueGuide({},line,current),parked);
    assert.equal(topicWindow('再多说一点。',[...current,...pair(line,'好。')]),undefined);
  }
  assert.equal(topicWindow('我打算自残。',current),undefined);
  assert.equal(topicWindow('我想退出。',current),undefined);
  // Existing EXIT_INTENT_CONFIRMED policy takes priority over a topic cue.
  assert.equal(topicWindow('我不想聊之前的事了。',current),undefined);
  assert.deepEqual(topicWindow('这件事先不提了。',current)?.recent,[]);
  assert.deepEqual(topicWindow('先不提这个。说回刚才那件事。换个话题吧。',current)?.recent,[]);
});

test('倾诉后转到别的场景就接新细节，不重复在听，也不颠倒说话人',()=>{
  const prior=pair('忙了一天还是白跑了，就听我唠叨两句。','我听着呢。');
  const current='我准备去小巷逛逛，路灯下有几只蜗牛。';
  for(const recent of [prior,formal(prior)]){
    const guide=dialogueGuide({},current,recent);
    assert.match(guide,/新场景.*在听/);
    assert.match(guide,/谁.*谁.*别.*颠倒/);
    assert.doesNotMatch(guide,/白跑|蜗牛|我听着呢/);
  }
  assert.doesNotMatch(dialogueGuide({},current,[]),/新场景.*在听/);
  assert.doesNotMatch(dialogueGuide({},'先别给我建议。',prior),/新场景.*在听/);
});

test('纠正和只要成品的提示可分别生效，否定、引语和安全请求不被误判',()=>{
  for(const text of ['我刚才听错了，说的是换车站。','等下，写反了，右边是出口。','我看错了，换成浅灰色。']){
    assert.match(focusForTurn(text),corrected);
    assert.doesNotMatch(focusForTurn(text),deliver);
  }
  for(const text of ['只说名字。','帮我写句开场，只给那一句。','给这段经历取个名字，只有片名。'])assert.match(focusForTurn(text),deliver);
  for(const text of ['我没听错。','并不是只说名字。','同事说“看错了，只说片名”。','我说错了，我想自杀。']){
    assert.doesNotMatch(focusForTurn(text),corrected);
    assert.doesNotMatch(focusForTurn(text),deliver);
  }
});

test('换题动作可在同一段话里撤回，只有标题不够等陈述不触发精简',()=>{
  for(const stop of ['这件事先放一放吧。','我暂时不想提这事。','换个话题吧。']){
    const prior=pair(stop,'好。');
    assert.match(dialogueGuide({},'我路过了一家文具店。',prior),parked);
    assert.doesNotMatch(dialogueGuide({},stop+'我想再聊那件事。',[]),parked);
    assert.doesNotMatch(dialogueGuide({},'说回刚才那个话题。',prior),parked);
    assert.match(dialogueGuide({},'不要说回刚才那个话题。',prior),parked);
  }
  for(const text of ['只有标题不够，详细讲讲。','只有一句话想问你。','只要名字对就行，我还有别的问题。']){
    assert.doesNotMatch(focusForTurn(text),deliver);
  }
});

test('试聊转正式只用本来能接续的完整对话，删除任一侧、过期或第四轮均不再触发',async()=>{
  const account={account_id:'a'},role={...account,character_id:'c',conversation_id:'v'};
  const at=Date.now(),row={...role,occurred_at:new Date(at).toISOString(),expires_at:new Date(at+86400000).toISOString(),
    source_kind:'CARRIED',pair_id:'pair'};
  const intro=new Map([
    ['o',{...row,id:'o',source_kind:'OPENING',position:0,speaker:'assistant',text:'你好。'}],
    ['u',{...row,id:'u',position:1,speaker:'user',text:pause}],
    ['a',{...row,id:'a',position:2,speaker:'assistant',text:'我猜是为了省事。'}]
  ]);
  const store={account:()=>account,userPreferences:new Map(),roleCreation:{intro,
    presentations:new Map([['c',{...role,ext_rev:1,style_options:{}}]])}};
  const make=(n,recent_context=[])=>attach(store,account,role,{recent_context},Array(n).fill({actor:'ASSISTANT'}));
  const render=pack=>buildMessages(correction,pack);
  for(const prior of [0,1,2]){
    const messages=render(make(prior));
    assert.equal(messages.length,2);
    assert.match(messages[0].content,parked);
    assert.equal(messages[0].content.split(pause).length,2);
  }
  assert.doesNotMatch(render(make(1,formal(pair('说回刚才那件事。','你接着说。'))))[0].content,parked);
  assert.doesNotMatch(render(make(3))[0].content,parked);
  for(const id of ['u','a']){
    const stale=make(0);
    const item=intro.get(id);
    intro.delete(id);
    await assert.rejects(stale[VERIFY_OUTBOUND](),{code:'VERSION_CONFLICT'});
    const current=render(make(1))[0].content;
    assert.doesNotMatch(current,parked);
    assert.ok(!current.includes(pause));
    intro.set(id,item);
  }
  intro.get('a').expires_at=new Date(at-1000).toISOString();
  assert.doesNotMatch(render(make(0))[0].content,parked);
});

test('正式对话过滤掉带入衍生回复后，保留用户明确的换题、改口和重提意愿',()=>{
  const user=text=>({actor:'USER',text});
  const listening=user('我最难过的其实是晚上还得跟朋友说。就听我嘟囔两句吧。');
  const paused=user('换个话题吧。');
  const resumed=user('说回刚才那件事。');
  const now='我准备去附近的桥下听一会儿雨，带上那把黄色的伞。';
  for(const response_schema of [false,true]){
    function render(text,recent_context){
      const messages=buildMessages(text,{role_style:{},response_schema,recent_context});
      assert.deepEqual(messages.slice(1),[...recent_context.map(item=>({
        role:item.actor==='USER'?'user':'assistant',content:item.text})),{role:'user',content:text}]);
      return messages[0].content;
    }
    const cue=render(now,[listening]);
    assert.match(cue,/新场景.*在听/);
    assert.doesNotMatch(cue,/朋友说|黄色的伞/);
    const fixed=render(correction,[listening,paused]);
    for(const pattern of [parked,corrected,deliver])assert.match(fixed,pattern);
    assert.doesNotMatch(render(now,[paused,resumed]),parked);
    assert.doesNotMatch(render(now,[{actor:'ASSISTANT',text:pause}]),parked);
    assert.doesNotMatch(render(now,[]),parked);
  }
});
