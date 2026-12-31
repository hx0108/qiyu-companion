'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {DevelopmentStore}=require('../src/domain/store');
const {rankAssetsForContext}=require('../src/app');
const scope=require('../src/domain/memory-v41-scope');
const {recall,decisionFor,lifeEventsForContext}=require('../src/domain/memory-v41-recall');
const {commitFact}=require('../src/domain/memory-v41-write');

function fixture(t){
  const accountId='acct_dev_alice',characterId='test';
  for(const [k,v] of Object.entries({QIYU_MEMORY_V41_MODE:'isolated',QIYU_MEMORY_V41_ACCOUNTS:accountId})){
    const old=process.env[k];process.env[k]=v;
    t.after(()=>{if(old===undefined)delete process.env[k];else process.env[k]=old;});
  }
  const store=new DevelopmentStore(),account=store.account(accountId);
  store.characters.set(characterId,{account_id:accountId,character_id:characterId,status:'ACTIVE',version:1});
  const put=(asset_id,display_text,value={},extra={})=>{
    const row={asset_id,account_id:accountId,character_id:characterId,type:'development_note',state:'ACTIVE',
      index_state:'PENDING',version:1,created_at:'2026-03-10T00:00:00Z',display_text,value,...extra};
    store.assets.set(asset_id,row);
    return row;
  };
  const stage=(id,name,round,when,extra={},instance_id=name)=>put(id,name+'面试'+(round||'已结束'),{event:{
    anchor:name+'面试',stage:round?'IN_PROGRESS':'COMPLETED',round,instance_id,effective_at:when,...extra}});
  const rows=(text,history=[])=>rankAssetsForContext(store,accountId,characterId,text,null,history);
  const ids=async(...a)=>(await rows(...a)).map(r=>r.asset_id);
  const capped=(query,limit)=>recall({store,accountId,characterId,assets:[...store.assets.values()],query,limit});
  const life=(query,selected=[])=>lifeEventsForContext(store,accountId,characterId,query,[],selected).map(r=>r.event_id);
  return {store,account,accountId,characterId,put,stage,rows,ids,capped,life};
}

test('Q3 同公司各轮与多个企业独立拆解，第二个对象不得覆盖第一个对象的轮次',async t=>{
  const {stage,ids}=fixture(t);
  for(const name of ['蓝桥','知秋']){
    stage(name+'1',name,'一面','2026-01-01');
    stage(name+'2',name,'二面','2026-01-03');
    stage(name+'3',name,null,'2026-01-05');
  }
  assert.deepEqual(await ids('蓝桥的一面和二面分别怎么样？'),['蓝桥1','蓝桥2']);
  assert.deepEqual(await ids('蓝桥一面和蓝桥二面进展如何'),['蓝桥1','蓝桥2']);
  assert.deepEqual(await ids('蓝桥的第二轮和知秋一面呢'),['蓝桥2','知秋1']);
  assert.deepEqual(await ids('蓝桥和知秋两场面试各到哪儿了？像上次一样分两步帮我理一下'),['蓝桥3','知秋3']);
});

test('Q3 未知对象不串用轮次，裁剪后单独标记缺项，状态没有人名或公司名',async t=>{
  const {stage,rows,capped}=fixture(t);
  stage('a','蓝桥','一面','2026-01-01');
  stage('b','知秋','二面','2026-01-03');
  const mixed=await rows('蓝桥和未名前两家面试怎么样了');
  assert.deepEqual(decisionFor(mixed).targets,['resolved','missing']);
  const clipped=await capped('蓝桥和知秋的面试各到哪步了？',1);
  assert.deepEqual(clipped.map(a=>a.asset_id),['a']);
  assert.deepEqual(decisionFor(clipped).targets,['resolved','missing']);
  assert.deepEqual(decisionFor(clipped).failures,['OVER_BUDGET']);
  assert.doesNotMatch(JSON.stringify(decisionFor(clipped)),/蓝桥|知秋/);
});

test('Q3 不同问句和逗号也能分隔公司，未知公司的二面不能反向挂到第一家',async t=>{
  const {stage,rows,ids}=fixture(t);
  stage('a1','蓝桥','一面','2026-01-01');
  stage('a2','蓝桥','二面','2026-01-02');
  for(const text of ['蓝桥一面，红叶二面分别怎么样','蓝桥一面呢？红叶二面呢？']){
    const result=await rows(text);
    assert.deepEqual(result.map(a=>a.asset_id),['a1']);
    assert.deepEqual(decisionFor(result).targets,['resolved','missing']);
  }
  assert.deepEqual(await ids('蓝桥科技面试怎么样了'),[]);
  assert.deepEqual(await ids('蓝桥公司面试怎么样了'),['a2']);
});

test('Q3 日期前缀各自约束后方公司，时间精度不足时不猜，明确同日先后按实际时刻选',async t=>{
  const {stage,ids}=fixture(t);
  stage('a1','蓝桥','一面','2026-01-01');
  stage('a2','蓝桥','二面','2026-01-02');
  stage('b1','翠竹','一面','2026-02-01');
  stage('b2','翠竹','二面','2026-02-02');
  assert.deepEqual(await ids('2026年1月1日蓝桥面试和2026年2月1日翠竹面试各怎样了'),['a1','b1']);
  const first=stage('c1','熙月','一面','2026-03-03T23:00:00Z',{source_utc_offset_minutes:480,time_precision:'DAY'});
  stage('c2','熙月','二面','2026-03-04T00:00:00Z',{source_utc_offset_minutes:480});
  assert.deepEqual(await ids('熙月面试进展如何'),[]);
  delete first.value.event.time_precision;
  assert.deepEqual(await ids('熙月面试进展如何'),['c2']);
});

test('Q3 用户按事实日期问历史阶段，晚补旧日期不能覆盖最新，未覆盖日期不拿其他日期填空',async t=>{
  const {stage,ids,rows}=fixture(t);
  stage('latest','蓝桥',null,'2026-03-04T06:00:00Z');
  stage('early','蓝桥','一面','2026-03-01T05:00:00Z').created_at='2026-03-20T01:00:00Z';
  assert.deepEqual(await ids('蓝桥面试最新进展'),['latest']);
  assert.deepEqual(await ids('2026年3月1日蓝桥面试进展如何'),['early']);
  assert.deepEqual(await ids('蓝桥面试在2026-03-01的进展如何'),['early']);
  const gap=await rows('蓝桥面试在2026年3月2日有什么消息');
  assert.deepEqual(gap,[]);
  assert.deepEqual(decisionFor(gap).targets,['missing']);
});

test('Q3 相对日期依赖来源时区，缺时区拒绝用写入时间冒充真实顺序',async t=>{
  const {stage,rows,ids}=fixture(t);
  stage('current','蓝桥',null,'2026-03-03');
  const backfill=stage('backfill','蓝桥','一面');
  backfill.display_text='我昨天完成了蓝桥面试的一面';
  backfill.created_at='2026-03-10T00:00:00Z';
  backfill.value.expressed_at='2026-03-01T18:00:00Z';
  backfill.value.event.source_utc_offset_minutes=480;
  assert.deepEqual(await ids('蓝桥面试最新进展如何'),['current']);
  assert.deepEqual(await ids('蓝桥面试在2026年3月1日进展如何'),['backfill']);
  delete backfill.value.event.source_utc_offset_minutes;
  const uncertain=await rows('蓝桥面试最新进展如何');
  assert.deepEqual(uncertain,[]);
  assert.equal(decisionFor(uncertain).action,'CLARIFY');
});

test('Q3 事实日期可区分同名批次，缺批次宁可澄清，明确轮次不跨批次补全',async t=>{
  const {stage,ids,rows}=fixture(t);
  stage('a','蓝桥','一面','2026-01-05',{},'old');
  stage('b','蓝桥','二面','2026-03-06',{},'new');
  assert.deepEqual(await ids('2026-01-05蓝桥面试怎么样了'),['a']);
  const noDate=await rows('蓝桥一面怎么样了');
  assert.deepEqual(noDate,[]);
  assert.equal(decisionFor(noDate).action,'CLARIFY');
});

test('Q3 只问已知轮次时，同天两轮可分别回答，最新结果同精度冲突不能猜',async t=>{
  const {stage,ids,rows}=fixture(t);
  stage('a','蓝桥','一面','2026-01-05');
  stage('b','蓝桥','二面','2026-01-05');
  assert.deepEqual(await ids('蓝桥一面怎么样了'),['a']);
  const latest=await rows('蓝桥最新进展呢');
  assert.deepEqual(latest,[]);
  assert.equal(decisionFor(latest).action,'CLARIFY');
});

test('Q1 真实姓名与角色称呼可同时问，居住历史不得迁移到现在的饮品',async t=>{
  const {put,ids}=fixture(t);
  put('name','我叫冬青',{fact_key:'user.name',fact_value:'冬青'});
  put('nick','以后叫我小冬',{fact_key:'role.nickname',fact_value:'小冬'});
  put('past','我以前住在苏州',{fact_key:'user.residence.history:苏州',fact_value:'苏州',temporal_scope:'HISTORY'});
  put('present','我住在杭州');
  put('milk','我喜欢喝牛奶');
  assert.deepEqual((await ids('我的真名和昵称分别是什么')).sort(),['name','nick']);
  assert.deepEqual((await ids('我以前住在哪，现在平时爱喝什么')).sort(),['milk','past']);
  assert.deepEqual(await ids('我朋友住哪儿，我自己现在住哪儿'),['present']);
  assert.deepEqual(await ids('我朋友住哪儿，她喜欢喝什么'),[]);
});

test('Q2 同句的不同饮品各取自己的时段和极性，具体品种不退化为大类',async t=>{
  const {put,ids}=fixture(t);
  put('latte','我喜欢喝拿铁');
  put('limit','我晚上不喝咖啡',{fact_key:'restriction.drink:coffee:EVENING',fact_value:'avoid',daypart:'EVENING'});
  put('tea','我喜欢喝茶');
  put('hot','我喜欢喝热茶',{fact_key:'user.preference.drink:hot_tea',fact_value:'like'});
  assert.deepEqual(await ids('热茶我喜欢喝吗'),['hot']);
  assert.deepEqual((await ids('早上选拿铁，晚上选热茶怎么样')).sort(),['hot','latte']);
  assert.deepEqual((await ids('晚上选拿铁，早上选热茶怎么样')).sort(),['hot','limit']);
  assert.deepEqual(await ids('我不喝拿铁，热茶适合我吗'),['limit','hot']);
});

test('Q2 咖啡大类的否定不能被拿铁偏好或预算拆开，旧键等价记录不占重复位',async t=>{
  const {put,ids,capped}=fixture(t);
  put('refusal','我不喜欢喝咖啡',{fact_key:'user.preference.drink:coffee',fact_value:'dislike'});
  put('latte','我喜欢喝拿铁',{fact_key:'user.preference.drink:latte',fact_value:'like'});
  put('tea1','我喜欢喝茶');
  put('tea2','我喜欢喝茶');
  assert.deepEqual(await ids('帮我选一杯拿铁'),['refusal']);
  assert.deepEqual(await ids('我喜欢拿铁吗'),['refusal','latte']);
  assert.ok(!(await capped('我喜欢拿铁吗',1)).some(a=>a.asset_id==='latte'));
  assert.equal((await ids('我平时爱喝茶吗')).length,1);
});

test('Q2 明确对象可以跨新旧键去重，推荐大类时不能把同类可选项盖过明确询问的另一种饮品',async t=>{
  const {put,capped,ids}=fixture(t);
  put('a','我喜欢喝拿铁',{fact_key:'user.preference.drink:latte',fact_value:'like'});
  put('b','我喜欢喝拿铁',{fact_key:'v2:preference:拿铁',fact_value:'like'});
  put('c','我喜欢喝美式',{fact_key:'user.preference.drink:americano',fact_value:'like'});
  put('d','我喜欢喝茶');
  assert.equal((await ids('拿铁我喜欢喝吗')).length,1);
  const result=await capped('我喜欢喝咖啡和茶吗',2);
  assert.ok(result.some(a=>a.asset_id==='d'));
  assert.ok(result.some(a=>a.asset_id!=='d'));
});

test('T81 等待索引时角色替换或同条证据修订，旧快照不得出站',async t=>{
  for(const change of ['archive','replace','edit']){
    const {store,put,rows,characterId}=fixture(t);
    const tea=put('tea','我喜欢喝茶');
    store.loadMemoryV3Recall=async()=>{
      if(change==='archive')store.characters.set(characterId,{...store.characters.get(characterId),status:'ARCHIVED'});
      if(change==='replace')store.assets.set('tea',{...tea,state:'DELETED'});
      if(change==='edit')tea.version++;
      return {threads:[],topicAssets:[]};
    };
    await assert.rejects(rows('我喜欢喝茶吗'),{code:'MEMORY_CONTEXT_CHANGED'});
  }
});

test('Q1 旧版与新版同维当前值冲突不按主键选，未决状态不能被独立入口绕开',async t=>{
  const {put,ids,capped}=fixture(t);
  put('old','现居苏州',{fact_key:'residence.current_city',fact_value:'苏州'});
  put('new','我住在杭州',{fact_key:'user.residence',fact_value:'杭州'});
  put('open','我喜欢喝茶',{fact_key:'user.preference.drink:tea',fact_value:'like'},{fact_conflict:'OPEN'});
  assert.deepEqual(await ids('我现在住哪里'),[]);
  assert.deepEqual(await capped('我爱喝什么',20),[]);
});

test('Q8 弱方法不能覆盖当前直接要求、缺失或歧义事件，独立任务场景仍可用',async t=>{
  const {store,account,accountId,characterId,stage,ids,put}=fixture(t);
  const pref=scope.preference(store,account,true);
  scope.setPreference(store,account,{enabled:true,expected_version:pref.version,scope_token:pref.scope_token,
    scope_version:'v4.1',categories:['Q7','Q8']});
  const expires=new Date(Date.now()+86400000).toISOString();
  const c={account_id:accountId,character_id:characterId,conversation_id:'c',status:'OPEN',retention_expires_at:expires};
  store.conversations.set('c',c);
  const source=(id,text,actor='USER')=>{
    const row={actor,message_id:id,text,conversation_id:'c',version:1,ai_generated:actor==='ASSISTANT',
      retention_expires_at:expires,memory_turn:{completed:true,v41:scope.snapshot(store,account,c),source_id:actor==='ASSISTANT'?'i':id}};
    store.messages.set(id,row);return row;
  };
  const input=source('i','帮我梳理工作任务'),assistant=source('a','先整理，再分工。','ASSISTANT');
  const user=source('u','刚才你把事情分成两步，对我有用');
  const feedback=commitFact(store,account,c,user,{category:'Q8',key:'feedback:task:a',type:'INTERACTION_FEEDBACK',
    value:'HELPFUL',semantic_domain:'CHAT_INTERACTION',scene:'TASK_PLANNING',method:'BREAK_INTO_STEPS',
    label:'梳理任务时可以分步说明'},[user,input,assistant]);
  assert.deepEqual(await ids('一堆任务从哪儿下手'),[feedback.asset_id]);
  assert.deepEqual(await ids('一堆任务从哪儿下手，像上次一样分两步帮我理一下'),[]);
  assert.deepEqual(await ids('未名面试怎么样？面试从哪儿下手'),[]);
  stage('a','蓝桥','一面','2026-01-05',{},'old');
  stage('b','蓝桥','二面','2026-03-06',{},'new');
  assert.deepEqual(await ids('蓝桥面试怎么样，接下来从哪儿下手'),[]);
  put('style','聊工作烦恼时先听',{fact_key:'style.work_vent',fact_value:'LISTEN_FIRST'});
  assert.deepEqual(await ids('这次工作很烦，这一堆事从哪儿下手'),['style']);
  const evidence=scope.state(store,accountId).evidence.get(feedback.asset_id);
  evidence.category='Q7';
  assert.deepEqual(await ids('这一堆任务从哪里下手'),[]);
  evidence.category='Q8';
  feedback.display_text='刚才你把事情分成两步，对我有用';
  assert.deepEqual(await ids('这一堆任务从哪里下手'),[]);
});

test('Q3 旧事件投影不得绕过分批歧义或用当前阶段回答历史轮次',async t=>{
  const {store,put,life}=fixture(t);
  for(const [id,name] of [['a','蓝桥'],['b','蓝桥'],['c','知秋']]){
    const row=put(id,name+'面试',{}, {type:'life_event'});
    store.lifeEvents.set(id,{account_id:row.account_id,character_id:row.character_id,event_id:id,version:1,
      current_asset_id:id,asset_version:1,title:name+'面试',domain:'REAL_LIFE',status:'COMPLETED'});
  }
  assert.deepEqual(life('知秋一面进展怎么样'),[]);
  assert.deepEqual(life('蓝桥和知秋面试分别怎么样了'),['c']);
  assert.deepEqual(life('知秋面试结果呢'),['c']);
});
