'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {Readable,PassThrough}=require('node:stream');
const {session}=require('./support/memory-v41-session');
const {createApp,TOKENS}=require('../src/app');
const {createQwenReplyGenerator,createQwenStreamingReplyGenerator,fallbackCompanionReply}=require('../src/providers/qwen-adapter');
const scope=require('../src/domain/memory-v41-scope');
const {commitFact}=require('../src/domain/memory-v41-write');

// The real HTTP handler and renderer share the enrolled synthetic store.
// Replace only transport. Compare selected evidence, the finalized request
// and the separate public reference view after the assistant turn.
async function scenario(t,embeddingProvider=null) {
  const s=await session(t);
  await s.enroll();
  const calls=[],payloads=[];
  const mode={};
  const transport=async (_url,request)=>{
    const body=JSON.parse(request.body);
    payloads.push(body.messages);
    if(mode.error || (body.stream && mode.failStream))return {ok:false,status:400};
    if(body.stream){
      const content=mode.repair?'我是一个 AI 助手。':'我在听。';
      const frame={choices:[{delta:{content},finish_reason:'stop'}],usage:{prompt_tokens:2,completion_tokens:2}};
      return new Response('data: '+JSON.stringify(frame)+'\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
    }
    const content=mode.invalid?'not a reply':JSON.stringify({...fallbackCompanionReply(),reply_text:'我在听。',memory_refs:mode.forged});
    return {ok:true,json:async()=>({id:'synthetic',model:'local',choices:[{message:{content}}],
      usage:{prompt_tokens:2,completion_tokens:2,total_tokens:4}})};
  };
  const env={QIYU_LLM_PROVIDER:'qwen',QWEN_API_KEY:'offline'};
  const generate=createQwenReplyGenerator(env,{fetchImpl:transport});
  const streaming=createQwenStreamingReplyGenerator(env,{fetchImpl:transport});
  const render=pack=>mode.role || (mode.repair && pack.ooc_repair)
    ? {...pack,role_style:{},[Symbol.for('qiyu.role-creation.qwen-text')]:true}:pack;
  const server=createApp({store:s.store,summaryEnabled:false,mediaStore:{},imageStore:{},emailAuthKey:null,embeddingProvider,
    streamingReplyGenerator:{generateStream(text,pack,emit,signal){
      calls.push(pack);
      return streaming.generateStream(text,render(pack),emit,signal);
    }},
    replyGenerator:async(text,pack)=>{
      calls.push(pack);
      if(mode.selfReport)return {provider:'synthetic',model_version:'local',reply_text:'我在听。',
        ai_generated:true,memory_refs:pack.memory_refs,usage:{input_tokens:1,output_tokens:1}};
      return generate(text,render(pack));
    }});
  t.after(()=>server.emit('close'));
  let i=0;
  const invoke=(url,body,key)=>new Promise((resolve,reject)=>{
      const req=Object.assign(Readable.from(body?[Buffer.from(JSON.stringify(body))]:[]),{
        url,method:body?'POST':'GET',
        headers:{authorization:'Bearer '+TOKENS.keys().next().value,'idempotency-key':key??'retrieve-'+(++i),
          'x-memory-scope':'v4.1','content-type':'application/json'}});
      const res=new PassThrough();
      let raw='';
      res.writeHead=code=>{res.statusCode=code;};
      res.on('data',chunk=>{raw+=chunk;});
      res.on('end',()=>{
        try{resolve({status:res.statusCode,body:raw.startsWith('event: ')?raw:JSON.parse(raw)});}catch(error){reject(error);}
      });
      server.emit('request',req,res);
    });
  const ask=async (text,conversation=null,status=201,key)=>{
    const c=await (conversation??s.open());
    const result=await invoke('/api/v1/conversations/'+c.conversation_id+'/messages',{content:{text}},key);
    assert.doesNotMatch(JSON.stringify(result.body),/recall_delivery/);
    assert.equal(result.status,status,result.body.error?.code);
    if(status!==201)return result.body.error;
    const reply=result.body.assistant_message;
    const path='messages/'+reply.message_id+'/memory-references';
    if(reply.ai_generated===false){
      // Local fallback has no model receipt. An empty AI reference list
      // would imply a completed request, so the endpoint must deny it.
      const denied=await s.request(path);
      assert.equal(denied.status,404);
      assert.equal(denied.data.error.code,'RESOURCE_NOT_FOUND');
      assert.equal([...s.store.messageMemoryRefs.values()].some(r=>r.message_id===reply.message_id),false);
      return {reply};
    }
    const view=await s.api(path);
    const pack=calls.at(-1);
    return {pack,reply,refs:view.references,system:payloads.at(-1)?.[0]?.content,
      items:[...pack.confirmed_assets,...pack.automatic_assets].map(a=>a.display_text)};
  };
  const p=scope.state(s.store,s.accountId);
  const put=(id,type,text,patch={})=>{
    const row={asset_id:id,version:1,state:'ACTIVE',index_state:'PENDING',origin:'USER_CONFIRMED',
      account_id:s.accountId,character_id:s.role.character_id,type,display_text:text,value:{text},...patch};
    s.store.assets.set(id,row);
    return row;
  };
  return {...s,ask,invoke,p,mode,put,calls,payloads};
}

const delivery=(s,reply)=>s.store.messages.get(reply.message_id).memory_turn?.recall_delivery;

test('T26 当日明确限制覆盖每一时段，不能压掉其他饮品或成为永久喜恶',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-21T00:00:00Z')});
  const s=await scenario(t);
  await s.api('proactive-preferences',{timezone_offset_minutes:480},'PUT');
  await s.send('我喜欢喝咖啡');
  await s.send('我喜欢喝茶');
  const refusal=await s.ask('今天不想喝咖啡');
  assert.deepEqual(refusal.items,[]);
  assert.doesNotMatch(refusal.system,/我喜欢喝咖啡/);
  const limit=[...s.store.assets.values()].find(x=>x.value.daypart==='TODAY');
  assert.equal(limit.valid_until,'2026-12-21T16:00:00.000Z');
  for(const period of ['上午','下午','晚上']){
    const r=await s.ask(period+'帮我选杯喝的');
    assert.deepEqual(r.items.sort(),['今天不想喝咖啡','我喜欢喝茶'].sort());
    assert.doesNotMatch(r.system,/我喜欢喝咖啡/);
  }
  assert.deepEqual((await s.ask('我平时喜欢喝咖啡吗？')).items.sort(),['今天不想喝咖啡','我喜欢喝咖啡'].sort());
  t.mock.timers.tick(16*3600000+1);
  assert.deepEqual((await s.ask('上午帮我选杯咖啡')).items,['我喜欢喝咖啡']);
});

test('T26 缺当日可信偏移、候选不唯一、切换临时区间或事后更改偏移时不推断对象',async t=>{
  const s=await scenario(t);
  const both=['我喜欢喝咖啡','我喜欢喝茶'].sort();
  const ask=async c=>(await s.ask('帮我选杯喝的',c)).items.sort();
  await s.send('我喜欢喝茶');
  await s.send('我喜欢喝咖啡');
  await s.send('今天不想喝');
  assert.deepEqual(await ask(s.first),both);
  await s.api('proactive-preferences',{timezone_offset_minutes:480},'PUT');
  assert.deepEqual(await ask(s.first),both);
  const two=await s.open();
  await s.send('咖啡和茶我都喜欢。',two);
  await s.send('今天不想喝',two);
  assert.deepEqual(await ask(two),both);
  const c=await s.open();
  await s.send('我喜欢喝牛奶',c);
  await s.send('今天不想喝',c);
  assert.deepEqual(await ask(c),both);
  await s.api('proactive-preferences',{timezone_offset_minutes:0},'PUT');
  assert.ok((await ask(c)).includes('我喜欢喝牛奶'));
  await s.api('proactive-preferences',{timezone_offset_minutes:480},'PUT');
  await s.api('conversations/'+c.conversation_id+'/memory-mode',{mode:'TEMPORARY',expected_version:0});
  await s.api('conversations/'+c.conversation_id+'/memory-mode',{mode:'RESUME',expected_version:1});
  assert.ok((await ask(c)).includes('我喜欢喝牛奶'));
});

test('T29 无资产的来源停用遮住原话和配对助手回答，解除后仅恢复对应范围',async t=>{
  const s=await scenario(t);
  const item=await s.send('前天我给新书取名落潮时刻');
  const canReuse=()=>require('../src/domain/memory-v41-controls').historyFilter(
    s.store,s.store.account(s.accountId),s.store.conversations.get(s.first.conversation_id)
  )(s.store.messages.get(item.user_message.message_id));
  await s.send('那个别记');
  const hold=[...s.p.controls.values()].find(c=>c.source_id===item.user_message.message_id);
  assert.ok(hold);
  assert.equal(canReuse(),false);
  assert.equal(s.store.assets.size,0);
  const hidden=await s.ask('那本书呢',s.first);
  assert.doesNotMatch(JSON.stringify([hidden.pack.recent_context,hidden.pack.unsummarized_context]),/落潮时刻/);
  assert.equal(hidden.pack.recent_context.some(x=>x.actor==='ASSISTANT'),false);
  await s.api('memory-controls/'+hold.control_id+'/release',{expected_control_revision:s.p.revision,expected_version:hold.version});
  // Releasing a control starts a new interval. Verify the underlying source
  // gate separately; do not restore old raw history across this boundary.
  assert.equal(canReuse(),true);
  assert.deepEqual((await s.ask('那本书呢',s.first)).pack.recent_context,[]);
  await s.send('我想说的是落潮时刻');
  assert.match(JSON.stringify((await s.ask('那本书呢',s.first)).pack.recent_context),/落潮时刻/);
});

for(const index of ['PENDING','FAILED','READY'])test('T31 '+index+' 跨会话按饮品类别召回，运动问题不带咖啡',async t=>{
  const s=await scenario(t);
  await s.send('我喜欢喝咖啡');
  const [a]=s.store.assets.values();
  a.index_state=index;
  const hit=await s.ask('我爱喝什么？');
  assert.deepEqual(hit.refs.map(r=>r.id),[a.asset_id]);
  assert.match(hit.system,/我喜欢喝咖啡/);
  const miss=await s.ask('我喜欢什么运动？');
  assert.deepEqual(miss.refs,[]);
  assert.doesNotMatch(miss.system,/我喜欢喝咖啡/);
});

test('T32/T35/T68 偏好早于 30 条噪声，推荐按时段并保留无糖与晚间禁忌，预算不足整组舍弃',async t=>{
  const s=await scenario(t);
  await s.send('我喜欢喝无糖拿铁');
  await s.send('我晚上不喝咖啡');
  for(let i=0;i<32;i++){
    s.put('n'+i,'development_note','山林光影编号'+i);
    await s.send('独立的天气片段'+i);
  }
  const morning=await s.ask('上午帮我选杯拿铁');
  assert.deepEqual(morning.items,['我喜欢喝无糖拿铁']);
  for(const text of ['晚上帮我选杯拿铁','帮我选杯拿铁']){
    const result=await s.ask(text);
    assert.deepEqual(result.items,['我晚上不喝咖啡']);
    assert.match(result.system,/晚上不喝咖啡/);
    assert.doesNotMatch(result.system,/喜欢喝无糖拿铁/);
  }
  const direct=await s.ask('我平时喜欢喝拿铁吗？');
  assert.deepEqual(direct.items.sort(),['我喜欢喝无糖拿铁','我晚上不喝咖啡'].sort());
  assert.equal(direct.refs.length,2);
  const unrelated=await s.ask('帮我看看羽毛球的握拍方式',s.first);
  assert.deepEqual(unrelated.items,[]);
  assert.deepEqual(unrelated.pack.unsummarized_context,[]);
  for(let i=0;i<19;i++)s.put('b'+i,'boundary','边界'+i);
  const clipped=await s.ask('我平时喜欢喝拿铁吗？');
  assert.equal(clipped.refs.length,19);
  assert.ok(clipped.pack.memory_decision.failures.includes('OVER_BUDGET'));
  assert.doesNotMatch(clipped.system,/喜欢喝无糖拿铁/);
});

test('T32/T35 咖啡大类的偏好与拿铁的晚间例外一并裁剪，独立饮品不受影响',async t=>{
  const s=await scenario(t);
  await s.send('我喜欢喝咖啡');
  await s.send('我晚上不喝拿铁');
  await s.send('我喜欢喝茶');
  const related=['我喜欢喝咖啡','我晚上不喝拿铁'].sort();
  assert.deepEqual((await s.ask('晚上帮我选杯咖啡')).items.sort(),related);
  assert.deepEqual((await s.ask('上午帮我选杯咖啡')).items,['我喜欢喝咖啡']);
  for(let i=0;i<19;i++)s.put('b'+i,'boundary','边界'+i);
  const clipped=await s.ask('晚上帮我选杯咖啡，也可以选杯茶');
  assert.deepEqual(clipped.pack.automatic_assets.map(a=>a.display_text),['我喜欢喝茶']);
  assert.equal(clipped.refs.length,20);
  assert.ok(clipped.pack.memory_decision.failures.includes('OVER_BUDGET'));
  assert.doesNotMatch(clipped.system,/喜欢喝咖啡/);
  const explicit=await s.ask('我平时喜欢喝咖啡吗？');
  assert.equal(explicit.refs.length,19);
  assert.match(explicit.system,/说明未知/);
  const both=await s.ask('我平时喜欢喝咖啡和茶吗？');
  assert.deepEqual(both.pack.automatic_assets.map(a=>a.display_text),['我喜欢喝茶']);
  assert.match(both.system,/说明未知/);
});

test('T35/T46 已删除的饮品喜好不能从仍有效的晚间例外或另一饮品反推',async t=>{
  const s=await scenario(t);
  await s.send('我喜欢喝咖啡');
  await s.send('我晚上不喝拿铁');
  await s.send('我喜欢喝茶');
  const question='我平时喜欢喝咖啡和茶吗？';
  const before=await s.ask(question);
  assert.deepEqual(before.items.sort(),['我喜欢喝咖啡','我晚上不喝拿铁','我喜欢喝茶'].sort());
  assert.deepEqual(before.pack.memory_decision.targets,['resolved','resolved']);
  const id=before.pack.automatic_assets.find(a=>a.display_text==='我喜欢喝咖啡').asset_id;
  const path='relationship-assets/'+id,preview=await s.api(path+'/deletion-impact');
  await s.api(path,{impact_version:preview.impact_version},'DELETE');
  const missing=await s.ask(question);
  assert.deepEqual(missing.items.sort(),['我晚上不喝拿铁','我喜欢喝茶'].sort());
  assert.doesNotMatch(missing.system,/喜欢喝咖啡/);
  assert.match(missing.system,/说明未知/);
  assert.deepEqual(missing.pack.memory_decision.targets,['missing','resolved']);
  const history=await s.ask('我以前喜欢喝咖啡吗？');
  assert.deepEqual(history.refs,[]);
  assert.match(history.system,/说明未知/);
});

test('T35/T68 真实写入的饮品在 1200 字节内保留完整条件及偏好标签',async t=>{
  const s=await scenario(t);
  for(const drink of ['气泡水','牛奶','柠檬水','豆浆','茶','咖啡','热茶'])await s.send('我喜欢喝'+drink);
  assert.equal(s.p.evidence.size,7);
  const plain=await s.ask('平时我喜欢喝什么？');
  assert.ok(plain.items.length>0);
  assert.ok(plain.pack.automatic_assets.every(a=>a.user_preference==='like'));
  assert.ok(Buffer.byteLength(JSON.stringify(plain.pack.automatic_assets))<=1200);
  assert.ok(plain.pack.memory_decision.failures.includes('OVER_BUDGET'));
  await s.send('我晚上不喝拿铁');
  assert.equal(s.p.evidence.size,8);
  const r=await s.ask('晚上帮我选杯喝的');
  const bytes=Buffer.byteLength(JSON.stringify(r.pack.automatic_assets));
  assert.ok(bytes<=1200,'ordinary payload bytes: '+bytes);
  assert.ok(r.pack.memory_decision.failures.includes('OVER_BUDGET'));
  assert.ok(r.items.includes('我喜欢喝气泡水'));
  assert.equal(r.items.includes('我喜欢喝咖啡'),r.items.includes('我晚上不喝拿铁'));
});

test('T36/T58/T59 当轮求助覆盖倾听要求，昵称不串角色，次日不固化单次风格要求',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-21T00:00:00Z')});
  const s=await scenario(t);
  const persona=()=>s.store.characters.get(s.role.character_id);
  const before=structuredClone(persona().persona);
  const version=persona().version;
  await s.send('以后叫我青桃');
  await s.send('以后我吐槽工作时先听我说完');
  const c=await s.open();
  assert.deepEqual((await s.ask('我今天工作好烦',c)).items,['聊工作烦恼时先听我说完']);
  assert.deepEqual((await s.ask('我今天工作好烦，能给我建议吗？',c)).items,[]);
  assert.deepEqual((await s.ask('你平时怎么叫我？')).items,['以后叫我青桃']);
  const other=(await s.api('characters',{name:'另一个角色'})).character;
  assert.deepEqual((await s.ask('你平时怎么叫我？',s.open(other.character_id))).items,[]);
  await s.send('今天先别分析',c);
  t.mock.timers.tick(86400001);
  const fresh=await s.ask('该怎样给新书起名？');
  assert.doesNotMatch(fresh.system,/今天先别分析|青桃|工作烦恼/);
  assert.deepEqual((await s.ask('今天我加班好烦')).items,['聊工作烦恼时先听我说完']);
  assert.equal(persona().version,version);
  assert.deepEqual(persona().persona,before);
  assert.equal(s.p.evidence.size,2);
});

test('T37/T49 两个旅行故事不能因“旅行”串线，不向现实手记、事实或事件投影出示剧情',async t=>{
  const s=await scenario(t);
  const {journalSourceResolver}=require('../src/domain/interaction-journal-sources');
  const resolve=journalSourceResolver(s.store,{accountId:s.accountId,characterId:s.role.character_id});
  const raw=await s.send('在我们的故事里，我和你去海边旅行了');
  assert.equal(resolve('MESSAGE',raw.user_message.message_id),null);
  assert.equal(s.p.evidence.size,0);
  for(const place of ['海边','森林']){
    const a=s.put('story-'+place,'relationship_episode','故事里的经历：我们去'+place+'旅行',{
      value:{semantic_domain:'FICTIONAL_SHARED',participant_scope:'STORY'}});
    assert.equal(resolve('RELATIONSHIP_ASSET',a.asset_id),null);
  }
  assert.deepEqual((await s.ask('现实中我们一起去过海边旅行吗？')).refs,[]);
  for(const place of ['海边','森林']){
    const r=await s.ask('接着写我们去'+place+'旅行的故事');
    assert.deepEqual(r.items,['故事里的经历：我们去'+place+'旅行']);
  }
  assert.deepEqual((await s.ask('继续写我们旅行的故事')).refs,[]);
  assert.deepEqual((await s.ask('继续写我们去山上旅行的故事')).refs,[]);
  assert.deepEqual((await s.ask('你喜欢海边旅行故事吗？')).refs,[]);
  assert.equal(s.store.lifeEvents.size,0);
});

test('T37/T49 续写地点可带方位后缀，同名不同剧情、泛称地点及现实问题不猜',async t=>{
  const s=await scenario(t);
  const story=(id,text)=>s.put(id,'relationship_episode','故事里的经历：'+text,{
    value:{semantic_domain:'FICTIONAL_SHARED',participant_scope:'STORY'}});
  story('river','我们到云杉河划过船');
  story('hill','我们在云杉山看过日落');
  assert.deepEqual((await s.ask('续写云杉河边的故事')).refs.map(r=>r.id),['river']);
  assert.deepEqual((await s.ask('接着写云杉山旁的故事')).refs.map(r=>r.id),['hill']);
  for(const text of ['现实中我去过云杉河边吗？','继续写河边的故事','续写云杉桥边的故事']){
    assert.deepEqual((await s.ask(text)).refs,[]);
  }
  story('river-new','我们在云杉河边画过夜景');
  const same=await s.ask('续写云杉河边的故事');
  assert.deepEqual(same.refs,[]);
  assert.equal(same.pack.memory_decision.action,'CLARIFY');
  assert.doesNotMatch(same.system,/划过船|画过夜景/);
});

test('T26 省略饮品只在已知当地日期及同会话有效直接依据下临时避开，不造跨轮事实',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-21T15:55:00Z')});
  const s=await scenario(t);
  await s.api('proactive-preferences',{timezone_offset_minutes:480},'PUT');
  await s.send('我喜欢喝茶');
  await s.send('我喜欢喝咖啡');
  const refusal=await s.send('今天不想喝');
  assert.deepEqual(s.sent(),[]);
  const ask=async c=>(await s.ask('今晚帮我选杯喝的',c)).items.sort();
  const both=['我喜欢喝咖啡','我喜欢喝茶'].sort();
  assert.deepEqual(await ask(s.first),['我喜欢喝茶']);
  assert.equal(s.p.evidence.size,2);
  assert.deepEqual(await ask(await s.open()),both);
  const message=s.store.messages.get(refusal.user_message.message_id);
  message.memory_revoked_at=new Date().toISOString();
  assert.deepEqual(await ask(s.first),both);
  delete message.memory_revoked_at;
  t.mock.timers.tick(5*60*1000+10);
  assert.deepEqual(await ask(s.first),both);
});

test('T65 两家公司各两轮分别回答，同问一个缺失轮次时保留另一目标并明确未知',async t=>{
  const s=await scenario(t);
  for(const org of ['青禾','远山'])for(const round of ['一面','二面'])await s.send('我完成了'+org+'面试的'+round);
  for(const [text,expected,states] of [
    ['青禾一面和远山二面分别怎样？',['我完成了青禾面试的一面','我完成了远山面试的二面'],['resolved','resolved']],
    ['青禾三面和远山一面分别怎样？',['我完成了远山面试的一面'],['missing','resolved']],
    ['远山二面、青禾三面进展如何？',['我完成了远山面试的二面'],['resolved','missing']]
  ]){
    const r=await s.ask(text);
    assert.deepEqual(r.items,expected);
    assert.deepEqual(r.pack.memory_decision.targets,states);
    assert.equal(r.refs.length,expected.length);
    for(const title of expected)assert.ok(r.system.includes(title));
    if(states.includes('missing'))assert.match(r.system,/说明未知/);
  }
});

test('T33/T66 双对象同分只澄清，点名后穿过应和，停用一方后不通过澄清泄露',async t=>{
  const s=await scenario(t);
  for(const org of ['青禾','远山'])await s.send('我准备'+org+'面试');
  const unclear=await s.ask('那件事后来怎么样了？');
  assert.equal(unclear.pack.memory_decision.action,'CLARIFY');
  assert.match(unclear.system,/只问需要区分/);
  assert.doesNotMatch(unclear.system,/青禾|远山/);
  assert.deepEqual(unclear.refs,[]);
  const c=await s.open();
  await s.send('我说的是青禾那场',c);
  await s.send('嗯嗯',c);
  assert.deepEqual((await s.ask('后来呢？',c)).items,['我准备青禾面试']);
  await s.send('以后不要提青禾面试');
  const hidden=await s.ask('那件事后来怎么样了？');
  assert.deepEqual(hidden.refs,[]);
  assert.doesNotMatch(hidden.system,/青禾|远山/);
  assert.deepEqual((await s.ask('远山面试进展怎么样？')).items,['我准备远山面试']);
});

test('T45/T70 词法入选后按角色切题裁剪，引用面板仅回显出站依据，模型自报无效',async t=>{
  const s=await scenario(t);
  const hard=s.put('hard','boundary','不能使用外号');
  await s.send('我喜欢喝柠檬水');
  const c=await s.open();
  s.mode.role=true;
  const before=await s.ask('我平时爱喝什么？',c);
  assert.match(before.system,/柠檬水/);
  assert.equal(before.refs.length,2);
  assert.deepEqual(delivery(s,before.reply),{v:1,stage:'SYNC',outcome:'VERIFIED',selected:2,sent:2,clipped:0});
  await s.send('咱们换个话题吧',c);
  s.mode.forged=before.pack.memory_refs;
  const clipped=await s.ask('我平时爱喝什么？',c);
  assert.equal(clipped.pack.memory_refs.length,2);
  assert.doesNotMatch(clipped.system,/柠檬水/);
  assert.match(clipped.system,/不能使用外号/);
  assert.deepEqual(clipped.refs.map(r=>r.id),[hard.asset_id]);
  assert.deepEqual(delivery(s,clipped.reply),{v:1,stage:'SYNC',outcome:'VERIFIED',selected:2,sent:1,clipped:1});
  s.mode.selfReport=true;
  const forged=await s.ask('我平时爱喝什么？');
  assert.equal(forged.pack.memory_refs.length,2);
  assert.deepEqual(forged.refs,[]);
  assert.deepEqual(delivery(s,forged.reply),{v:1,stage:'SYNC',outcome:'NO_RECEIPT',selected:2,sent:null,clipped:null});
});

test('T70 可信空回执与缺回执分开，计数不复制原文或来源，重放和发送失败不新增',async t=>{
  const s=await scenario(t);
  await s.send('我喜欢喝柠檬水');
  const c=await s.open();
  await s.send('咱们换个话题吧',c);
  s.mode.role=true;
  const text='我平时爱喝什么？';
  const r=await s.ask(text,c,201,'repeat-delivery');
  assert.equal(r.pack.memory_refs.length,1);
  assert.doesNotMatch(r.system,/柠檬水/);
  assert.deepEqual(r.refs,[]);
  const counters=()=>[...s.store.messages.values()].filter(m=>m.memory_turn?.recall_delivery);
  const expected={v:1,stage:'SYNC',outcome:'VERIFIED',selected:1,sent:0,clipped:1};
  assert.deepEqual(delivery(s,r.reply),expected);
  assert.equal(counters().every(m=>m.actor==='ASSISTANT'),true);
  const view=await s.api('messages/'+r.reply.message_id+'/memory-references');
  assert.equal(view.context_bundle_version,null);
  assert.doesNotMatch(JSON.stringify(view),/recall_delivery|clipped/);
  const history=await s.api('conversations/'+c.conversation_id+'/messages');
  assert.doesNotMatch(JSON.stringify(history),/recall_delivery|clipped/);
  const prior=counters().length, dispatched=s.payloads.length;
  assert.equal((await s.ask(text,c,201,'repeat-delivery')).reply.message_id,r.reply.message_id);
  assert.equal(s.payloads.length,dispatched);
  assert.equal(counters().length,prior);
  s.mode.error=true;
  await s.ask(text,c,502);
  assert.ok(s.payloads.length>dispatched);
  assert.equal(counters().length,prior);
  assert.deepEqual(delivery(s,r.reply),expected);
});

test('T70 本地轻问没有模型派发，临时对话没有检索决策，均不写裁剪计数',async t=>{
  const s=await scenario(t);
  await s.send('下次继续改简历第一段');
  const prompt=await s.send('我回来啦',await s.open());
  assert.ok(prompt.memory_presentation);
  assert.equal(prompt.assistant_message.provider,'LOCAL_RENDER');
  assert.equal(delivery(s,prompt.assistant_message),undefined);
  const c=await s.open();
  await s.api('conversations/'+c.conversation_id+'/memory-mode',{mode:'TEMPORARY',expected_version:0});
  const temporary=await s.ask('能帮我改简历吗？',c);
  assert.deepEqual(temporary.refs,[]);
  assert.equal(delivery(s,temporary.reply),undefined);
});

for(const stage of ['SSE','SSE_FALLBACK','SSE_REPAIR'])test('T70 流式只按产出终稿的适配器回执记一次 '+stage,async t=>{
  const s=await scenario(t);
  await s.send('我喜欢喝柠檬水');
  s.put('hard','boundary','不能使用外号');
  const c=await s.open();
  await s.send('咱们换个话题吧',c);
  s.mode.repair=stage==='SSE_REPAIR';
  s.mode.role=!s.mode.repair;
  s.mode.failStream=stage==='SSE_FALLBACK';
  const before=s.store.messages.size;
  const accepted=await s.invoke('/api/v1/conversations/'+c.conversation_id+'/messages',{content:{text:'我平时爱喝什么？'},stream:true});
  assert.equal(accepted.status,202);
  assert.equal(s.payloads.length,0);
  const url=accepted.body.stream.stream_url;
  const wire=await s.invoke(url);
  assert.equal(wire.status,200);
  assert.match(wire.body,/event: message.completed/);
  assert.doesNotMatch(wire.body,/recall_delivery|clipped/);
  const [user,reply]=[...s.store.messages.values()].slice(before);
  assert.equal(delivery(s,user),undefined);
  assert.equal(s.payloads.length,stage==='SSE'?1:2);
  if(s.mode.repair){
    assert.match(wire.body,/OOC_REPAIR/);
    assert.match(JSON.stringify(s.payloads[0]),/柠檬水/);
  }
  assert.doesNotMatch(JSON.stringify(s.payloads.at(-1)),/柠檬水/);
  assert.deepEqual(delivery(s,reply),{v:1,stage,outcome:'VERIFIED',selected:2,sent:1,clipped:1});
  assert.deepEqual((await s.api('messages/'+reply.message_id+'/memory-references')).references.map(r=>r.id),['hard']);
  assert.equal((await s.invoke(url)).status,409);
  assert.equal(s.store.messages.size,before+2);
});

test('T69 21 条普通接续只取点名的一条，必要边界先占位，超限时不生成回复',async t=>{
  const s=await scenario(t);
  const account=s.store.account(s.accountId);
  const c=s.store.conversations.get(s.first.conversation_id);
  for(let i=0;i<21;i++){
    const target='编号'+String(i).padStart(2,'0')+'段';
    const result=await s.send('下次继续改简历'+target);
    const user=s.store.messages.get(result.user_message.message_id);
    const item=commitFact(s.store,account,c,user,{category:'Q7',key:'continuation:RESUME_TASK:'+target,
      type:'CHAT_CONTINUATION',value:'RESUME_TASK',label:user.text,semantic_domain:'CHAT_INTERACTION',target,trigger:'NEXT_VISIT'});
    assert.ok(scope.eligibleTyped(s.store,item));
    s.p.continuations.set(item.asset_id,{id:item.asset_id,character_id:c.character_id,source_conversation:c.conversation_id,
      character_version:s.role.version,task:'OPEN',opportunity:'WAITING',revision:1,start:Date.now(),end:Date.now()+3600000});
  }
  for(let i=0;i<19;i++)s.put('b'+i,'boundary','边界'+i);
  const a=await s.ask('继续改简历编号20段');
  assert.equal(a.refs.length,20);
  assert.equal(a.pack.confirmed_assets.length,19);
  assert.deepEqual(a.pack.automatic_assets.map(x=>x.display_text),['下次继续改简历编号20段']);
  assert.match(a.system,/编号20段/);
  assert.doesNotMatch(a.system,/编号0[0-9]段/);
  const unclear=await s.ask('继续昨天的');
  assert.equal(unclear.pack.memory_decision.action,'CLARIFY');
  assert.equal(unclear.refs.length,19);
  s.put('b19','boundary','边界19');
  const full=await s.ask('继续改简历编号20段');
  assert.equal(full.refs.length,20);
  assert.equal(full.pack.automatic_assets.length,0);
  assert.ok(full.pack.memory_decision.failures.includes('OVER_BUDGET'));
  const count=s.payloads.length;
  s.put('b20','boundary','边界20');
  assert.equal((await s.ask('继续改简历编号20段',s.open(),503)).code,'SERVICE_LIMITED');
  assert.equal(s.payloads.length,count);
});

test('T43 单句许可不带历史或命中项，私聊引述和敏感片段不写入，其他账号证据不可见',async t=>{
  const s=await scenario(t);
  await s.send('我喜欢喝咖啡');
  await s.send('同事说“帮我记住我喜欢喝拿铁”');
  await s.send('我的名字是云杉，验证码不要发给别人');
  assert.equal(s.p.evidence.size,1);
  s.put('foreign','boundary','他人的边界',{account_id:'acct_dev_bob'});
  const normal=await s.ask('我平时爱喝什么？');
  assert.deepEqual(normal.items,['我喜欢喝咖啡']);
  assert.doesNotMatch(normal.system,/他人的边界/);
  const grant=require('../src/production/chat-provider-grant');
  const text='我爱喝什么？';
  const result=await grant.context.run({notice:grant.version,text},()=>s.ask(text,s.first));
  assert.deepEqual(result.items,[]);
  assert.deepEqual(result.refs,[]);
  assert.equal(delivery(s,result.reply),undefined);
  assert.deepEqual(result.pack.recent_context,[]);
  assert.doesNotMatch(JSON.stringify(s.payloads.at(-1)),/喜欢喝咖啡|拿铁|云杉|他人的边界/);
  assert.equal(s.p.evidence.size,1);
});

test('T44/T81 语义和索引双超时保留边界与合法本地命中，连续格式错误不写新事实或生成引用',async t=>{
  const identity={provider:'synthetic',modelVersion:'test',preprocessingVersion:'p1',dimensions:2};
  const wait=signal=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
  const s=await scenario(t,{...identity,embed:async(_text,{signal})=>wait(signal)});
  s.store.memoryV41VectorPolicy={...identity,allowed:true,timeoutMs:5};
  s.store.rankActiveAssetsByVector=async()=>{throw new Error('unexpected vector dispatch');};
  s.store.loadMemoryV3Recall=async({signal})=>wait(signal);
  s.put('boundary','boundary','不称呼绰号');
  s.put('garden','development_note','盆景的造型',{index_state:'READY'});
  const local=await s.ask('我曾学过哪种盆景造型？');
  assert.deepEqual(local.pack.memory_decision.failures,['VECTOR_TIMEOUT','INDEX_TIMEOUT']);
  assert.deepEqual(local.items,['不称呼绰号','盆景的造型']);
  assert.deepEqual(local.refs.map(r=>r.id),['boundary','garden']);
  s.mode.invalid=true;
  const calls=s.payloads.length;
  const malformed=await s.ask('我喜欢喝牛奶');
  assert.equal(s.payloads.length-calls,2);
  assert.equal(malformed.reply.ai_generated,false);
  assert.doesNotMatch(malformed.reply.text,/已保存|已记住|记下了/);
  assert.equal(malformed.refs,undefined);
  assert.deepEqual(delivery(s,malformed.reply),{v:1,stage:'SYNC',outcome:'FALLBACK',selected:1,sent:null,clipped:null});
  assert.equal(s.p.evidence.size,0);
});

test('T46 无依据和闲聊不翻旧事，偶然提到不解除禁用，主动恢复仅用合法证据',async t=>{
  const s=await scenario(t);
  await s.send('我喜欢喝咖啡');
  const initial=await s.ask('我爱喝什么？');
  assert.equal(initial.refs.length,1);
  const unknown=await s.ask('我住在哪个城市？');
  assert.deepEqual(unknown.refs,[]);
  assert.match(unknown.system,/说明未知/);
  assert.deepEqual((await s.ask('嗨')).refs,[]);
  await s.send('以后别再提咖啡了');
  await s.send('路过一家咖啡店');
  assert.deepEqual((await s.ask('我爱喝什么？')).refs,[]);
  const hold=[...s.p.controls.values()].find(item=>item.active && item.kind==='SUPPRESS');
  assert.ok(hold);
  await s.api('memory-controls/'+hold.control_id+'/release',{expected_version:hold.version,expected_control_revision:s.p.revision});
  assert.deepEqual((await s.ask('我爱喝什么？')).refs.map(r=>r.id),initial.refs.map(r=>r.id));
});

test('T67 同一目标多事项仅展开用户明示的关系，按删除预览移除一端，保留独立事项',async t=>{
  const s=await scenario(t);
  s.store.memoryV41RelationsEnabled=true;
  await s.send('我最近的目标是找工作');
  for(const org of ['青禾','远山','晴空'])await s.send('我准备'+org+'面试');
  const question='我找工作这个目标呢？';
  assert.equal((await s.ask(question)).items.length,1);
  for(const org of ['青禾','远山'])await s.send(org+'面试是我的找工作目标的一部分');
  assert.equal(s.p.relations.size,2);
  const linked=await s.ask(question);
  assert.deepEqual(linked.items.sort(),['我最近的目标是找工作','我准备青禾面试','我准备远山面试'].sort());
  const id=linked.pack.automatic_assets.find(a=>a.display_text.includes('青禾')).asset_id;
  const path='relationship-assets/'+id,preview=await s.api(path+'/deletion-impact');
  await s.api(path,{impact_version:preview.impact_version},'DELETE');
  const remaining=await s.ask(question);
  assert.deepEqual(remaining.items.sort(),['我最近的目标是找工作','我准备远山面试'].sort());
  assert.doesNotMatch(remaining.system,/青禾|晴空/);
  assert.deepEqual((await s.ask('晴空面试进展如何？')).items,['我准备晴空面试']);
});
