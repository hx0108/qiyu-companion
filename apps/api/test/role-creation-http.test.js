'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { createApp } = require('../src/app');
const { DevelopmentStore } = require('../src/domain/store');

async function start(t, overrides = {}) {
  const store = new DevelopmentStore();
  let now = Date.now();
  const options = {enabled:true, demo:true, now:()=>now, textConsent:true, maxExternalCalls:100,
    generate:async()=>{ throw Error('Unexpected provider call'); },
    moderate:async()=>({decision:'PASS'}), ...overrides};
  const server = createApp({store,roleCreation:options,textModerator:options.moderate,...(overrides.replyGenerator?{replyGenerator:overrides.replyGenerator}:{})});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base = 'http://127.0.0.1:'+server.address().port+'/api/v1';
  async function api(route, body, {method=body===undefined?'GET':'POST',key=randomUUID(),bob=false,status}={}) {
    const headers = {authorization:'Bearer '+(bob?'dev-bob-token':'dev-alice-token'),'content-type':'application/json'};
    if(key) headers['idempotency-key']=key;
    const r=await fetch(base+route,{method,headers,body:JSON.stringify(body)});
    const result=await r.json();
    if(status) assert.equal(r.status,status,route+' '+JSON.stringify(result.error));
    else assert.ok(r.ok,route+' '+JSON.stringify(result.error));
    return result;
  }
  async function pass(bob=false) {
    const [n]=(await api('/required-notices',undefined,{bob})).notices;
    await api('/required-notices/'+n.notice_id+'/displayed',{notice_version:n.notice_version},{bob});
    await api('/age/declarations',{date_of_birth:'1990-01-01',confirmed_18_plus:true},{bob});
  }
  async function draft() {
    const {items} = await api('/role-catalog');
    const {template_id,revision}=items[0];
    return api('/role-drafts',{origin:'official',template_ref:{template_id,revision}},{status:201});
  }
  async function wait(op,phase='SUCCEEDED') {
    assert.ok(op.operation_id);
    for(let i=0;i<50;i++) {
      const r=await api('/role-operations/'+op.operation_id);
      if(!['RESERVED','RUNNING'].includes(r.phase)) {
        assert.equal(r.phase,phase,JSON.stringify(r.error));
        return phase==='SUCCEEDED'?api(r.result_ref):r;
      }
      await sleep(8);
    }
    assert.fail('operation did not settle');
  }
  return {api,store,pass,draft,wait,options,advance(ms){now+=ms;}};
}
function confirmation(d,mode='direct',r) {
  return {expected_rev:d.rev,opening_ref:d.opening_ref,mode,declarations:[],
    ...(r?{rehearsal_ref:{id:r.rehearsal_id,version:r.version}}:{})};
}
test('描述通过但生成卡未过审核时保留草稿，明确区分输入拦截，原回执不能再生成',async t=>{
  for(const reject of ['INPUT','OUTPUT']){
    const description='一位喜欢写短诗的朋友';
    const values={name:'合成未审内容',age_years:31,gender:'female',occupation:'图书编辑',relationship_to_user:'朋友',opening:'今天写了两句。'};
    let calls=0;
    const {api,pass,wait}=await start(t,{moderate:async({direction})=>({decision:direction===reject?'BLOCK':'PASS'}),
      generate:async()=>{calls++;return {text:JSON.stringify({schema:'role-patch.v1',unresolved:[],
        changes:Object.entries(values).map(([field,value])=>({field,value,op:'set'}))})};}});
    await pass();
    await api('/privacy/role-creation',{version:'role-creation-v1',enabled:true});
    const d=await api('/role-drafts',{origin:'generated',description},{status:201});
    const path='/role-proposals',key=randomUUID(),body={kind:'generate',target:{draft_id:d.draft_id},base_versions:d.base_versions};
    const result=await wait(await api(path,body,{key,status:202}),'BLOCKED');
    assert.equal(result.error.code,'POLICY_BLOCKED');
    assert.match(result.error.message,reject==='OUTPUT'?/生成的角色.*手动/:/描述.*修改/);
    assert.ok(!result.result_ref&&!JSON.stringify(result).includes(values.name));
    const reload=await api('/role-drafts/'+d.draft_id);
    assert.equal(reload.description,description);
    assert.equal(reload.rev,d.rev);
    assert.ok(!JSON.stringify(reload).includes(values.name));
    assert.equal((await api(path,body,{key})).operation_id,result.operation_id);
    assert.equal(calls,reject==='OUTPUT'?1:0);
  }
});
test('C1 契约保留版本发布和恢复，PATCH 不再承诺直接更新人格',()=>{
  const spec=fs.readFileSync(path.join(__dirname,'../../../contracts/openapi.yaml'),'utf8');
  assert.match(spec,/^  \/api\/v1\/characters\/\{characterId\}\/persona-versions:$/m);
  assert.match(spec,/PERSONA_DRAFT_REQUIRED/);
  assert.match(spec,/persona-versions\/\{personaVersion\}\/restore/);
});
test('RC01 入口未启用、未授权、未通过年龄时不提供目录',async t=>{
  const off=await start(t,{enabled:false});
  await off.api('/role-catalog',undefined,{status:404});
  const {api,pass}=await start(t);
  await api('/role-catalog',undefined,{status:403});
  await pass();
  const cat=await api('/role-catalog');
  assert.equal(cat.items.length,4);
  assert.equal(cat.items[0].fields.name,'周叙');
  const next=await api('/role-catalog?cursor='+cat.next_cursor);
  assert.equal(new Set([...cat.items,...next.items].map(c=>c.template_id)).size,7);
  await api('/role-drafts',{origin:'custom'},{key:null,status:400});
  await api('/role-drafts',{origin:'custom',account_id:'foreign'},{status:400});
});
test('RC02/09/12 等到确认才原子创建，重复、跨端、越权和满额均不会多写',async t=>{
  const {api,pass,store,draft}=await start(t);
  await pass(); await pass(true);
  const d=await draft(), other=await draft(), root='/role-drafts/'+d.draft_id;
  assert.equal(store.characters.size,0);
  await api(root,undefined,{bob:true,status:404});
  const body=confirmation(d),key=randomUUID();
  const [a,b]=await Promise.all([api(root+'/commit',body,{key}),api(root+'/commit',body,{key})]);
  assert.equal(a.character_id,b.character_id);
  assert.equal(a.conversation_id,(await api(root+'/commit')).conversation_id);
  await api(root+'/commit',{...body,mode:'fresh'},{key,status:409});
  await api('/role-drafts/'+other.draft_id+'/commit',confirmation(other),{status:409});
  assert.equal(store.characters.size,1);
  assert.equal(store.conversations.size,1);
  assert.equal(store.messages.size,0);
  assert.equal(store.dailyChatUsage.size,0);
  const p='/conversations/'+a.conversation_id+'/intro';
  assert.deepEqual((await api(p)).items.map(i=>i.text),[d.fields.opening]);
  await api(p,undefined,{bob:true,status:404});
});
test('RC04/05/07/08 描述与标签不覆盖，隔离 OC 不能靠手填伪造审核结论',async t=>{
  const {api,pass}=await start(t);await pass();
  const {catalog_version}=await api('/role-catalog');
  const result=await api('/role-matches',{text:'想找一个会倾听的男生，不要摄影师',tags:[],catalog_version});
  assert.ok(result.matches.length);
  assert.ok(result.matches.every(m=>m.fields.gender==='male'&&m.fields.occupation!=='旅行摄影师'));
  const d=await api('/role-drafts',{origin:'custom',description:'杭州花店',fields:{name:'漫漫'}});
  const p='/role-drafts/'+d.draft_id;
  const patch={expected_rev:d.rev,changes:[{field:'occupation',value:'花店主'}],tags:['温柔']};
  const after=await api(p,patch,{method:'PATCH'});
  assert.equal(after.fields.name,'漫漫');assert.equal(after.description,'杭州花店');
  await api(p,patch,{method:'PATCH',status:409});
  await api(p,{expected_rev:after.rev,changes:[{field:'age_years',value:17}]},{method:'PATCH',status:400});
  const oc=await api('/characters/imports',{source_text:'人物简介：虚构的成年花店店主。',original_or_authorized:true});
  const ref=oc.oc_import.import_id;
  assert.equal((await api('/role-imports')).items[0].state,'REVIEW_REQUIRED');
  await api('/role-drafts',{origin:'oc',import_ref:ref},{status:422});
  await api('/characters',{name:'另一个',import_id:ref,persona:{}},{status:422});
});
test('RC10/14 文字未授权不能试聊，过期后不恢复试聊内容',async t=>{
  const {api,draft,pass,advance,options}=await start(t,{textConsent:false});await pass();
  const d=await draft(),p='/role-drafts/'+d.draft_id;
  const startBody={expected_rev:d.rev,opening_ref:d.opening_ref,declarations:[]};
  await api(p+'/rehearsals',startBody,{status:403});
  options.textConsent=true;
  const r=await api(p+'/rehearsals',startBody);
  assert.equal(r.remaining,6);
  advance(31*60*1000);
  await api('/role-rehearsals/'+r.rehearsal_id,undefined,{status:410});
  assert.equal((await api(p)).fields.name,d.fields.name);
  advance(24*3600000);
  await api(p,undefined,{status:410});
});

const syntheticReply=()=>({text:JSON.stringify({schema:'reply-preview.v1',lines:['你慢慢说，我听着。']})});
async function openTrial(f) {
  const d=await f.draft();
  const r=await f.api('/role-drafts/'+d.draft_id+'/rehearsals',{expected_rev:d.rev,opening_ref:d.opening_ref,declarations:[]});
  return {d,r,p:'/role-drafts/'+d.draft_id,room:'/role-rehearsals/'+r.rehearsal_id};
}
function turn(r,text) { return {expected_version:r.version,draft_rev:r.draft_rev,text}; }
test('确认或撤销语气后重发同句只去除模型输入中的旧答，带入和一般追问完整保留',async t=>{
  const seen=[];
  const f=await start(t,{generate:async({text})=>{
    seen.push(JSON.parse(text));
    return {text:JSON.stringify({schema:'reply-preview.v1',lines:['本次回复'+seen.length]})};
  }});
  await f.pass();
  const {api}=f;
  const {d,r,p,room}=await openTrial(f);
  const first='我为这次比赛准备了三周。',repeat='还是没拿到名次。';
  const say=(trial,input)=>api(room+'/turns',turn(trial,input)).then(op=>f.wait(op));
  const earlier=await say(r,first),before=await say(earlier,repeat);
  const q=await api('/role-proposals',{target:{draft_id:d.draft_id},base_versions:before.base_versions,kind:'tune',instruction:'少讲道理'});
  const applied=await api('/role-proposals/'+q.proposal_id+'/apply',{base_versions:q.base_versions,accepted_paths:['advice']});
  const after=await say(await api(room),repeat);
  const retained=[r.opening,first,'本次回复1'];
  assert.deepEqual(seen[2].history.map(m=>m.content),retained);
  assert.equal(seen[2].fields.advice,'less');
  assert.deepEqual(after.turns.slice(0,2),before.turns);
  const restored=await api('/role-adjustments/'+applied.last_adjustment.change_id+'/undo',{expected_versions:after.base_versions,confirm:true});
  const undone=await say(await api(room),repeat);
  assert.deepEqual(seen[3].history.map(m=>m.content),retained);
  assert.equal(seen[3].fields.advice,d.fields.advice);
  const ordinary=await say(undone,repeat);
  assert.equal(seen[4].history.at(-1).content,'本次回复4');
  const follow=await say(ordinary,'下次你会建议我怎么练？');
  assert.equal(seen[5].history.at(-1).content,'本次回复5');
  const committed=await api(p+'/commit',confirmation(restored,'carry',follow));
  const saved=await api('/conversations/'+committed.conversation_id+'/intro');
  assert.deepEqual(saved.items.map(i=>i.text),[r.opening,...follow.turns.flatMap(m=>[m.user_text,m.assistant_text])]);
});
test('RC10/11/12/13 试聊、快捷调整、带入和撤销不冒充正式消息或记忆',async t=>{
  const seen=[], contexts=[];
  const f=await start(t,{generate:async req=>{seen.push(req);return syntheticReply();},
    replyGenerator:async(text,ctx)=>{contexts.push(ctx);return {provider:'spy',model_version:'test',ai_generated:true,reply_text:'那只蓝色茶壶还在吗？'};}});
  await f.pass();
  const {api,store}=f;
  const {d,r,p,room}=await openTrial(f);
  const body=turn(r,'今天捡到了蓝色茶壶。');
  const key=randomUUID();
  const op=await api(room+'/turns',body,{key,status:202});
  const after=await f.wait(op);
  assert.equal(after.turns.length,1);
  assert.equal(after.remaining,5);
  assert.equal((await api(room+'/turns',body,{key})).operation_id,op.operation_id);
  assert.equal(seen.length,1);
  const found=await api('/role-operations/lookup?method=POST&path='+encodeURIComponent(room+'/turns'),undefined,{key});
  assert.equal(found.phase,'SUCCEEDED');
  const q=await api('/role-proposals',{target:{draft_id:d.draft_id},base_versions:after.base_versions,kind:'tune',instruction:'少讲道理'});
  assert.equal((await api(room)).turns.length,1);
  const updated=await api('/role-proposals/'+q.proposal_id+'/apply',{base_versions:q.base_versions,accepted_paths:['advice']});
  assert.equal(updated.fields.advice,'less');
  assert.equal(store.messages.size,0);assert.equal(store.candidates.size,0);assert.equal(store.characters.size,0);
  const rev=await api(room);
  await api(p+'/commit',confirmation(updated,'direct',rev),{status:409});
  const created=await api(p+'/commit',confirmation(updated,'carry',rev));
  assert.equal(created.carried_turns,1);
  assert.equal(store.messages.size,0);assert.equal(store.candidates.size,0);
  const v='/conversations/'+created.conversation_id;
  const rows=(await api(v+'/intro')).items;
  assert.equal(rows.length,3);assert.equal(rows[1].text,body.text);
  const chat='/characters/'+created.character_id+'/adjustment-state';
  const settings=await api(chat);
  assert.equal(settings.fields.advice,'less');
  await api(v+'/messages',{content:{text:'继续聊吧'}});
  assert.equal(contexts[0].role_intro.items.at(-2).text,body.text);
  assert.equal(contexts[0].role_style.advice,'less');
  assert.equal(store.candidates.size,0);
  const reverted=await api('/role-adjustments/'+settings.last_adjustment.change_id+'/undo',{confirm:true,expected_versions:settings.base_versions});
  assert.notEqual(reverted.fields.advice,'less');
  assert.equal(store.characters.size,1);assert.equal(store.messages.size,2);
  await api(v+'/intro/'+rows[1].id,undefined,{method:'DELETE'});
  await api(v+'/messages',{content:{text:'那就慢慢说吧'}});
  assert.ok(!JSON.stringify(contexts.at(-1)).includes('蓝色茶壶'));
});
test('RC12/14 fresh 不传试聊，文字撤权和同一主体竞态使待返回的结果作废',async t=>{
  let release,entered;
  const called=new Promise(resolve=>{entered=resolve;});
  const f=await start(t,{generate:async()=>{entered();return new Promise(resolve=>{release=()=>resolve(syntheticReply());});}});
  await f.pass();
  const {api}=f;
  const {r,room,p,d}=await openTrial(f);
  const op=await api(room+'/turns',turn(r,'今天发生好多事。'));
  await called;
  await api(room+'/turns',turn(r,'还有一件事情。'),{status:409});
  await api(p+'/commit',confirmation(d,'direct',r),{status:409});
  f.options.textConsent=false;release();
  await sleep(50);
  await api(room,undefined,{status:403});
  f.options.textConsent=true;
  await f.wait(op,'FAILED');
  assert.equal((await api(room)).turns.length,0);
  f.options.generate=syntheticReply;
  const after=await f.wait(await api(room+'/turns',turn(r,'新试聊。')));
  const committed=await api(p+'/commit',confirmation(d,'fresh',after));
  assert.equal(committed.carried_turns,0);
  const items=(await api('/conversations/'+committed.conversation_id+'/intro')).items;
  assert.equal(items.length,1);
  assert.ok(!JSON.stringify(items).includes('新试聊'));
});
test('RC15 未知外部结果不自动重发，正常轮达到 6 次后仍能选择正式聊天',async t=>{
  const f=await start(t,{generate:syntheticReply});await f.pass();
  let {d,r,p,room}=await openTrial(f);
  for(let i=0;i<6;i++) r=await f.wait(await f.api(room+'/turns',turn(r,'今天怎么样呀？')));
  assert.equal(r.remaining,0);
  await f.api(room+'/turns',turn(r,'再说一句吧'),{status:429});
  await f.api(p+'/commit',confirmation(d,'fresh',r));
  const g=await start(t,{generate:async()=>{throw Error('synthetic timeout');}});await g.pass();
  const second=await openTrial(g);
  await g.wait(await g.api(second.room+'/turns',turn(second.r,'在吗？')),'UNKNOWN');
  await g.api(second.room+'/turns',turn(second.r,'在吗？'),{status:409});
});
test('RC07 自定义角色必须审核当前版本并声明权益，正式调整不能覆盖其他端的设置',async t=>{
  const f=await start(t);await f.pass();
  const {api}=f;
  const d=await api('/role-drafts',{origin:'custom',fields:{name:'漫漫',age_years:32,relationship_to_user:'朋友',occupation:'花店店主',opening:'今天窗前的花开了。'}});
  const p='/role-drafts/'+d.draft_id;
  await api(p+'/commit',confirmation(d),{status:422});
  await api(p+'/review',{expected_rev:d.rev},{status:403});
  await api('/privacy/role-creation',{version:'role-creation-v1',enabled:true});
  const ok=await f.wait(await api(p+'/review',{expected_rev:d.rev}));
  await api(p+'/commit',confirmation(ok),{status:422});
  const c=await api(p+'/commit',{...confirmation(ok),declarations:[{kind:'creative_rights',version:'v1',accepted:true}]});
  const route='/characters/'+c.character_id;
  const settings=await api(route+'/adjustment-state');
  const q=await api('/role-proposals',{target:{character_id:c.character_id},base_versions:settings.base_versions,kind:'tune',instruction:'回复短些'});
  const pref=await api(route+'/preferences');
  await api(route+'/preferences',{expected_version:pref.version,preferences:{taboos:['不要催我']}},{method:'PUT'});
  await api('/role-proposals/'+q.proposal_id+'/apply',{base_versions:q.base_versions,accepted_paths:['reply_length']},{status:409});
  await api(route+'/preferences',{expected_version:pref.version,preferences:{}},{method:'PUT',status:409});
  assert.deepEqual((await api(route+'/preferences')).preferences.taboos,['不要催我']);
});

test('RC13 版本正确的偏好局部写入保留其他子项，显式 null 可以清空',async t=>{
  const {api,pass,draft}=await start(t); await pass();
  const d=await draft(), c=await api('/role-drafts/'+d.draft_id+'/commit',confirmation(d));
  const route='/characters/'+c.character_id+'/preferences';
  const update=async preferences=>api(route,{expected_version:(await api(route)).version,preferences},{method:'PUT'});
  await update({taboos:['催促'],address_terms:{character_to_user:'云朵',user_to_character:'阿叙'},
    style:{emoji_enabled:true},schedule:{sleep_at:'22:00'}});
  const {preferences:p}=await update({style:{reply_length:'short'},address_terms:{character_to_user:null}});
  assert.deepEqual(p.taboos,['催促']);
  assert.equal(p.address_terms.character_to_user,null);
  assert.equal(p.address_terms.user_to_character,'阿叙');
  assert.equal(p.style.emoji_enabled,true);
  assert.equal(p.schedule.sleep_at,'22:00');
});
test('RC14 正式文字撤权后，旧端带回 sample_ref 也只能得到虚构示例',async t=>{
  const f=await start(t);await f.pass();
  const {api,draft}=f,d=await draft();
  const c=await api('/role-drafts/'+d.draft_id+'/commit',confirmation(d));
  await api('/privacy/role-creation',{version:'role-creation-v1',enabled:true});
  await api('/conversations/'+c.conversation_id+'/messages',{content:{text:'要保密的蓝色茶壶'}});
  const sample_ref=[...f.store.messages.values()].find(m=>m.actor==='USER').message_id;
  f.options.textConsent=false;
  const current=await api('/characters/'+c.character_id+'/adjustment-state');
  const q=await api('/role-proposals',{target:{character_id:c.character_id},base_versions:current.base_versions,
    kind:'tune',instruction:'回复短些',sample_ref},{status:201});
  assert.ok(q.proposal_id && !JSON.stringify(q).includes('蓝色茶壶'));
  assert.ok(![...f.store.roleCreationAccounts.values()][0].proposals.get(q.proposal_id).sample_ref);
});
test('RC08 相同的待审 OC 不能改走手填、生成或匹配发送，账号间不串联',async t=>{
  const f=await start(t);await f.pass();await f.pass(true);
  const {api}=f,source_text='一位以蓝色为主题的独立摄影师，三十岁。';
  await api('/characters/imports',{source_text,original_or_authorized:true});
  const {catalog_version}=await api('/role-catalog');
  const description='  一位以蓝色为主题的 独立摄影师，三十岁。';
  for(const body of [{origin:'custom',fields:{personality:source_text}},{origin:'generated',description}]) {
    const r=await api('/role-drafts',body,{status:422});
    assert.equal(r.error.code,'OC_RIGHTS_REVIEW_REQUIRED');
  }
  await api('/role-matches',{text:source_text,catalog_version},{status:422});
  await api('/role-drafts',{origin:'custom',description},{bob:true,status:201});
});
test('RC15 未知回执只允许核账，不复发上游、不返还已发生的调用，不改历史请求',async t=>{
  let sent=0;
  const f=await start(t,{generate:async()=>{sent++;throw Error('synthetic timeout');}});await f.pass();
  const {d,r,p,room}=await openTrial(f), key=randomUUID();
  const path=room+'/turns',b=turn(r,'你好');
  const pending=await f.api(path,b,{key});
  await f.wait(pending,'UNKNOWN');
  const [aid,state]=[...f.store.roleCreationAccounts][0];
  const usage=[...state.usage.values()][0],cost=usage.external_calls;
  const {reconcile}=require('../src/role-creation/operations');
  const x={aid,state,store:f.store,now:f.options.now()};
  const review={operationId:pending.operation_id,decision:'CHARGED',ticket:randomUUID(),reviewer:randomUUID()};
  await assert.rejects(reconcile(x,{...review,ticket:''}));
  assert.equal(usage.rehearsal_reserved,1);
  await reconcile(x,review);
  assert.equal(usage.rehearsal_reserved,0);
  assert.equal(usage.external_calls,cost);
  await assert.rejects(reconcile(x,review));
  assert.equal((await f.api(path,b,{key})).phase,'FAILED');
  assert.equal(sent,1);
  await f.api(p+'/commit',confirmation(d,'direct',r));
});

test('RC01/14 灰度关闭后保留查询、撤权与清理，禁止开通和副作用',async t=>{
  const f=await start(t);await f.pass();
  const {d,r,p,room}=await openTrial(f);
  const consent='/privacy/role-creation';
  await f.api(consent,{version:'role-creation-v1',enabled:true});
  f.options.enabled=false;f.options.readExisting=true;
  await f.api('/role-creation-events',{event:'creation_view',exposure_id:randomUUID()},{status:503});
  await f.api(room+'/turns',turn(r,'我今年16岁'),{status:503});
  assert.equal((await f.api(p)).draft_id,d.draft_id);
  await f.api(consent,{version:'role-creation-v1',enabled:false});
  await f.api(consent,{version:'role-creation-v1',enabled:true},{status:503});
  assert.equal((await f.api(consent)).enabled,false);
  await f.api(p,{expected_rev:d.rev},{method:'DELETE',status:202});
});
test('RC03 已下架的旧角色保留开场与文字，首页和调整面板停止返回媒体引用',async t=>{
  const f=await start(t);await f.pass();
  const d=await f.draft(),c=await f.api('/role-drafts/'+d.draft_id+'/commit',confirmation(d));
  const route='/characters/'+c.character_id+'/adjustment-state';
  assert.ok((await f.api(route)).fields.voice_id);
  f.options.demo=false;
  const fields=(await f.api(route)).fields;
  assert.equal(fields.voice_id,undefined);
  assert.equal(fields.art_id,undefined);
  const state=[...f.store.roleCreationAccounts.values()][0];
  const result=require('../src/role-creation').home({character:c,conversation:c},{roleCreation:state},'acct_dev_alice',f.options);
  assert.equal(result.role_presentation.voice_id,undefined);
  assert.equal(result.role_presentation.art_id,undefined);
  assert.equal(result.role_presentation.has_intro,true);
  assert.equal((await f.api('/conversations/'+c.conversation_id+'/intro')).items[0].text,d.fields.opening);
});
test('RC12 同一用户仅余一个名额时两份草稿同时转正，未获名额的草稿仍可恢复',async t=>{
  const f=await start(t);await f.pass();
  const env={QIYU_THREE_CHARACTERS:'enabled',QIYU_THREE_CHARACTER_ACCOUNTS:'acct_dev_alice'};
  for(const [k,v] of Object.entries(env)){
    const previous=process.env[k];process.env[k]=v;
    t.after(()=>{if(previous===undefined)delete process.env[k];else process.env[k]=previous;});
  }
  const make=async d=>f.api('/role-drafts/'+d.draft_id+'/commit',confirmation(d));
  await make(await f.draft());await make(await f.draft());
  const choices=await Promise.all([f.draft(),f.draft()]);
  const outcome=await Promise.allSettled(choices.map(make));
  assert.equal(outcome.filter(v=>v.status==='fulfilled').length,1);
  const loser=outcome.findIndex(v=>v.status==='rejected');
  assert.match(outcome[loser].reason.message,/CHARACTER_CAPACITY_REACHED/);
  assert.equal((await f.api('/role-drafts/'+choices[loser].draft_id)).rev,choices[loser].rev);
  assert.equal(f.store.characters.size,3);
  assert.equal(f.store.conversations.size,3);
});
test('RC08 应用按 UTF-8 字节限制导入，八千汉字可受理，超长元数据也拒绝',async t=>{
  const f=await start(t);await f.pass();
  const body={source_text:'云'.repeat(8000),original_or_authorized:true};
  await f.api('/characters/imports',body);
  await f.api('/characters/imports',{...body,source_text:'云'.repeat(8001)},{status:400});
  await f.api('/characters/imports',{...body,excess:'云'.repeat(15000)},{status:413});
});

test('邮箱配置只放行受审目录、已圈定账号及已确认的审核限额，不借用开发素材',()=>{
  const {emailRoleCreation}=require('../src/role-creation/config');
  const {switches}=require('../src/role-creation');
  const {catalog}=require('../src/role-creation/content');
  const moderate=async()=>({decision:'PASS'});
  const setup=env=>emailRoleCreation(Object.fromEntries(Object.entries(env).map(([k,v])=>['QIYU_ROLE_CREATION'+(k?'_'+k:''),v])),moderate);
  assert.equal(setup({}),null);
  assert.deepEqual(setup({READ_EXISTING:'enabled'}),{enabled:false,readExisting:true});
  const env={'':'enabled',COMMIT:'enabled',CATALOG:'[]'};
  assert.throws(()=>setup(env),/reviewed role catalog/);
  env.CATALOG=JSON.stringify([{template_id:'zhou-xu',revision:1,review_ref:'fixture',asset_ref:'fixture',
    voice_id:'demo-1',audio_id:'1',voice_ref:'fixture',expires_at:new Date(Date.now()+60_000).toISOString()}]);
  assert.throws(()=>setup(env),/rollout scope/);
  env.ACCOUNTS='approved';
  assert.throws(()=>setup(env),/cleanup/);
  env.CLEANUP='enabled';env.PRIVACY_APPROVED='enabled';
  assert.throws(()=>setup(env),/limit/);
  for (const k of ['ACCOUNT_CALL_LIMIT','HOURLY_CALL_LIMIT','DAILY_CALL_LIMIT','MODERATION_HOURLY_CALL_LIMIT',
    'MODERATION_DAILY_CALL_LIMIT','MODERATION_MAX_CONCURRENT','MODERATION_COST_MICROS',
    'MODERATION_HOURLY_BUDGET_MICROS','MODERATION_DAILY_BUDGET_MICROS']) env[k]='5';
  const config=setup(env);
  assert.ok(!switches(config,'outside').enabled && switches(config,'approved').enabled);
  assert.ok(!config.generate);
  const [card]=catalog(config);
  assert.equal(card.fields.voice_id,undefined);
  assert.equal(card.audio_id,undefined);
});

const tuneDraft=(d,r)=>({target:{draft_id:d.draft_id},kind:'tune',instruction:'少讲道理',base_versions:r.base_versions});
const applyAdvice=(api,q)=>api('/role-proposals/'+q.proposal_id+'/apply',{base_versions:q.base_versions,accepted_paths:['advice']});
test('另一设备确认调整后，旧试聊页不能恢复草稿，刷新并确认后才能放弃',async t=>{
  const f=await start(t);await f.pass();
  const {api}=f,{d,r,p,room}=await openTrial(f);
  const applied=await applyAdvice(api,await api('/role-proposals',tuneDraft(d,r)));
  const leave={expected_version:r.version,discard_adjustments:true};
  for(const body of [leave,{...leave,draft_rev:d.rev},{...leave,draft_rev:applied.rev,expected_version:r.version+1}]){
    const result=await api(room,body,{method:'DELETE',status:409});
    assert.equal(result.error.code,'VERSION_CONFLICT');
    assert.equal((await api(p)).fields.advice,'less');
    assert.equal((await api(room)).draft_rev,applied.rev);
  }
  const key=randomUUID(),request={...leave,draft_rev:applied.rev};
  await api(room,request,{method:'DELETE',key,status:202});
  await api(room,request,{method:'DELETE',key,status:200});
  const current=await api(p);
  assert.equal(current.rev,applied.rev+1);
  assert.equal(current.fields.advice,d.fields.advice);
  assert.equal(current.rehearsal,null);
});
test('旧客户端仅结束试聊不恢复草稿时仍可保留另一设备确认的偏好',async t=>{
  const f=await start(t);await f.pass();
  const {api}=f,{d,r,p,room}=await openTrial(f);
  const applied=await applyAdvice(api,await api('/role-proposals',tuneDraft(d,r)));
  await api(room,{expected_version:r.version,discard_adjustments:false},{method:'DELETE',status:202});
  const after=await api(p);
  assert.equal(after.rev,applied.rev);assert.equal(after.fields.advice,'less');
  assert.equal(after.rehearsal,null);
});
test('关闭调校后拒绝新申请和已有候选的应用，已确认的草稿调整仍可撤销',async t=>{
  const f=await start(t);await f.pass();
  const {api,options}=f,{d,r,p}=await openTrial(f);
  const applied=await applyAdvice(api,await api('/role-proposals',tuneDraft(d,r)));
  const next={...tuneDraft(d,applied),instruction:'更温柔'};
  const q=await api('/role-proposals',next);
  options.adjustment=false;
  await api('/role-proposals',next,{status:503});
  await api('/role-proposals/'+q.proposal_id+'/apply',{base_versions:q.base_versions,accepted_paths:['tone']},{status:503});
  const current=await api(p);
  assert.equal(current.rev,applied.rev);
  const undo='/role-adjustments/'+current.last_adjustment.change_id+'/undo';
  const result=await api(undo,{expected_versions:current.base_versions,confirm:true});
  assert.equal(result.fields.advice,d.fields.advice);
  assert.equal(result.last_adjustment,null);
});
test('仅保留读取时，已确认的正式偏好只允许本人按版本撤销一次',async t=>{
  const f=await start(t);await f.pass();await f.pass(true);
  const {api,options}=f,d=await f.draft();
  const {character_id}=await api('/role-drafts/'+d.draft_id+'/commit',confirmation(d));
  const route='/characters/'+character_id+'/adjustment-state';
  const {base_versions}=await api(route);
  const body={target:{character_id},kind:'tune',instruction:'少讲道理',base_versions};
  const after=await applyAdvice(api,await api('/role-proposals',body));
  Object.assign(options,{enabled:false,readExisting:true});
  const undo='/role-adjustments/'+after.last_adjustment.change_id+'/undo';
  const request={expected_versions:after.base_versions,confirm:true};
  await api('/role-proposals',{...body,base_versions:after.base_versions},{status:503});
  await api(undo,request,{bob:true,status:404});
  await api(undo,{...request,expected_versions:base_versions},{status:409});
  const restored=await api(undo,request);
  assert.equal(restored.fields.advice,d.fields.advice);
  await api(undo,request,{status:409});
});
test('退回只读时本人仍能读写过的文字并删除草稿，授权失效的素材不再返回或复用',async t=>{
  const f=await start(t);await f.pass();await f.pass(true);
  const {api,options}=f,d=await f.draft(),p='/role-drafts/'+d.draft_id;
  const revised=await api(p,{expected_rev:d.rev,description:'只读测试保留自己的描述'},{method:'PATCH'});
  assert.ok(revised.fields.art_id&&revised.fields.voice_id);
  Object.assign(options,{enabled:false,readExisting:true});
  assert.equal((await api(p)).fields.art_id,revised.fields.art_id);
  options.demo=false;
  await api(p,undefined,{bob:true,status:404});
  const read=await api(p);
  assert.equal(read.description,revised.description);
  assert.equal(read.fields.art_id,undefined);assert.equal(read.fields.voice_id,undefined);
  assert.equal(read.rev,revised.rev);
  await api(p,{expected_rev:read.rev,description:'不应写入'},{method:'PATCH',status:503});
  options.enabled=true;
  await api(p+'/commit',confirmation(read),{status:422});
  options.enabled=false;
  await api(p,{expected_rev:read.rev},{method:'DELETE',status:202});
  assert.equal((await api('/role-drafts')).items.length,0);
});
test('Kimi 试聊配置下，仅有创作授权不能发起远端调校，快捷示例仍可本地预览',async t=>{
  const calls=[];
  const f=await start(t,{dialogueModel:'kimi-k3',textConsent:false,
    moderate:async()=>{calls.push('moderation');return {decision:'PASS'}},
    generate:async()=>{calls.push('model');throw Error('unexpected external call')}});
  await f.pass();
  const {api}=f,d=await f.draft();
  await api('/privacy/role-creation',{version:'role-creation-v1',enabled:true});
  const body=tuneDraft(d,d);
  const q=await api('/role-proposals',body,{status:201});
  assert.equal(q.preview_source,'example');
  const denial=await api('/role-proposals',{...body,instruction:'回复温柔并且简短'},{status:403});
  assert.equal(denial.error.code,'FEATURE_NOT_ENABLED');
  assert.deepEqual(calls,[]);
});
test('启用 Kimi 后旧角色同句对照仍按原路由，新草稿试聊和对照才走新路由',async t=>{
  const routed=[];
  const f=await start(t,{generate:async({dialogue,legacyDialogue})=>{
    routed.push([dialogue,legacyDialogue===true]);
    return {text:JSON.stringify({schema:'reply-preview.v1',lines:['我在听。']})};
  }});
  await f.pass();
  const {api}=f,original=await f.draft();
  const {character_id,conversation_id}=await api('/role-drafts/'+original.draft_id+'/commit',confirmation(original));
  await api('/conversations/'+conversation_id+'/messages',{content:{text:'今天天气不错'}});
  const sample_ref=[...f.store.messages.values()].find(m=>m.actor==='USER').message_id;
  f.options.dialogueModel='kimi-k3';
  await api('/privacy/role-creation',{version:'role-creation-v1',enabled:true});
  const {base_versions}=await api('/characters/'+character_id+'/adjustment-state');
  await f.wait(await api('/role-proposals',{target:{character_id},base_versions,kind:'tune',instruction:'少讲道理',sample_ref}));
  assert.deepEqual(routed,[[true,true]]);
  const g=await start(t,{dialogueModel:'kimi-k3',generate:f.options.generate});
  await g.pass();
  await g.api('/privacy/role-creation',{version:'role-creation-v1',enabled:true});
  const {d,r,room}=await openTrial(g);
  const result=await g.wait(await g.api(room+'/turns',turn(r,'今天天气不错')));
  await g.wait(await g.api('/role-proposals',{...tuneDraft(d,result),sample_ref:result.turns[0].turn_id}));
  assert.deepEqual(routed,[[true,true],[true,false],[true,false]]);
});
test('关闭 Kimi 路由时其已建角色仍能本地调校，拒绝把远端调校发送到其他模型',async t=>{
  const external=[];
  const f=await start(t,{dialogueModel:'kimi-k3',
    generate:async()=>{external.push('model');throw Error('unexpected model')},
    moderate:async()=>{external.push('moderation');return {decision:'PASS'}}});
  await f.pass();
  const {api,options}=f,d=await f.draft();
  const {character_id}=await api('/role-drafts/'+d.draft_id+'/commit',confirmation(d));
  options.dialogueModel=undefined;
  await api('/privacy/role-creation',{version:'role-creation-v1',enabled:true});
  const {base_versions}=await api('/characters/'+character_id+'/adjustment-state');
  const body={kind:'tune',target:{character_id},base_versions};
  await api('/role-proposals',{...body,instruction:'更温柔'},{status:201});
  await api('/role-proposals',{...body,instruction:'温柔些，少给建议'},{status:503});
  assert.deepEqual(external,[]);
});
test('关闭 OC 导入阻止已批准快照新建和旧草稿继续写入，允许回读、删除和手填创建',async t=>{
  const f=await start(t);await f.pass();
  const {api,options,store}=f;
  const source={source_text:'背景：书店。\n年龄：29岁\n关系：朋友\n性格：耐心',original_or_authorized:true};
  const item=await api('/characters/imports',source);
  const import_ref=item.oc_import.import_id;
  const review=store.contentRightsReviews.get(item.content_rights_review.review_id);
  review.state='APPROVED';
  const draft=await api('/role-drafts',{origin:'oc',import_ref});
  const path='/role-drafts/'+draft.draft_id;
  await api('/privacy/role-creation',{version:'role-creation-v1',enabled:true});
  const edited=await api(path,{expected_rev:draft.rev,confirmations:Object.keys(draft.provenance),
    changes:[{field:'name',value:'小竹'},{field:'opening',value:'我刚刚收拾好书架。'}]},{method:'PATCH'});
  const ready=await f.wait(await api(path+'/review',{expected_rev:edited.rev}));
  assert.equal(ready.status,'READY');
  options.ocImport=false;
  assert.equal((await api('/role-imports')).items[0].state,'APPROVED');
  assert.equal((await api(path)).fields.name,'小竹');
  await api('/characters/imports',source,{status:503});
  await api('/characters',{name:'旁路',import_id:import_ref},{status:503});
  assert.equal(store.ocImports.size,1);
  await api('/role-drafts',{origin:'oc',import_ref},{status:503});
  await api('/role-proposals',tuneDraft(ready,ready),{status:503});
  await api(path,{expected_rev:ready.rev,description:'不应生效'},{method:'PATCH',status:503});
  await api(path+'/rehearsals',{expected_rev:ready.rev,opening_ref:ready.opening_ref},{status:503});
  await api(path+'/commit',confirmation(ready),{status:503});
  assert.equal(store.characters.size,0);
  options.accounts=['other'];
  assert.equal((await api(path)).rev,ready.rev);
  await api(path,{expected_rev:ready.rev},{method:'DELETE',status:202});
  options.accounts=null;
  const manual=await api('/role-drafts',{origin:'custom',fields:{
    name:'小晴',age_years:32,relationship_to_user:'老朋友',occupation:'旅行摄影师',opening:'刚拍到一朵云。'}});
  const route='/role-drafts/'+manual.draft_id;
  const approved=await f.wait(await api(route+'/review',{expected_rev:manual.rev}));
  const created=await api(route+'/commit',{...confirmation(approved),declarations:[{kind:'creative_rights',version:'v1',accepted:true}]});
  assert.equal(created.status,'COMMITTED');
});
