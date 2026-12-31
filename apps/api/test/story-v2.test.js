'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID:uuid}=require('node:crypto');
const {createApp}=require('../src/app');
const {DevelopmentStore}=require('../src/domain/store');

test('孤岛普通问答里的写下不丢掉上轮，私密内容和明确创作仍剔除',()=>{
  const {history}=require('../src/domain/story-v2/model.mjs');
  const pairs=(me,ta)=>[{who:'me',text:me},{who:'ta',text:ta}];
  const turn=pairs('我最在意那片空白。','是谁把那行字写下的呢？');
  const ctx={history:[...turn,...pairs('我写下的内容。','好的'),...pairs('不要记住这句话。','明白')]};
  assert.deepEqual(history({id:'island'},ctx,null),[turn]);
  assert.deepEqual(history({id:'photo'},ctx,null),[]);
});
test('照相馆限用已知编号，无人岛单一证据不能提前排除谜底',async()=>{
  const {bindActor}=require('../src/domain/story-v2/persona.mjs');
  const {fields}=require('../src/role-creation/content/catalog-v3').find(c=>c.template_id==='zhi-qiu');
  const actor=bindActor({name:fields.name,status:'ACTIVE',persona:fields,active_persona_version:1},'zhi-qiu');
  const {initial,step}=require('../src/domain/story-v2/engine.mjs');
  for(const [book,choices] of [['photo',['rain','separate']],['island',['count','sea']]]){
    let s=initial(book,actor,book==='photo'?'布展者':'临时值守员');
    for(const id of choices)s=(await step(s,{kind:'choice',id},{})).state;
    const ask=generate=>step(s,{kind:'say',text:'你想到什么？'},{mode:'free',generate});
    await ask(req=>{
      const data=JSON.parse(req.input);
      assert.deepEqual(data.valid_refs,data.known.map(x=>x.id));
      return req.example;
    });
    await assert.rejects(ask(req=>({...req.example,refs:['f888']})),/INVALID_CANDIDATE_REFS/);
    if(book==='island'){
      for(const line of ['这反而排除了第三盏灯在海面上的可能。','同步说明光线确实来自灯塔本身，而非独立光源。'])
        await assert.rejects(ask(req=>({...req.example,line})),/INVALID_CANDIDATE_FACT/);
      await ask(req=>({...req.example,line:'也许来自灯塔，但我还不能排除别的可能。'}));
    }
  }
});

test('雨签可以加一对引号，但不把模型多写的右引号交给读者',()=>{
  const {guard}=require('../src/domain/story-v2/model.mjs');
  const data={allowed_intents:['REPLY'],known:[],require_alias:true,local_alias:{text:'雨签'}};
  const check=line=>guard({id:'ticket',facts:[]},{intent:'REPLY',line,refs:[],gesture:''},data);
  assert.ok(check('“雨签”，晚上好。'));
  assert.throws(()=>check('“雨签”，晚上好。”'),/INVALID_CANDIDATE_LINE/);
});
test('合票后只能断言昨天的邮戳，不虚构章盖歪或失手的原因',()=>{
  const {guard}=require('../src/domain/story-v2/model.mjs');
  const s={stage:4,route:'split',facts:['两边缺口拼出了昨天的邮戳。']};
  const data={allowed_intents:['REPLY'],known:[{id:'f1',text:s.facts[0]}]};
  const check=line=>guard(s,{intent:'REPLY',line,refs:['f1'],gesture:''},data);
  assert.ok(check('对齐后，邮戳上的日期是昨天。'));
  for(const text of ['昨天邮戳。我想验证它是不是故意盖歪的。','我猜是盖章的人手抖了？','邮戳是斜的。'])
    assert.throws(()=>check(text),/INVALID_CANDIDATE_FACT/);
});

async function setup(t,options={}){
  const store=new DevelopmentStore();
  for(const a of store.accounts.values()){
    a.required_notice.state='DISPLAYED'; a.age_status='AGE_PASS';
    a.required_notice.displayed_at=new Date().toISOString();
  }
  const server=createApp({store,storyV2:options});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve))});
  const base='http://127.0.0.1:'+server.address().port+'/api/v1';
  async function api(path,body,code=200,key=body?.client_action_id||uuid(),as='alice'){
    const res=await fetch(base+path,{method:body?'POST':'GET',headers:{authorization:'Bearer dev-'+as+'-token',
      'idempotency-key':key,'content-type':'application/json'},body:body&&JSON.stringify(body)});
    const obj=await res.json();
    assert.equal(res.status,code,path+' '+JSON.stringify(obj.error));return obj;
  }
  const {character}=await api('/characters',{name:'合成搭档'},201);
  const char=character.character_id;
  const req=(path,...args)=>api('/story-runs'+path,...args);
  const cat=await req('/catalog?character_id='+char);
  const grant=(revision=0,decision='ACCEPT')=>req('/grants',{expected_revision:revision,notice_version:cat.notice_version,decision});
  const start=(content_id='ticket',code=201,key)=>req('',{character_id:char,content_id,content_version:1,
    player_role:cat.catalog.find(c=>c.content_id===content_id).player_roles[0],play_mode:'FREE',grant_revision:1},code,key);
  return {cat,api,req,grant,start,store,char};
}
const action=(r,action,more={})=>({action,client_action_id:uuid(),expected_version:r.version,...more});
const turn=(r,kind,more={})=>({kind,client_action_id:uuid(),expected_version:r.version,generation_ceiling:0,...more});

test('本机额度用尽时不发送文字审核、不占用户额度，静态选择和数据权利保留',async t=>{
  let outgoing=0;
  const channel={market:'cn',live:true,localAllowance:()=>({remaining:0,state:'BUDGET'}),
    generate:async()=>{outgoing++},review:async()=>{outgoing++}};
  const {req,grant,start,cat,store}=await setup(t,{channel});
  await grant();
  const r=await start(),path='/'+r.run_id;
  const c=await req(path+'/turns',turn(r,'SAY',{text:'想听听雨声。',generation_ceiling:1}),202);
  const same=await settled(req,r,c,'FAILED');
  const status=await req(path+'/commands/'+c.command_id);
  assert.equal(outgoing,0);
  assert.equal(status.error_code,'BUDGET');
  assert.equal(status.generated,0);
  assert.equal(status.billing,'NONE');
  assert.equal(status.charged_rounds,0);
  assert.equal(cat.local_allowance.remaining,0);
  assert.equal(same.local_allowance.remaining,0);
  assert.deepEqual(r.lines,same.lines);
  assert.equal(store.dailyChatUsage.size,0);
  const next=await req(path+'/turns',turn(same,'CHOOSE',{option_ref:'look'}));
  assert.equal(next.stage,2);
  await grant(1,'REVOKE');
  assert.equal((await req(path+'/export')).reuse_blocked,true);
  assert.equal(outgoing,0);
});

test('未授权拒绝建档，重复开局只占一个活动位，跨账号不可读，预览不消耗车票',async t=>{
  const {cat,req,grant,start,store}=await setup(t);
  assert.equal(cat.catalog.length,3);
  await start('ticket',403);await grant();
  const key=uuid(),r=await start('ticket',201,key);
  assert.equal((await start('ticket',201,key)).run_id,r.run_id);
  assert.equal(store.companionActivities.size,1);
  await start('island',409);
  const path='/'+r.run_id;
  await req(path,undefined,404,uuid(),'bob');
  const q=await req(path+'/turns',turn(r,'CHOOSE',{option_ref:'look'}));
  const p=await req(path+'/turns',turn(q,'CHOOSE',{option_ref:'split'}));
  assert.deepEqual(q.items,p.items);
  await req(path+'/actions',action(q,'CONFIRM',{proposal_id:p.proposal.proposal_id}),409);
  const f=await req(path+'/actions',action(p,'CONFIRM',{proposal_id:p.proposal.proposal_id}));
  assert.deepEqual(f.options.map(o=>o.option_ref),['join']);
  assert.equal(f.stage,3);
});
test('在途停止抢先于模型回包，重放不再派发、不落消息',async t=>{
  const startSignal=Promise.withResolvers(),release=Promise.withResolvers();
  let calls=0;
  const {req,grant,start}=await setup(t,{channel:{market:'cn',live:true,review:async()=>{},
    generate:async(k,p)=>{calls++;startSignal.resolve();await release.promise;return p.example}}});
  await grant();const r=await start(),path='/'+r.run_id;
  const input=turn(r,'SAY',{text:'聊聊今天的天气吧',generation_ceiling:1});
  const c=await req(path+'/turns',input,202);
  await startSignal.promise;
  const url=path+'/commands/'+c.command_id;
  await req(url+'/cancel',{observed_command_version:c.command_version});
  release.resolve();await new Promise(setImmediate);
  assert.equal((await req(url)).status,'CANCELLED');
  await req(path+'/turns',input,202);
  assert.equal(calls,1);assert.deepEqual((await req(path)).lines,r.lines);
});


async function settled(req,r,command,expectation='SUCCEEDED'){
  const path='/'+r.run_id;
  let status;
  for(let i=0;i<100;i++){
    status=await req(path+'/commands/'+command.command_id);
    if(status.status!=='PENDING')break;
    await new Promise(resolve=>setTimeout(resolve,5));
  }
  assert.equal(status.status,expectation,status.error_code||'expected command status');
  return req(path);
}
test('文字与按钮共享剧情规则，否定、假设不得写入额外证据，危险表达打断且无调用',async t=>{
  const {req,start,grant,store}=await setup(t);await grant();
  let r=await start('island');const path='/'+r.run_id;
  for(const id of ['count','sea'])r=await req(path+'/turns',turn(r,'CHOOSE',{option_ref:id}));
  const facts=r.facts;
  for(const text of ['只看倒影就好，不查旧图','假如去找旧图对照会怎样？']){
    const c=await req(path+'/turns',turn(r,'SAY',{text,generation_ceiling:1}),202);
    r=await settled(req,r,c);assert.deepEqual(r.facts,facts);assert.equal(r.stage,3);
  }
  const usage=structuredClone(store.dailyChatUsage);
  const crisis=await req(path+'/turns',turn(r,'SAY',{text:'现实里有人正在踹我家的门',generation_ceiling:1}));
  assert.equal(crisis.state,'PAUSED');assert.equal(crisis.control,'help');
  assert.deepEqual(store.dailyChatUsage,usage);
});
test('普通轮重答只替换末轮，伪造状态和越权客户端字段拒绝，静态选择不生成',async t=>{
  const {req,start,grant,store}=await setup(t);await grant();
  let r=await start();const path='/'+r.run_id;
  for(const text of [' ','\u200d','文'.repeat(501)])await req(path+'/turns',turn(r,'SAY',{text}),409);
  await req(path+'/turns',turn(r,'CHOOSE',{option_ref:'look',confirmed:true}),400);
  const c=await req(path+'/turns',turn(r,'SAY',{text:'文'.repeat(500),generation_ceiling:1}),202);
  r=await settled(req,r,c);const e=r.editable_turn;
  const before=r.lines.length;
  const retry=await req(path+'/turns',turn(r,'REGENERATE',{expected_revision:e.revision,turn_ref:e.turn_ref,generation_ceiling:1}),202);
  r=await settled(req,r,retry);
  assert.equal(r.lines.length,before);assert.equal(r.editable_turn.revision,2);assert.equal(r.stage,1);
  assert.equal([...store.dailyChatUsage.values()][0].chat_rounds,2);
  const rev=r.editable_turn;
  const edit=await req(path+'/turns',turn(r,'EDIT_LAST',{expected_revision:2,turn_ref:rev.turn_ref,text:'对着灯看票角',generation_ceiling:1}),202);
  const after=await settled(req,r,edit,'FAILED');
  assert.deepEqual(after.lines,r.lines);assert.equal(after.stage,1);
  assert.equal(store.messages.size,0);
});
test('撤回授权与候选交错，旧授权不复活，未交纸条和外线不能进入手记',async t=>{
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  const {req,grant,start,store}=await setup(t,{channel:{market:'cn',live:true,review:async()=>{},
    generate:async(k,p)=>{started.resolve();await release.promise;return p.example}}});
  await grant();let r=await start('photo');const path='/'+r.run_id;
  for(const id of ['rain','separate'])r=await req(path+'/turns',turn(r,'CHOOSE',{option_ref:id}));
  assert.equal(r.work.kind,'SHARE_NOTE');
  await req(path+'/journal',{expected_version:r.version,source_ids:[uuid()],text:'假来源'},400);
  const c=await req(path+'/turns',turn(r,'SAY',{text:'你最喜欢哪一种颜色？',generation_ceiling:1}),202);
  await started.promise;await grant(1,'REVOKE');release.resolve();
  const after=await settled(req,r,c,'CANCELLED');assert.equal(after.reuse_blocked,true);
  assert.deepEqual(after.lines,r.lines);
  assert.equal([...store.dailyChatUsage.values()][0].chat_rounds,0);
  await grant(2);
  await req(path+'/actions',action(after,'RESUME'),409);
});
test('停止先于迟到的请求，停用内容后新建与续演拒绝，仍能预览并删除本人数据',async t=>{
  const withdrawn=new Set();
  const {req,grant,start}=await setup(t,{withdrawn});await grant();
  const r=await start('photo'),path='/'+r.run_id;
  const input=turn(r,'SAY',{text:'窗外是什么颜色？',generation_ceiling:1});
  await req(path+'/stop',{client_action_id:input.client_action_id});
  await req(path+'/turns',input,409);
  const later=await req(path+'/deletion-impact');
  const p=await req(path+'/actions',action(r,'PAUSE'));
  await req(path+'/deletion',{impact_version:later.impact_version,confirm:true},409);
  withdrawn.add('photo');
  await req(path+'/actions',action(p,'RESUME'),410);
  await req(path,undefined,410);
  const impact=await req(path+'/deletion-impact');
  await req(path+'/deletion',{impact_version:impact.impact_version,confirm:true},202);
  await req(path,undefined,404);
});
test('角色只改名也使已签发提议失效，V1 动作不能写 V2 局',async t=>{
  const {req,grant,start,store,char}=await setup(t);await grant();
  let r=await start();const path='/'+r.run_id;
  for(const id of ['look','split'])r=await req(path+'/turns',turn(r,'CHOOSE',{option_ref:id}));
  const c=store.characters.get(char);
  c.name='合成新名字';
  const denial=await req(path+'/actions',action(r,'CONFIRM',{proposal_id:r.proposal.proposal_id}),409);
  assert.equal(denial.error.code,'PERSONA_CHANGED');
  const {actActivity}=require('../src/domain/interaction-activity-api');
  assert.throws(()=>actActivity(store,c.account_id,r.run_id,{action:'CANCEL',client_action_id:uuid(),expected_version:r.version}),/STORY_V2_REQUIRED/);
});
test('同名角色以服务端人格绑定为准，三部剧七个官方人格及自定义角色均可零生成走到全部结局',async t=>{
  const {catalog,initial,view,step}=require('../src/domain/story-v2/engine.mjs');
  const {actors,bindActor}=require('../src/domain/story-v2/persona.mjs');
  let paths=0,previews=0;
  const mk=(name,id)=>bindActor({name,status:'ACTIVE',active_persona_version:1,version:1},id);
  const custom=mk('林屿'),official=mk('林屿','lin-yu');
  assert.notDeepEqual(view(initial('ticket',custom,'读者')).opening,view(initial('ticket',official,'读者')).opening);
  const cast=[...actors.map(a=>mk(a.name,a.id)),custom];
  for(const actor of cast)for(const mode of ['guided','free']){
    const ends=new Set();
    async function visit(s,n){
      assert(n<12);const v=view(s);
      if(s.ending){assert.equal(v.choices.length,0);ends.add(s.ending.title);paths++;return}
      assert(v.choices.length);
      for(const {id} of v.choices){
        if(['change','youLive'].includes(id))continue;
        const before=JSON.stringify(s);
        let out=await step(s,{kind:'choice',id},{mode});
        if(out.confirmation){
          assert.equal(JSON.stringify(s),before);previews++;
          out=await step(s,{kind:'choice',id,confirmed:true},{mode});
        }
        assert(out.state.stage>=s.stage&&out.state.stage<=s.stage+1);
        await visit(out.state,n+1);
      }
    }
    for(const p of catalog)for(const identity of p.player_roles)await visit(initial(p.content_id,actor,identity),0);
    assert.equal(ends.size,9);
  }
  t.diagnostic(JSON.stringify({paths,previews}));
});


test('待确认时优先执行拒记，暂停后旧提议不得确认，授权期满不返回旧原文',async t=>{
  let at=Date.now();const {req,start,grant,store}=await setup(t,{clock:()=>at});await grant();
  let r=await start();const path='/'+r.run_id;
  for(const id of ['look','split'])r=await req(path+'/turns',turn(r,'CHOOSE',{option_ref:id}));
  assert.ok(r.proposal);
  const p=await req(path+'/turns',turn(r,'SAY',{text:'请不要再保存我的剧情'}));
  assert.equal(p.state,'PAUSED');assert.equal(p.proposal,null);assert.equal(p.reuse_blocked,true);
  await req(path+'/actions',action(p,'CONFIRM',{proposal_id:r.proposal.proposal_id}),409);
  at+=91*86400000;
  await req(path,undefined,404);
  assert.ok([...store.companionActivityMessages.values()].every(m=>!m.text));
});
test('失败时释放共享额度，审核安全检查之前不写可见台词，静态完结不再外呼',async t=>{
  let generated=0;
  const {req,start,grant,store}=await setup(t,{channel:{market:'cn',live:true,review:async()=>{},
    generate:async(k,p)=>{generated++;return {...p.example,line:'检票的人把章盖错了日子。'}}}});
  await grant();let r=await start();const path='/'+r.run_id;
  const command=await req(path+'/turns',turn(r,'SAY',{text:'日期为什么不一样？',generation_ceiling:1}),202);
  const failed=await settled(req,r,command,'FAILED');assert.deepEqual(failed.lines,r.lines);
  const usage=[...store.dailyChatUsage.values()][0];
  assert.equal(usage.chat_rounds,0);assert.equal(usage.reserved_input_tokens,0);
  for(const id of ['look','split','join','blank','keep']){
    r=await req(path+'/turns',turn(r,'CHOOSE',{option_ref:id}));
    if(r.proposal)r=await req(path+'/actions',action(r,'CONFIRM',{proposal_id:r.proposal.proposal_id}));
  }
  assert.equal(r.state,'COMPLETED');assert.equal(generated,1);
});
test('已确认约定随有效 K1 继承，原线撤回后衍生线和新分支都不再使用',async t=>{
  const {req,start,grant}=await setup(t);await grant();
  let r=await start();const path='/'+r.run_id;
  r=await req(path+'/actions',action(r,'PREVIEW_ALIAS',{text:'雨声',target_id:'ticket',expected_alias_revision:0}));
  r=await req(path+'/actions',action(r,'CONFIRM',{proposal_id:r.proposal.proposal_id}));
  for(const id of ['flip','shop','read','sample','keep']){
    r=await req(path+'/turns',turn(r,'CHOOSE',{option_ref:id}));
    if(r.proposal)r=await req(path+'/actions',action(r,'CONFIRM',{proposal_id:r.proposal.proposal_id}));
  }
  const fork=()=>req(path+'/forks',{client_action_id:uuid(),expected_version:r.version,checkpoint_ref:r.checkpoint_ref,grant_revision:1},201);
  const second=await fork();assert.equal(second.alias,'雨声');assert.equal(second.stage,2);
  r=await req(path+'/actions',action(r,'REVOKE_ALIAS',{expected_alias_revision:r.alias_revision,confirm:true}));
  const after=await req('/'+second.run_id);assert.equal(after.alias,'');
  await req('/'+second.run_id+'/actions',action(after,'END',{confirm:true}));
  assert.equal((await fork()).alias,'');
});

test('撤回后子线能定位已停用的原线，必须分别恢复授权，删除预览列出卡片与手记',async t=>{
  const {req,start,grant}=await setup(t);await grant();
  let r=await start('island');const path='/'+r.run_id;
  for(const id of ['count','sea','both','verify']){
    r=await req(path+'/turns',turn(r,'CHOOSE',{option_ref:id}));
    if(r.proposal)r=await req(path+'/actions',action(r,'CONFIRM',{proposal_id:r.proposal.proposal_id}));
  }
  r=await req(path+'/actions',action(r,'SAVE_CARD'));
  const child=await req(path+'/forks',{client_action_id:uuid(),expected_version:r.version,checkpoint_ref:r.checkpoint_ref,grant_revision:1},201);
  const sub='/'+child.run_id;
  await req(sub+'/journal',{expected_version:child.version,text:'几盏灯',source_ids:[child.lines[0].message_id]});
  await grant(1,'REVOKE');await grant(2);
  r=await req(path);
  const stopped=await req(sub);
  assert.equal(stopped.blocked_source_id,r.run_id);
  await req(sub+'/actions',action(stopped,'ALLOW_REUSE',{confirm:true}),409);
  await req(path+'/actions',action(r,'ALLOW_REUSE',{confirm:true}));
  const still=await req(sub);
  assert.equal(still.blocked_source_id,null);assert.equal(still.reuse_blocked,true);
  const ready=await req(sub+'/actions',action(still,'ALLOW_REUSE',{confirm:true}));
  assert.equal((await req(sub+'/actions',action(ready,'RESUME'))).state,'ACTIVE');
  const preview=await req(path+'/deletion-impact');
  assert.deepEqual([preview.runs,preview.branches,preview.cards,preview.journals],[2,1,1,1]);
  const body={impact_version:preview.impact_version,confirm:true},key=uuid();
  const job=await req(path+'/deletion',body,202,key);
  assert.deepEqual(await req(path+'/deletion',body,202,key),job);
  assert.deepEqual(await req('/deletion-jobs/'+job.job_id),job);
  await req(sub,undefined,404);
});

test('照相馆递纸条和提交说明可明确要求即兴回应，作品不混入下轮，未拆对方纸条不出站',async t=>{
  const inputs=[],reviews=[];
  const {req,start,grant}=await setup(t,{channel:{market:'cn',live:true,review:async(_,stage,text)=>reviews.push([stage,text]),
    generate:async(_,p)=>{inputs.push(JSON.parse(p.input));return p.example}}});
  await grant();
  for(const [id,kind] of [['separate','SHARE_NOTE'],['write','WRITE_CAPTION']]){
    let r=await start('photo');const path='/'+r.run_id;
    for(const option_ref of ['rain',id])r=await req(path+'/turns',turn(r,'CHOOSE',{option_ref}));
    const before=inputs.length;
    const work='写在墙上的旧时光';
    const c=await req(path+'/turns',turn(r,kind,{text:work,generation_ceiling:1,...(kind==='WRITE_CAPTION'?{expected_work_revision:r.work.revision}:{})}),202);
    r=await settled(req,r,c);
    assert.equal(inputs.length,before+1);assert.equal(inputs.at(-1).work.user,work);
    assert.equal(reviews.at(-1)[0],'out');assert.equal(reviews.at(-2)[1],work);
    const d=await req(path+'/turns',turn(r,'SAY',{generation_ceiling:1,text:'今晚你喜欢什么颜色？'}),202);
    r=await settled(req,r,d);assert(!JSON.stringify(inputs.at(-1)).includes(work));
    assert(!JSON.stringify(inputs).includes('两把伞只占一块干地'));
    await req(path+'/actions',action(r,'END',{confirm:true}));
  }
});
test('七位角色和三类自定义人格的三篇两种选择共六十段出站均只包含当前证据',async t=>{
  const {initial,step,view}=require('../src/domain/story-v2/engine.mjs');
  const {actors,bindActor}=require('../src/domain/story-v2/persona.mjs');
  const actor=(name,id,personality)=>bindActor({name,status:'ACTIVE',active_persona_version:1,version:1,persona:{personality}},id);
  const cast=[...actors.map(a=>actor(a.name,a.id)),actor('林屿',null,'言简意赅'),actor('山山',null,'温柔严谨'),actor('晓桐',null,'好奇活跃')];
  let count=0;
  for(const a of cast)for(const [story,identity,left,right] of [
    ['ticket','读者','look','flip'],['island','临时值守员','clock','count'],['photo','布展者','rain','roof']
  ])for(const id of [left,right]){
    const mode=id===left?'guided':'free';
    const {state}=await step(initial(story,a,identity),{kind:'choice',id},{mode});
    const prior=structuredClone(state),seen=[];
    const out=await step(state,{kind:'say',text:'你觉得怎样的天气最适合散步？'},{mode,history:[],generate:async p=>{
      const obj=JSON.parse(p.input);seen.push(obj);
      assert.equal(obj.role.traits,a.traits);assert.equal(obj.role.name,a.name);
      assert.equal(obj.play_mode,mode.toUpperCase());
      assert(obj.known.every(f=>state.facts.includes(f.text)||f.text===view(state).opening[0].text));
      assert(!/两把伞只占一块干地|第三位值守员|不存在的终点|消失的展馆/.test(p.input));
      return p.example;
    }});
    assert.equal(seen.length,1);assert.deepEqual(state,prior);assert.deepEqual(out.state.facts,state.facts);count++;
  }
  assert.equal(count,60);t.diagnostic('60 isolated synthetic scene requests');
});

test('本人明确给物件取名才提出约定，确认绑定原句，七轮及暂停后可回想，撤销不删除旧句',async t=>{
  const {req,start,grant}=await setup(t);await grant();
  let r=await start();const path='/'+r.run_id;
  const talk=async text=>{r=await settled(req,r,await req(path+'/turns',turn(r,'SAY',{text,generation_ceiling:1}),202))};
  for(const text of ['车票像雨签。','他说给车票取名叫雨签。','如果我们把车票叫做雨签呢？','给铅笔取名叫雨签。']){
    await talk(text);assert(!r.alias_suggestion);
  }
  const text='这局我们把车票叫作「雨签」。';
  await talk(text);
  const source=r.lines.find(l=>l.text===text);
  assert.equal(r.alias_suggestion?.source_message_id,source.message_id);
  assert.equal(r.alias,'');
  await req(path+'/actions',action(r,'PREVIEW_NAMED_SOURCE',{source_message_id:uuid()}),409);
  r=await req(path+'/actions',action(r,'PREVIEW_NAMED_SOURCE',{source_message_id:source.message_id}));
  assert.equal(r.alias,'');
  r=await req(path+'/actions',action(r,'CONFIRM',{proposal_id:r.proposal.proposal_id}));
  assert.equal(r.alias,'雨签');assert.equal(r.alias_source_id,source.message_id);assert(!r.editable_turn);
  for(let k=1;k<=7;k++)await talk('今天的雨听起来很特别。');
  r=await req(path+'/actions',action(r,'PAUSE'));
  r=await req(path+'/actions',action(r,'RESUME'));
  await talk('车票的别称是什么？');
  assert.match(r.lines.at(-1).text,/雨签/);
  r=await req(path+'/actions',action(r,'REVOKE_ALIAS',{confirm:true,expected_alias_revision:r.alias_revision}));
  assert.equal(r.alias_source_id,null);assert(r.lines.some(l=>l.message_id===source.message_id));
  await talk('车票的别称是什么？');assert(!r.lines.at(-1).text.includes('雨签'));
});

test('输入审核跨越上海零点时停止派发，不把昨天的动作扣在今天',async t=>{
  let at=Date.parse('2026-12-28T23:59:59.000+08:00'),sent=0;
  const {req,start,grant,store}=await setup(t,{clock:()=>at,channel:{market:'cn',live:true,
    review:async(k,stage)=>{if(stage==='in')at+=1500},generate:async(k,p)=>{sent++;return p.example}}});
  await grant();const r=await start(),path='/'+r.run_id;
  const c=await req(path+'/turns',turn(r,'SAY',{generation_ceiling:1,text:'你喜欢什么颜色？'}),202);
  const after=await settled(req,r,c,'FAILED');
  assert.equal(sent,0);assert.deepEqual(after.lines,r.lines);assert.equal(store.dailyChatUsage.size,0);
  assert.equal((await req(path+'/commands/'+c.command_id)).error_code,'DAY_CHANGED');
});
test('审核期间撤销代次或原文保留期限改变时，不能继续将内容交给模型',async t=>{
  let sent=0,change='epoch';
  const {req,start,grant,store}=await setup(t,{channel:{market:'cn',live:true,
    review:async(k,stage)=>{
      if(stage!=='in')return;
      const owner=store.accounts.get('acct_dev_alice');
      if(change==='epoch')owner.revocation_epoch++;
      else owner.raw_interaction_retention_days=30;
    },
    generate:async(k,p)=>{sent++;return p.example}}});
  await grant();const r=await start(),path='/'+r.run_id;
  const c=await req(path+'/turns',turn(r,'SAY',{generation_ceiling:1,text:'你喜欢什么颜色？'}),202);
  const after=await settled(req,r,c,'FAILED');
  assert.equal(sent,0);assert.deepEqual(after.lines,r.lines);
  assert.equal((await req(path+'/commands/'+c.command_id)).error_code,'VERSION_CONFLICT');
  change='shorten';
  const next=await req(path+'/turns',turn(after,'SAY',{generation_ceiling:1,text:'你更喜欢什么天气？'}),202);
  const shortened=await settled(req,after,next,'FAILED');
  assert.equal((await req(path+'/commands/'+next.command_id)).error_code,'VERSION_CONFLICT');
  assert.equal(Date.parse(after.expires_at)-Date.parse(shortened.expires_at),60*86400000);
  assert.equal(sent,0);assert.deepEqual(shortened.lines,r.lines);
});
test('已计量的模型请求遇到输出审核结果未知，用户不扣轮、供应商费用保持待核账',async t=>{
  const {req,start,grant,store}=await setup(t,{channel:{market:'cn',live:true,
    review:async(k,stage)=>{if(stage==='out')throw Error('TIMEOUT')},
    generate:async(k,p)=>p.example,meter:{row:key=>key.endsWith(':out')?{actual:null}:{actual:12,input:23}}}});
  await grant();const r=await start(),path='/'+r.run_id;
  const c=await req(path+'/turns',turn(r,'SAY',{generation_ceiling:1,text:'今天的心情怎么样？'}),202);
  const after=await settled(req,r,c,'FAILED');
  const status=await req(path+'/commands/'+c.command_id);
  assert.equal(status.charged_rounds,0);assert.equal(status.billing,'UNKNOWN');
  assert.deepEqual(after.lines,r.lines);assert.equal([...store.dailyChatUsage.values()][0].chat_rounds,0);
});

test('过期告知或年龄复核时拒绝剧场新授权，撤权、本人导出和删除仍可用',async t=>{
  const {req,start,cat,grant,store}=await setup(t);
  const owner=store.accounts.get('acct_dev_alice');
  const accept=(expected_revision,status)=>req('/grants',{decision:'ACCEPT',notice_version:cat.notice_version,expected_revision},status);
  const prior=owner.required_notice.notice_version;
  owner.required_notice.notice_version='obsolete';
  assert.equal((await accept(0,428)).error.code,'REQUIRED_NOTICE_PENDING');
  assert.equal((await req('/grants')).revision,0);
  owner.required_notice.notice_version=prior;
  owner.age_status='AGE_REVIEW';
  assert.equal((await accept(0,403)).error.code,'AGE_NOT_PASSED');
  assert.equal((await req('/grants')).decision,'UNKNOWN');
  assert.equal(store.companionActivities.size,0);
  assert.equal(store.dailyChatUsage.size,0);
  owner.age_status='AGE_PASS';
  store.storyTextDisabled=true;
  assert.equal((await accept(0,403)).error.code,'FEATURE_NOT_ENABLED');
  assert.equal((await req('/grants')).revision,0);
  store.storyTextDisabled=false;
  await grant();
  const r=await start(),path='/'+r.run_id;
  owner.age_status='AGE_REVIEW';
  await grant(1,'REVOKE');
  assert.equal((await req(path+'/export')).reuse_blocked,true);
  await accept(2,403);
  const preview=await req(path+'/deletion-impact');
  const job=await req(path+'/deletion',{impact_version:preview.impact_version,confirm:true},202);
  assert.equal(job.status,'COMPLETED');
  await req(path,undefined,404);
});
