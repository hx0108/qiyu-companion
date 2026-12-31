'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { DevelopmentStore } = require('../src/domain/store');
const scope = require('../src/domain/memory-v41-scope');
const { admitMemoryTurn } = require('../src/domain/memory-turn');
const { validateProposal } = require('../src/domain/memory-v41-proposal');

function fixture(t) {
  const accountId='acct_dev_alice', conversationId='c', currentId='current';
  for (const [key,value] of Object.entries({QIYU_MEMORY_V41_MODE:'isolated',QIYU_MEMORY_V41_ACCOUNTS:accountId})) {
    const old=process.env[key];
    process.env[key]=value;
    t.after(()=>{ if(old===undefined)delete process.env[key];else process.env[key]=old; });
  }
  const store=new DevelopmentStore(), account=store.account(accountId);
  account.memory_timezone_offset_minutes=480;
  const role={account_id:accountId,character_id:'role',status:'ACTIVE',version:1};
  const now=Date.now();
  const expires=new Date(now+30*86400000).toISOString();
  const c={account_id:accountId,conversation_id:conversationId,character_id:'role',status:'OPEN',retention_expires_at:expires};
  store.characters.set('role',role);
  store.conversations.set(conversationId,c);
  const pref=scope.preference(store,account,true);
  scope.setPreference(store,account,{enabled:true,expected_version:pref.version,scope_token:pref.scope_token,
    scope_version:'v4.1',categories:['Q7','Q8']});
  const message=(id,text,actor='USER')=>{
    const m={message_id:id,conversation_id:conversationId,text,version:1,actor,ai_generated:actor==='ASSISTANT',
      created_at:new Date(now-1000).toISOString(),retention_expires_at:expires,
      memory_turn:{...admitMemoryTurn(account),completed:true,source_id:actor==='USER'?id:'input',v41:scope.snapshot(store,account,c)}};
    store.messages.set(id,m);
    return m;
  };
  const input=message('input','帮我拆解工作任务');
  const answer=message('prior','先列清单，再按优先级排序。','ASSISTANT');
  const feedback={kind:'INTERACTION_FEEDBACK',source:'u1',quote:'刚才你把事情分成两步，对我有用',related:['a1'],
    domain:'CHAT_INTERACTION',scene:'TASK_PLANNING',method:'BREAK_INTO_STEPS',polarity:'HELPFUL'};
  const task={kind:'CONTINUATION',source:'u1',quote:'明天我来，继续改项目经历',related:[],domain:'CHAT_INTERACTION',
    trigger:'NEXT_VISIT',action:'RESUME_TASK',object_text:'项目经历',time_text:'明天'};
  const user=message(currentId,feedback.quote+'。'+task.quote);
  const payload={schema_version:'memory_evidence.v4.1',items:[feedback,task]};
  const context={store,accountId,conversationId,currentId,now,byteLimit:4096,
    aliases:new Map([['u1',{id:currentId,version:'1'}],['a1',{id:'prior',version:'1',inputVersion:'1'}]])};
  return {store,account,c,user,input,answer,role,feedback,task,payload,context,p:scope.state(store,accountId),
    run:()=>validateProposal(payload,context)};
}

test('§3.2 草案两项独立定位，服务端绑定三端证据和日期，回放不暴露原话、不改变状态',t=>{
  const f=fixture(t);
  f.user.text='🌿。'+f.user.text;
  const before=structuredClone([f.payload,f.p,f.store.messages,f.store.assets]);
  const out=f.run();
  assert.equal(out.structureValid,true);
  assert.deepEqual(out.rejected,[]);
  assert.deepEqual(out.accepted.map(x=>x.category),['Q8','Q7']);
  assert.deepEqual(out.accepted[0].sources.map(x=>x.id),['current','input','prior']);
  assert.equal(out.accepted[1].trigger,'TOMORROW');
  for (const x of out.accepted) assert.equal(f.user.text.slice(x.span.start,x.span.end),f.payload.items[x.index].quote);
  assert.doesNotMatch(JSON.stringify(out),/你把事情|明天我来|按优先级/);
  assert.deepEqual(f.run(),out);
  assert.deepEqual([f.payload,f.p,f.store.messages,f.store.assets],before);
  f.payload.items=[];
  assert.deepEqual(f.run().accepted,[]);
});

test('§3.2 非法结构、伪造主键、越权字段、额外属性、码点及入口字节超限均整包拒绝',t=>{
  const f=fixture(t);
  for (const patch of [{asset_id:'private'},{source:'current'},{priority:1},{success:true},{tool:'send'},
    {permission:true},{related:['a1','a2','a3','a4','a5']},{quote:'🌿'.repeat(161)},{domain:'REAL_LIFE'},
    {action:'REMIND'},{kind:'GOAL'},{object_text:'x'.repeat(161)}]) {
    const result=validateProposal({...f.payload,items:[f.feedback,{...f.task,...patch}]},f.context);
    assert.equal(result.structureValid,false);
    assert.deepEqual(result.accepted,[]);
  }
  for(const bad of [null,{...f.payload,status:'SUCCESS'},{...f.payload,items:Array(9).fill(f.task)},
    {...f.payload,schema_version:'v3'}])assert.equal(validateProposal(bad,f.context).structureValid,false);
  f.task.quote='🌿'.repeat(160);
  assert.equal(f.run().structureValid,true);
  f.context.byteLimit=8;
  assert.equal(f.run().structureValid,false);
});

test('§3.2 Q8 依据、场景、反馈极性及版本逐个验证，独立接续保留',t=>{
  const f=fixture(t);
  for(const [obj,key,value,reason] of [
    [f.feedback,'related',['a2'],'INVALID_EVIDENCE'],[f.answer,'actor','USER','INVALID_EVIDENCE'],
    [f.answer,'ai_generated',false,'INVALID_EVIDENCE'],[f.answer,'version',2,'STALE'],
    [f.input,'version',2,'STALE'],[f.input,'text','天气不错','INVALID_EVIDENCE'],
    [f.answer,'text','听上去不错','INVALID_EVIDENCE'],[f.feedback,'polarity','UNHELPFUL','INVALID_EVIDENCE'],
    [f.answer,'conversation_id','other','OUT_OF_SCOPE'],[f.p,'categories',['Q7'],'OUT_OF_SCOPE'],
    [f.answer.memory_turn,'completed',false,'OUT_OF_SCOPE'],[f.answer,'retention_expires_at','2020-01-01','STALE']
  ]) {
    const old=obj[key];obj[key]=value;
    const result=f.run();
    assert.deepEqual(result.accepted.map(x=>x.category),['Q7'],key);
    assert.equal(result.rejected[0].reason,reason,key);
    obj[key]=old;
  }
  f.user.text=f.feedback.quote=f.feedback.quote.replace('有用','没有用');
  f.feedback.polarity='UNHELPFUL';
  assert.equal(f.run().accepted[0].polarity,'UNHELPFUL');
});

test('§3.2 被撤销、临时区间、跨角色、暂停或早期截止后拒绝，缺范围不初始化',t=>{
  const f=fixture(t);
  for(const [obj,key,value] of [[f.role,'account_id','other'],[f.role,'status','ARCHIVED'],
    [f.user,'memory_refused',true],[f.user,'deleted_at','2024-01-01'],[f.user.memory_turn.v41,'interval',80],
    [f.user.memory_turn.v41,'reported',true],[f.p,'paused',true],[f.p,'revision',99],
    [f.c,'retention_expires_at','2020-01-01'],[f.account,'revocation_epoch',55]]) {
    const old=obj[key];obj[key]=value;
    assert.deepEqual(f.run().accepted,[],key);
    obj[key]=old;
  }
  f.store.memoryV41State.clear();
  assert.deepEqual(f.run().accepted,[]);
  assert.equal(f.store.memoryV41State.size,0);
});

test('§3.2 不截断否定，不猜同名任务或时区，重复依赖同败而独立反馈仍可用',t=>{
  const f=fixture(t);
  const check=reason=>{
    const out=f.run();
    assert.deepEqual(out.accepted.map(x=>x.category),['Q8']);
    assert.ok(out.rejected.length && out.rejected.every(r=>r.reason===reason));
  };
  const text=f.user.text;
  f.user.text=text+'。'+f.task.quote;check('AMBIGUOUS');
  f.user.text=text.replace('明天','如果明天');check('INVALID_EVIDENCE');
  f.user.text=text+'，但不确定';check('INVALID_EVIDENCE');
  f.user.text=text;f.account.memory_timezone_offset_minutes=null;check('UNSUPPORTED');
  f.account.memory_timezone_offset_minutes=480;
  f.payload.items.push({...f.task,quote:'伪造片段'});check('AMBIGUOUS');
  f.payload.items.pop();
  f.p.controls.set('x',{active:true,character_id:'role',kind:'NO_PROMPT',fact_key:'continuation:RESUME_TASK:项目经历'});
  check('OUT_OF_SCOPE');
});

test('§3.2 已有合法节点只绑定版本，两个同名任务不猜，不接受伪装回复或跨区间控制',t=>{
  const f=fixture(t);
  for(const id of ['n1','n2']){
    f.p.continuations.set(id,{id,character_id:'role',character_version:1,revision:3,task:'OPEN',end:f.context.now+3600000});
    f.store.assets.set(id,{asset_id:id,version:2,type:'CHAT_CONTINUATION',account_id:f.context.accountId,
      character_id:'role',state:'ACTIVE',automatic_policy_version:'v4.1',valid_until:f.user.retention_expires_at,
      value:{fact_key:'continuation:RESUME_TASK:项目经历'}});
    f.p.evidence.set(id,{version:2,category:'Q7',character_id:'role',sources:[{id:'current',actor:'USER',version:'1'}]});
    if(id==='n1')assert.deepEqual(f.run().accepted[1].node,{id,version:2,revision:3});
  }
  assert.equal(f.run().rejected[0].reason,'AMBIGUOUS');
  f.answer.ai_generated='false';
  assert.deepEqual(f.run().accepted,[]);
  f.answer.ai_generated=true;
  f.user.text+='。不要记住这件事';
  assert.deepEqual(f.run().accepted,[]);
});
