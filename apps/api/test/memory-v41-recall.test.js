'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DevelopmentStore } = require('../src/domain/store');
const { rankAssetsForContext } = require('../src/app');
const v41 = require('../src/domain/memory-v41-recall');
const scope = require('../src/domain/memory-v41-scope');
const { budgetMemoryRefs, replyMemoryRefs } = require('../src/domain/memory-reference-service');

const accountId = 'acct_dev_alice';
const characterId = 'role_a';

function fixture(t) {
  const store = new DevelopmentStore();
  store.account(accountId);
  store.characters.set(characterId, { account_id: accountId, character_id: characterId, status: 'ACTIVE' });
  const threads = [];
  const calls = [];
  store.loadMemoryV3Recall = async input => {
    calls.push(input);
    return { topicAssets: [], threads: threads.filter(row =>
      [row.asset_id, ...row.prior_asset_ids].some(id => input.matchedAssetIds?.includes(id))) };
  };
  for (const [key, value] of Object.entries({ QIYU_MEMORY_V41_MODE: 'isolated', QIYU_MEMORY_V41_ACCOUNTS: accountId })) {
    const prior = process.env[key];
    process.env[key] = value;
    t.after(() => { if (prior === undefined) delete process.env[key]; else process.env[key] = prior; });
  }
  const put = (id, text, patch = {}) => {
    const row = { account_id: accountId, character_id: characterId, asset_id: id, version: 1,
      state: 'ACTIVE', type: 'development_note', display_text: text, value: { text },
      index_state: 'PENDING', created_at: '2026-01-01T00:00:00Z', ...patch };
    store.assets.set(id, row);
    return row;
  };
  const interview = (company, id = company) => {
    put(id + '-prep', '我准备' + company + '面试');
    put(id + '-round', '我通过了' + company + '面试的一面');
    put(id + '-latest', '我完成了' + company + '面试');
    const row = { thread_id: id, asset_id: id + '-latest', asset_version: '1',
      prior_asset_ids: [id + '-round', id + '-prep'], prior_asset_versions: ['1', '1'] };
    threads.push(row);
    return row;
  };
  const rows = (query, recent = [], embed = null) => rankAssetsForContext(store, accountId, characterId, query, embed, recent);
  const ids = async (...args) => (await rows(...args)).map(a => a.asset_id);
  return { store, calls, put, interview, ids, rows };
}

test('T68 Q2 饮品泛问可在索引待建时找回早期资料，不以“喜欢”跨界填充', async t => {
  const { ids, put } = fixture(t);
  put('coffee', '我喜欢喝咖啡');
  for (let i = 0; i < 35; i++) put('noise-' + i, '我喜欢看电影' + i);
  assert.deepEqual(await ids('我平时爱喝什么？'), ['coffee']);
  assert.deepEqual(await ids('帮我选杯喝的'), ['coffee']);
  assert.deepEqual(await ids('我喜欢什么运动？'), []);
  assert.deepEqual(await ids('我不喜欢喝咖啡了'), []);
});

test('T65 多对象同分分别找最新阶段，历史轮次和最新结果不能串用', async t => {
  const { ids, interview, calls } = fixture(t);
  interview('青禾');
  const other = interview('远山');
  assert.deepEqual(await ids('青禾和远山两场面试各到哪儿了？'), ['青禾-latest', '远山-latest']);
  assert.equal(calls.length, 1);
  assert.deepEqual(await ids('青禾一面后来怎么样了？'), ['青禾-round']);
  assert.deepEqual(await ids('远山面试最开始怎么准备的？'), ['远山-prep']);
  other.asset_version = '2';
  assert.deepEqual(await ids('青禾和远山两场面试各到哪儿了？'), ['青禾-latest']);
});

test('T65 泛问仅匹配指定类型，未知公司与已知公司独立判定，不以其他面试补位',async t=>{
  const { rows, ids, interview, put } = fixture(t);
  interview('青禾');
  interview('远山');
  put('exam','我完成了公考考试',{value:{event:{anchor:'公考考试',stage:'COMPLETED'}}});
  assert.deepEqual(await ids('两场面试进展分别如何'),['青禾-latest','远山-latest']);
  assert.deepEqual(await ids('白云和青海面试进度分别如何'),[]);
  const mixed=await rows('青禾和白云面试进度分别如何');
  assert.deepEqual(mixed.map(r=>r.asset_id),['青禾-latest']);
  assert.deepEqual(v41.decisionFor(mixed).targets,['resolved','missing']);
  assert.deepEqual(await ids('白云一面和青禾二面分别通过了吗'),[]);
});

test('T66 跳过应和语找到上次点名的对象，明确换题后不跨越边界猜测', async t => {
  const { ids, rows, interview } = fixture(t);
  interview('青禾');
  interview('远山');
  const user = text => ({ actor: 'USER', text });
  const recent = [user('远山面试呢'), user('我说的是青禾那场'), { actor: 'ASSISTANT', text: '远山' }, user('嗯嗯')];
  assert.deepEqual(await ids('后来呢', recent), ['青禾-latest']);
  assert.deepEqual(await ids('那场怎么样了'), []);
  for (const text of ['那场面试结果呢','那件事']) {
    const result=await rows(text);
    assert.deepEqual(result,[]);
    assert.equal(v41.decisionFor(result).action,'CLARIFY');
  }
  assert.deepEqual(await ids('后来呢', [...recent, user('先换个话题')]), []);
  assert.equal(v41.decisionFor(await rows('那件事后来呢',[user('先换个话题')])).action,'OMIT');
  interview('青禾', '另一个批次');
  assert.deepEqual(await ids('青禾面试后来呢'), []);
});

test('T64/T68 先过滤无权限、撤回、冲突、过期及他人事实，空结果不查全部线程', async t => {
  const { store, ids, put, calls } = fixture(t);
  for (const [id, patch] of Object.entries({
    other: { character_id: 'role_b' }, foreign: { account_id: 'bob' },
    old: { valid_until: '2023-03-02' }, hidden: { fact_conflict: 'OPEN' },
    revoked: { memory_revoked_at: '2024-01-01' }, future: { valid_from: '2099-01-01' },
    deleted: { deleted_at: '2026-01-01' }
  })) put(id, '我喜欢喝咖啡', patch);
  assert.deepEqual(await ids('我爱喝什么'), []);
  assert.equal(calls.length, 0);
  put('ok', '我喜欢喝茶');
  assert.deepEqual(await ids('我爱喝什么'), ['ok']);
  store.characters.get(characterId).status = 'ARCHIVED';
  assert.deepEqual(await ids('我喜欢喝茶'), []);
});

test('T46/T69 空建连及无关招呼只保留硬边界，不检索向量，不泄露接续和互动反馈', async t => {
  const { ids, put, calls } = fixture(t);
  put('hard', '不使用外号', { type: 'boundary' });
  put('coffee', '我喜欢喝咖啡', { index_state: 'READY' });
  for (let i = 0; i < 21; i++) put('c'+i, '继续改简历', { type: 'CHAT_CONTINUATION' });
  put('f', '我喜欢喝茶', { type: 'INTERACTION_FEEDBACK' });
  let attempts = 0;
  const embed = { async embed() { attempts++; return [1]; } };
  assert.deepEqual(await ids('', [], embed), ['hard']);
  assert.deepEqual(await ids('你好呀', [], embed), ['hard']);
  assert.equal(attempts, 0);
  assert.equal(calls.length, 0);
  assert.deepEqual(await ids('我喜欢喝茶'), ['hard']);
  assert.deepEqual(await ids('继续改简历'), ['hard']);
});

test('T68 Q1 同一角色现居与姓名独立命中，泛问不召回第三方与故事', async t => {
  const { ids, put } = fixture(t);
  put('name', '我叫小海');
  put('home', '我住在苏州');
  put('story', '我叫小云', { value: { semantic_domain: 'FICTIONAL_SHARED' } });
  put('other', '我住在杭州', { value: { subject: 'THIRD_PARTY' } });
  assert.deepEqual(await ids('我叫什么名字来着？'), ['name']);
  assert.deepEqual(await ids('我现在在哪个城市生活？'), ['home']);
});

test('T68 Q1 角色叫法、用户姓名、宠物名字、其他人的城市及过去与现在不可混用', async t => {
  const { ids, put } = fixture(t);
  put('name', '我叫小海');
  put('nickname','以后叫我星星',{value:{fact_key:'role.nickname',fact_value:'星星'}});
  put('home','我住在苏州');
  assert.deepEqual(await ids('你平时怎么叫我？'), ['nickname']);
  assert.deepEqual(await ids('我叫什么名字？'), ['name']);
  assert.deepEqual(await ids('我的猫叫什么名字？'), []);
  assert.deepEqual(await ids('我的朋友常住哪个城市？'), []);
  assert.deepEqual(await ids('我以前住哪儿？'), []);
  assert.deepEqual(await ids('我以前住哪、现在住哪？'), ['home']);
});

test('T68 Q1 历史城市键只响应明确的历史居住问题，缺时间标签或单独同名不补充', async t=>{
  const {put,ids}=fixture(t);
  put('present','我住在苏州');
  put('past','我以前住在杭州',{value:{fact_key:'user.residence.history:杭州',fact_value:'杭州',temporal_scope:'HISTORY'}});
  put('untagged','我以前住在成都',{value:{fact_key:'user.residence.history:成都',fact_value:'成都'}});
  assert.deepEqual(await ids('我以前住哪儿？'),['past']);
  assert.deepEqual(await ids('我现在住哪里？'),['present']);
  assert.deepEqual((await ids('我以前和现在分别住在哪里')).sort(),['past','present']);
  assert.deepEqual(await ids('杭州有什么好玩的？'),[]);
});

test('T68 Q2 限制与同对象偏好不可拆，晚间或时区未知不推荐咖啡，不误伤茶', async t => {
  const { ids, put, rows, store } = fixture(t);
  put('latte','我一般喝无糖拿铁',{value:{fact_key:'user.preference.drink:latte',fact_value:'like'}});
  put('limit','我晚上不喝咖啡',{value:{fact_key:'restriction.drink:coffee:EVENING',fact_value:'avoid',daypart:'EVENING'}});
  put('tea','我喜欢喝茶');
  assert.deepEqual((await ids('我平时喜欢喝拿铁吗？')).sort(), ['latte','limit']);
  assert.deepEqual(await ids('早上喝拿铁怎么样？'), ['latte']);
  assert.deepEqual(await ids('晚上帮我选杯拿铁吧'), ['limit']);
  assert.deepEqual(await ids('帮我选杯拿铁吧'), ['limit']);
  assert.deepEqual(await ids('我喜欢喝茶吗？'), ['tea']);
  const args = {store, accountId, characterId, query:'我平时喜欢喝拿铁吗？', assets:[...store.assets.values()]};
  assert.ok(!(await v41.recall({...args, limit:1})).some(a=>a.asset_id === 'latte'));
  store.assets.get('limit').display_text += '限制'.repeat(220);
  assert.ok(!(await rows(args.query)).some(a=>a.asset_id === 'latte'));
});

test('T68 Q2 仅同种兴趣和食物可回答类别问法，不能因口头禅召回', async t => {
  const { ids, put } = fixture(t);
  put('badminton','我喜欢羽毛球');
  put('jazz','我喜欢听爵士乐');
  put('dumplings','我喜欢吃饺子');
  put('milk','我爱喝牛奶');
  assert.deepEqual(await ids('我平时喜欢什么运动？'), ['badminton']);
  assert.deepEqual(await ids('我爱听哪类音乐'), ['jazz']);
  assert.deepEqual(await ids('我爱吃什么？'), ['dumplings']);
  assert.deepEqual(await ids('饮料平时选哪种？'), ['milk']);
  assert.deepEqual(await ids('我喜欢的颜色是什么'), []);
});

test('T65/T66 双目标各自选轮次，省略公司名追问沿合法焦点，多个同分指代需澄清', async t => {
  const { ids, rows, put, interview } = fixture(t);
  for (const name of ['青禾','远山']) {
    const row=interview(name);
    put(name+'-round2','我完成了'+name+'面试的第二轮');
    row.prior_asset_ids.unshift(name+'-round2');
    row.prior_asset_versions.unshift('1');
  }
  assert.deepEqual(await ids('青禾一面和远山复试分别怎么样？'), ['青禾-round','远山-round2']);
  assert.deepEqual(await ids('青禾和远山的二面怎么样？'), ['青禾-round2','远山-round2']);
  assert.deepEqual(await ids('青禾和远山两场都到哪了'), ['青禾-latest','远山-latest']);
  const history = [{actor:'USER',text:'我们说说青禾的面试吧'}, {actor:'USER',text:'嗯嗯'}];
  assert.deepEqual(await ids('那件事后来怎么样了？',history), ['青禾-latest']);
  assert.deepEqual(await ids('那复试呢？',history), ['青禾-round2']);
  const result = await rows('那场面试结果呢？',[{actor:'USER',text:'青禾和远山的面试'}]);
  assert.deepEqual(result,[]);
  assert.equal(v41.decisionFor(result).action,'CLARIFY');
  assert.doesNotMatch(JSON.stringify(v41.decisionFor(result)), /青禾|远山/);
});

test('T65/T68 第21场以后的公司别名能定位，语义不同的同名对象不能靠主键选中', async t => {
  const { ids, calls, interview } = fixture(t);
  for(let i=0;i<26;i++) interview('山城'+i);
  interview('木棉产品');
  assert.deepEqual(await ids('木棉后来怎么样了？'), ['木棉产品-latest']);
  assert.ok(calls[0].matchedAssetIds.includes('木棉产品-latest'));
  assert.ok(!calls[0].matchedAssetIds.includes('山城0-latest'));
  interview('木棉技术');
  assert.deepEqual(await ids('木棉后来怎么样了？'), []);
  assert.deepEqual(await ids('木棉技术面试后来怎么样了？'), ['木棉技术-latest']);
});

test('T66 Q5 仅显式继续同一故事，现实和第三方不匹配；Q6 当前近况跳过已结束的目标', async t => {
  const { ids, put, interview } = fixture(t);
  put('story','故事里的经历：我们在海边看过星星',{type:'relationship_episode',value:{semantic_domain:'FICTIONAL_SHARED',participant_scope:'STORY'}});
  put('other-story','故事里的经历：在森林里散步',{type:'relationship_episode',value:{semantic_domain:'FICTIONAL_SHARED',participant_scope:'STORY'}});
  put('goal','准备作品集',{value:{fact_key:'v2:goal:portfolio',fact_value:'IN_PROGRESS'}});
  put('closed','已经完成比赛',{value:{fact_key:'v2:goal:contest',fact_value:'COMPLETED'}});
  interview('青禾');
  assert.deepEqual(await ids('现实中我们一起去过海边吗？'), []);
  assert.deepEqual(await ids('故事里我们一起改了什么？'), []);
  assert.deepEqual(await ids('接着写我们海边的故事'), ['story']);
  assert.deepEqual(await ids('我最近在忙什么？'), ['goal']);
});

test('T69/T70 硬约束先占引用位，普通组装不下整组舍弃，伪造的模型 JSON 不能产生引用', async t => {
  const { rows, put } = fixture(t);
  for (let i=0;i<19;i++) put('b'+i,'不能做的事'+i,{type:'boundary'});
  put('preference','我喜欢喝咖啡');
  put('limit','我晚上不喝咖啡',{value:{fact_key:'restriction.drink:coffee:EVENING',fact_value:'avoid',daypart:'EVENING'}});
  const result = await rows('我喜欢喝什么？');
  assert.equal(result.filter(r=>r.type==='boundary').length,19);
  assert.ok(!result.some(r=>r.asset_id==='preference'));
  const pack={confirmed_assets:result,automatic_assets:[]};
  pack.memory_refs=budgetMemoryRefs(pack,result);
  assert.deepEqual(replyMemoryRefs(pack,{ai_generated:true,memory_refs:pack.memory_refs}),[]);
  for(let i=19;i<21;i++) put('b'+i,'底线'+i,{type:'boundary'});
  const hard=await rows('你好');
  assert.throws(()=>budgetMemoryRefs({confirmed_assets:hard,automatic_assets:[]},hard),{code:'SERVICE_LIMITED'});
});

test('T70 角色切题裁剪后，适配器只回执真正发送的硬约束，未切题时保留合法来源',async t=>{
  const {rows,put}=fixture(t);
  const {QwenAdapter}=require('../src/providers/qwen-adapter');
  put('hard','禁止使用外号',{type:'boundary'});
  put('herb','我喜欢喝柠檬水');
  let payload;
  const adapter=new QwenAdapter({apiKey:'offline',fetchImpl:async(_,req)=>{
    payload=JSON.stringify(JSON.parse(req.body).messages);
    return {ok:true,json:async()=>({id:'offline',model:'test',choices:[{message:{content:'好。'}}],
      usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}})};
  }});
  const text='我平时爱喝什么';
  const result=await rows(text);
  const context={confirmed_assets:result,automatic_assets:[],role_style:{},
    [Symbol.for('qiyu.role-creation.qwen-text')]:true,recent_context:[],memory_decision:v41.decisionFor(result)};
  context.memory_refs=budgetMemoryRefs(context,result);
  const refs=async()=>replyMemoryRefs(context,await adapter.generate({text,context})).map(r=>r.id);
  assert.deepEqual(await refs(),['hard','herb']);
  assert.match(payload,/柠檬水/);
  context.recent_context=[{actor:'USER',text:'咱们换个话题吧'}];
  assert.deepEqual(await refs(),['hard']);
  assert.doesNotMatch(payload,/柠檬水/);
});

test('T63/T64 限制主动询问不阻止本人直问，禁提则新旧同键和事件投影均不可用', async t=>{
  const { store, ids, put } = fixture(t);
  const p = scope.state(store,accountId);
  const event = put('event','我完成了青禾面试',{ value:{fact_key:'event:青禾面试',fact_value:'COMPLETED'} });
  const control = {control_id:'hide',character_id:characterId,kind:'NO_PROMPT',active:true,
    asset_id:event.asset_id,fact_key:event.value.fact_key,version:1};
  p.controls.set(control.control_id,control);
  assert.deepEqual(await ids('青禾面试情况如何'), ['event']);
  control.kind='SUPPRESS';
  assert.deepEqual(await ids('青禾面试情况如何'), []);
  store.lifeEvents.set('item',{account_id:accountId,character_id:characterId,current_asset_id:event.asset_id,
    asset_version:1,event_id:'item',domain:'REAL_LIFE',version:1,status:'COMPLETED',title:'青禾面试'});
  const projections = (text,selected=[])=>v41.lifeEventsForContext(store,accountId,characterId,text,[],selected);
  assert.deepEqual(projections('青禾面试情况如何'),[]);
  control.active=false;
  assert.deepEqual(projections('你好'),[]);
  assert.deepEqual(projections('青禾面试情况如何',[event]),[]);
  assert.deepEqual(projections('青禾面试情况如何').map(e=>e.event_id),['item']);
  event.version++;
  assert.deepEqual(projections('青禾面试情况如何'),[]);
});

test('T81 缺少独立向量许可不派发，索引超时可观测，基础偏好仍返回',async t=>{
  const { store, rows, put } = fixture(t);
  put('a','我喜欢喝咖啡',{index_state:'READY'});
  let calls=0;
  const provider = { provider:'test', modelVersion:'v1', dimensions:2, preprocessingVersion:'n1',
    embed:async()=>{calls++;return [1,0];} };
  store.rankActiveAssetsByVector=async()=>[{asset_id:'a',version:1,score:0.8}];
  const response=await rows('我爱喝什么',[],provider);
  assert.deepEqual(response.map(x=>x.asset_id),['a']);
  assert.equal(calls,0);
  store.loadMemoryV3Recall=async ({signal})=>new Promise((_,reject)=>{
    signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
  });
  const result=await rows('我爱喝什么',[],provider);
  assert.deepEqual(result.map(x=>x.asset_id),['a']);
  assert.ok(v41.decisionFor(result).failures.includes('INDEX_TIMEOUT'));
});

test('T81 明确许可且四项兼容才查向量，超时中断，版本错误不补结果',async t=>{
  const { store, rows, put } = fixture(t);
  const identity={provider:'test',modelVersion:'v1',dimensions:2,preprocessingVersion:'n1'};
  put('a','风景盆景造型',{index_state:'READY'});
  store.memoryV41VectorPolicy={...identity,allowed:true,timeoutMs:20};
  let aborted=0, calls=0;
  const provider={...identity,embed:async (text,{signal})=>new Promise((_,reject)=>{
    calls++;
    signal.addEventListener('abort',()=>{aborted++;reject(signal.reason);},{once:true});
  })};
  store.rankActiveAssetsByVector=async()=>[{asset_id:'a',version:1,score:0.8}];
  const resp=await rows('我曾学过哪种园艺？',[],provider);
  assert.equal(aborted,1);
  assert.ok(v41.decisionFor(resp).failures.includes('VECTOR_TIMEOUT'));
  await rows('我曾学过哪种园艺？',[],{...provider,dimensions:3});
  assert.equal(calls,1);
  const fast={...provider,embed:async()=>[1,0]};
  assert.deepEqual((await rows('我曾学过哪种园艺？',[],fast)).map(r=>r.asset_id),['a']);
  store.rankActiveAssetsByVector=async()=>[{asset_id:'a',version:2,score:0.8}];
  assert.deepEqual(await rows('我曾学过哪种园艺？',[],fast),[]);
});

test('T81 事务、无排行实现、无可用目标、空主题和非布尔授权都不发向量',async t=>{
  const {store,rows,put,calls}=fixture(t);
  const identity={provider:'fake',modelVersion:'v1',dimensions:2,preprocessingVersion:'n1'};
  let embeddings=0,lookups=0;
  const provider={...identity,embed:async()=>{embeddings++;return [1,0];}};
  const query=async (q='我学过哪种园艺？')=>rows(q,[],provider);
  const policy=store.memoryV41VectorPolicy={...identity,allowed:true};
  const item=put('a','窗台养花',{index_state:'READY'});
  await query();
  store.rankActiveAssetsByVector=async()=>{lookups++;return [];};
  await query('');
  await query('你好呀');
  item.index_state='PENDING';
  await query();
  item.index_state='READY';
  item.character_id='else';
  await query();
  item.character_id=characterId;
  store.client={};
  store.memoryV41Loaded=true;
  await query();
  store.client=null;
  policy.allowed='false';
  await query();
  assert.equal(embeddings,0);
  assert.equal(lookups,0);
  assert.equal(calls.length,0);
});

function enrollment(store,categories) {
  const account = store.account(accountId);
  const pref = scope.preference(store,account,true);
  scope.setPreference(store,account,{enabled:true,expected_version:pref.version,scope_token:pref.scope_token,
    scope_version:'v4.1',categories});
  const expires = new Date(Date.now()+86400000).toISOString();
  const c = {account_id:accountId,character_id:characterId,conversation_id:'c',status:'OPEN',retention_expires_at:expires};
  store.conversations.set('c',c);
  const source = (id,text,actor='USER')=>{
    const m = {actor,message_id:id,text,conversation_id:'c',version:1,ai_generated:actor==='ASSISTANT',
      retention_expires_at:expires,memory_turn:{completed:true,v41:scope.snapshot(store,account,c),source_id:actor==='ASSISTANT'?'b':id}};
    store.messages.set(id,m);
    return m;
  };
  return {account,c,source,p:scope.state(store,accountId)};
}

test('T69 21 条有证据的有效接续仍让位硬边界，多条时不猜，点名只取一条',async t=>{
  const {store,ids,rows,put}=fixture(t);
  const {account,c,source,p}=enrollment(store,['Q7']);
  const writer=require('../src/domain/memory-v41-write');
  put('bound','禁止使用外号',{type:'boundary'});
  let requested;
  // Seed valid, distinct task projections directly. This exercises read-side
  // capacity independently of the current write-side resume vocabulary.
  for(let i=0;i<21;i++){
    const target='编号'+String(i).padStart(2,'0')+'段';
    const user=source('source'+i,'下次继续改简历'+target);
    const asset=writer.commitFact(store,account,c,user,{category:'Q7',key:'continuation:RESUME_TASK:'+target,
      type:'CHAT_CONTINUATION',value:'RESUME_TASK',label:user.text,semantic_domain:'CHAT_INTERACTION',target,trigger:'NEXT_VISIT'});
    assert.ok(asset);
    assert.ok(scope.readableAsset(store,asset));
    p.continuations.set(asset.asset_id,{id:asset.asset_id,character_id:characterId,source_conversation:c.conversation_id,
      character_version:store.characters.get(characterId).version,task:'OPEN',opportunity:'WAITING',
      revision:1,start:Date.now()-1,end:Date.parse(asset.valid_until)});
    requested=asset.asset_id;
  }
  assert.equal(p.continuations.size,21);
  const result=await rows('接着上次的继续');
  assert.deepEqual(result.map(a=>a.asset_id),['bound']);
  assert.equal(v41.decisionFor(result).action,'CLARIFY');
  assert.doesNotMatch(JSON.stringify(v41.decisionFor(result)),/编号|第一段|简历/);
  assert.deepEqual(await ids('继续改简历编号20段'),['bound',requested]);
});

test('T67 同一目标最多附加三个有据事件，撤销其中一项保留其他关联和本人明确点名的节点',async t=>{
  const {store,ids}=fixture(t);
  const {account,c,source,p}=enrollment(store,['Q6','Q3']);
  const writer=require('../src/domain/memory-v41-write');
  const relations=require('../src/domain/memory-v41-relations');
  const add=(key,text)=>{
    const m=source(key,text);
    const [fact]=writer.directFacts(text);
    return writer.commitFact(store,account,c,m,fact);
  };
  const goal=add('g','我最近的目标是找工作');
  store.memoryV41RelationsEnabled=true;
  const children=[];
  for(const [i,name] of ['天幕','红树','长乐','洞庭'].entries()){
    children.push(add('e'+i,'我准备'+name+'面试'));
    const text=i%2?'为了找工作，我正在准备'+name+'面试':name+'面试是我的找工作目标的一部分';
    relations.collect(store,account,c,source('link'+i,text));
  }
  const read=()=>ids('我找工作这个目标呢');
  assert.equal(p.relations.size,4);
  assert.deepEqual(await read(),[goal.asset_id,...children.slice(0,3).map(a=>a.asset_id)]);
  store.messages.get('link0').memory_refused=true;
  assert.deepEqual(await read(),[goal.asset_id,...children.slice(1).map(a=>a.asset_id)]);
  assert.deepEqual(await ids('天幕面试进展如何'),[children[0].asset_id]);
  children[1].deleted_at='2026-09-01';
  assert.deepEqual(await read(),[goal.asset_id,...children.slice(2).map(a=>a.asset_id)]);
});

test('T67 一跳只取用户明确关联的同角色节点，撤销中间证据或另一端不影响独立目标', async t=>{
  const {store,rows,ids} = fixture(t);
  const writer = require('../src/domain/memory-v41-write');
  const relations = require('../src/domain/memory-v41-relations');
  const {account,c,source,p}=enrollment(store,['Q5','Q6']);
  const a=source('a','我最近的目标是找工作'), b=source('b','帮我改一下简历第一段');
  const reply=source('rep','第一段可以改为：负责需求梳理。','ASSISTANT');
  const root=writer.commitFact(store,account,c,a,{category:'Q6',type:'GOAL',key:'goal:找工作',value:'ACTIVE',
    label:a.text,stage:'ACTIVE',goal:'找工作'});
  const child=writer.commitFact(store,account,c,b,{category:'Q5',type:'CHAT_MOMENT',key:'moment:resume:第一段',value:'DISCUSSED',
    label:'我们一起修改过简历第一段',semantic_domain:'CHAT_INTERACTION',activity:'REVISE_RESUME',checkpoint:'第一段'},[b,reply]);
  const link=source('link','上次一起改简历第一段就是为了找工作');
  const read=()=>ids('我最近在忙什么？');
  relations.collect(store,account,c,link);
  assert.equal(p.relations.size,0);
  store.memoryV41RelationsEnabled=true;
  relations.collect(store,account,c,source('imagined','如果上次一起改简历第一段就是为了找工作'));
  assert.equal(p.relations.size,0);
  assert.deepEqual(await read(),[root.asset_id]);
  relations.collect(store,account,c,link);
  relations.collect(store,account,c,link);
  relations.collect(store,account,c,source('repeat',link.text));
  assert.equal(p.relations.size,1);
  assert.deepEqual(await read(),[root.asset_id,child.asset_id]);
  const [edge]=p.relations.values();
  for(const [ref,k,v] of [[edge,'to_version',2],[edge,'character_id','r2'],[edge,'active',false],[link,'memory_refused',true],
    [link,'version',2],[child,'version',2],[reply,'deleted_at','2026-01-01'],[child,'character_id','r2']]){
    const old=ref[k]; ref[k]=v;
    assert.deepEqual(await read(),[root.asset_id]);
    ref[k]=old;
  }
  assert.deepEqual(await rows('下雨了'),[]);
  link.memory_refused=true;
  relations.collect(store,account,c,source('again',link.text));
  assert.equal(edge.active,false);
  assert.equal([...p.relations.values()].filter(r=>r.active).length,1);
  assert.deepEqual(await read(),[root.asset_id,child.asset_id]);
  store.memoryV41RelationsEnabled=false;
  assert.deepEqual(await read(),[root.asset_id]);
});
