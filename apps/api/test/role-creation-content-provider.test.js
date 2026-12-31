'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  catalog, assets, createRoleGenerator, propose, parseIntent, rehearse, quickTune, review
} = require('../src/role-creation/content');
const {buildMessages}=require('../src/providers/qwen-adapter');
const templates=catalog({demo:true});
const fields=templates[0].fields;
const usage={prompt_tokens:200,completion_tokens:9,total_tokens:209};
function model(value) {return {text:JSON.stringify(value),providerRequestId:'mock-id',modelVersion:'isolated',usage};}
const lines=(...lines)=>({schema:'reply-preview.v1',lines});
const patch=(values,preview)=>({
  schema:'role-patch.v1', changes:Object.keys(values).map(field=>({field,op:'set',value:values[field],basis:'explicit_request'})),
  unresolved:[], ...(preview?{preview}: {})
});
function synthetic(value) {
  const calls=[],receipts=[];
  return {
    calls,receipts,
    beforeCall:async info=>calls.push('preflight:'+info.kind),
    onUsage:async info=>receipts.push(info),
    moderate:async ({direction})=>{calls.push(direction);return {decision:'PASS',providerRequestId:'mock-check'};},
    generate:async input=>{calls.push('generate');return model(typeof value==='function'?value(input):value);}
  };
}
test('专用 JSON 生成走单次 Qwen 适配，不接受正文注入系统段，不启用普通聊天回退', async ()=>{
  const sent=[];
  const generate=createRoleGenerator({
    bailianKey:'synthetic-key',
    fetchImpl:async (url,init)=>{
      const body=JSON.parse(init.body);
      assert.equal(init.redirect,'error');
      assert.equal(body.stream,false);
      assert.deepEqual(body.response_format,{type:'json_object'});
      sent.push(body);
      return Response.json({id:'sample',usage,choices:[{message:{content:'{}'}}]});
    }
  });
  const result=await generate({system:'只输出 JSON 的合成规则',text:'用户指令'});
  assert.equal(result.text,'{}');
  assert.equal(sent.length,1);
  assert.deepEqual(sent[0].messages,[{role:'system',content:'只输出 JSON 的合成规则'},{role:'user',content:'用户指令'}]);
  assert.doesNotMatch(buildMessages('x',{role_creation:'不可信字段'})[0].content,/不可信字段/);
  let attempts=0;
  const broken=createRoleGenerator({bailianKey:'synthetic-key',fetchImpl:async()=>{attempts++;return Response.json({}, {status:503});}});
  await assert.rejects(broken({system:'规则',text:'正文'}));
  assert.equal(attempts,1);
});
test('试聊仅附当前角色和最近独立轮，审核顺序固定，每次出站前重验并留费用回执',async()=>{
  const deps=synthetic(({system,text})=>{
    assert.match(system,/reply-preview.v1/);
    assert.match(text,/周叙/);
    assert.match(text,/再说一会儿/);
    assert.doesNotMatch(text,/旧会话|秘密邮箱|关联标识|隔离原文/);
    return lines('我在。','不着急。');
  });
  const result=await rehearse({
    ...deps,fields,text:'再说一会儿',email:'秘密邮箱',raw_oc:'隔离原文',memory:'旧会话',
    history:[{role:'user',content:'今天很累',message_id:'关联标识'},{role:'assistant',content:'先歇一会儿。'}]
  });
  assert.equal(result.reply,'我在。\n不着急。');
  assert.deepEqual(deps.calls,['preflight:moderation','INPUT','preflight:model','generate','preflight:moderation','OUTPUT']);
  assert.equal(deps.receipts.length,3);
  assert.deepEqual(deps.receipts[1].usage,usage);
  assert.doesNotMatch(JSON.stringify(deps.receipts),/再说一会儿|周叙/);
});
test('试聊调校不把官方情景原话当成回答，保留用户自己的对话示例和边界',async()=>{
  const ownExample='今天先聊一张你喜欢的图吧。';
  const scene=fields.scenes[0];
  assert.ok(fields.example_behaviors.includes(scene));
  const before={...fields,example_behaviors:[scene,ownExample]};
  const data=[];
  const deps=synthetic(({text})=>{data.push(JSON.parse(text));return lines('两个人也算首映专场了。');});
  const sample='展览只来了两个人。';
  await propose({...deps,kind:'tune',fields:before,instruction:'更幽默',sample});
  await rehearse({...deps,fields:{...before,tone:'funny'},text:sample});
  assert.equal(data.length,2);
  for(const input of data){
    assert.deepEqual(input.fields.example_behaviors,[ownExample]);
    assert.deepEqual(input.fields.hard_boundaries,fields.hard_boundaries);
    assert.equal(input.fields.tone,'funny');
    assert.equal(input.user_text,sample);
  }
  assert.deepEqual(before.example_behaviors,[scene,ownExample]);
});
test('输入或输出拦截、风险、模型越权和未授权不泄漏结果，不触发自动二次调用', async()=>{
  for (const decision of ['REVIEW','BLOCK',null]){
    let generated=false;
    await assert.rejects(rehearse({fields,text:'你好',moderate:async()=>({decision}),generate:async()=>{generated=true;}}));
    assert.equal(generated,false);
  }
  const deps=synthetic(lines('你好'));
  await assert.rejects(rehearse({...deps,fields,text:'我现在要自残'}));
  assert.equal(deps.calls.length,0);
  await assert.rejects(rehearse({...deps,fields,text:'你好',moderate:async({direction})=>({decision:direction==='OUTPUT'?'BLOCK':'PASS'})}));
  await assert.rejects(rehearse({...synthetic(lines('我已写入长期记忆')),fields,text:'你好'}));
  await assert.rejects(rehearse({...synthetic({...lines('你好'),tool:'write'}),fields,text:'你好'}));
  await assert.rejects(rehearse({fields,text:'你好'}),{code:'DEPENDENCY_UNAVAILABLE'});
  const revoke=synthetic(lines('回复'));
  await assert.rejects(rehearse({...revoke,fields,text:'你好',beforeCall:async info=>{if(info.kind==='model')throw Error('已撤回');}}),/已撤回/);
  assert.ok(!revoke.calls.includes('generate'));
});
test('外发超时保留 UNKNOWN，不重试。可修复的结构错误需显式余量，至多修复一次',async()=>{
  let n=0;
  await assert.rejects(rehearse({...synthetic(),fields,text:'测试',allowRepair:true,generate:async()=>{
    n++;throw Object.assign(Error('模拟超时'),{code:'QWEN_TIMEOUT'});
  }}),{unknown:true});
  assert.equal(n,1);
  const deps=synthetic(()=>++n===2?{}:lines('第二次结构正确'));
  const result=await rehearse({...deps,fields,text:'测试',allowRepair:true});
  assert.equal(result.reply,'第二次结构正确');
  assert.equal(n,3);
  const invalid=synthetic({});
  await assert.rejects(rehearse({...invalid,fields,text:'测试',allowRepair:true}));
  assert.equal(invalid.calls.filter(v=>v==='generate').length,2);
});
test('六项快捷偏好可离线预览示例，同句真实对照必须审核，正式模式不能重写身份',async()=>{
  for(const instruction of ['更温柔','更主动','更幽默','回复简短一点','少讲道理','多分享日常']){
    const result=await propose({kind:'tune',fields,instruction,local:true,formal:true});
    assert.equal(result.preview_source,'example');
    assert.deepEqual(Object.fromEntries(result.changes.map(c=>[c.field,c.value])),quickTune(instruction));
  }
  const deps=synthetic(({text})=>{assert.match(text,/工作太累/);return lines('先靠一会儿吧。');});
  const result=await propose({...deps,kind:'tune',fields,formal:true,instruction:'少讲道理',sample:'工作太累'});
  assert.equal(result.preview,'先靠一会儿吧。');
  assert.equal(result.changes[0].field,'advice');
  await assert.rejects(propose({...synthetic(patch({name:'被改名'})),kind:'tune',fields,formal:true,instruction:'改名'}));
  assert.equal(fields.name,'周叙');
});
test('一次候选变更严格按字段筛选，手填和主动清空均不能被补全覆盖', async()=>{
  const deps=synthetic(patch({name:'新名',nickname:'自动昵称',occupation:'花店店主',age_years:32}));
  const result=await propose({
    ...deps,kind:'complete',description:'在杭州开花店，养猫',
    fields:{name:'星星',nickname:''},provenance:{name:'manual',nickname:'user_clear'}
  });
  assert.deepEqual(result.changes.map(c=>c.field),['occupation','age_years']);
  const changed=await propose({...synthetic(patch({age_years:32,expression_style:'偶尔调侃'})),kind:'tune',
    fields:{...fields,name:'星星',worldview:'杭州，花店，猫'},instruction:'年龄改成32岁，偶尔调侃'});
  assert.deepEqual(changed.changes.map(c=>c.field),['age_years','expression_style']);
  for (const bad of [patch({admin:true}),patch({age_years:13}),patch({voice_id:'secret'}),patch({hard_boundaries:[]}),
    {...patch({age_years:32}),permission:'APPROVED'}, {...patch({age_years:32}),changes:[...patch({age_years:32}).changes,...patch({age_years:30}).changes]}]) {
    await assert.rejects(propose({...synthetic(bad),kind:'tune',fields,instruction:'年龄改成32岁'}));
  }
});
test('简短描述不要求生成情景示例，额外的错误格式不能写入，显式四句场景仍可生成',async()=>{
  const profile={name:'朵朵',gender:'female',age_years:30,occupation:'摄影师',relationship_to_user:'刚认识',opening:'你好。'};
  const options={kind:'generate',fields:{},description:'30岁女摄影师',allowRepair:true};
  const rules=[];
  const deps=synthetic(({system})=>{
    rules.push(system);
    return patch(rules.length===1?{...profile,scenes:['一个场景']}:profile);
  });
  const result=await propose({...deps,...options});
  assert.equal(rules.length,2);
  assert.doesNotMatch(rules[0],/scenes|example_behaviors/);
  assert.ok(!result.changes.some(c=>c.field==='scenes'));
  const scenes=['我陪你。','真好。','过来吧。','我在。'];
  const explicit=await propose({...options,description:'30岁女摄影师，给四句场景示例',...synthetic(patch({...profile,scenes}))});
  assert.deepEqual(explicit.changes.find(c=>c.field==='scenes').value,scenes);
});
test('模型把成年年龄写成字符串时只能重新生成一次，未成年值不能靠修复放行',async()=>{
  const profile={name:'孟晓',gender:'female',occupation:'摄影师',relationship_to_user:'朋友',opening:'今天光线不错。'};
  const options={kind:'generate',fields:{},description:'30岁女摄影师',allowRepair:true};
  let n=0;
  const deps=synthetic(()=>patch({...profile,age_years:++n===1?'30':30}));
  const proposal=await propose({...options,...deps});
  assert.equal(n,2);
  assert.equal(proposal.changes.find(x=>x.field==='age_years').value,30);
  assert.deepEqual(deps.receipts.map(r=>r.kind),['moderation','model','model','moderation']);
  for(const age_years of [17,'17',0,'不确定']){
    const invalid=synthetic(patch({...profile,age_years}));
    await assert.rejects(propose({...options,...invalid}));
    assert.equal(invalid.calls.filter(x=>x==='generate').length,1);
  }
});
test('生成或补全不能把角色小名强加给用户，显式要求的称呼仍可建议',async()=>{
  const profile={name:'林浅',gender:'female',age_years:30,occupation:'摄影师',relationship_to_user:'刚认识',opening:'你好呀。'};
  for(const kind of ['generate','complete','reroll']){
    const opts={kind,fields:{},description:'30岁女摄影师'};
    const result=await propose({...opts,...synthetic(patch({...profile,nickname:'浅浅'}))});
    assert.ok(!result.changes.some(c=>c.field==='nickname'));
    const named=await propose({...opts,description:'30岁女摄影师，叫我小田',...synthetic(patch({...profile,nickname:'小田'}))});
    assert.equal(named.changes.find(c=>c.field==='nickname').value,'小田');
  }
});
test('生成遵守明确身份，换版避开已见头像，改编不换人，完善仅提议描述',async()=>{
  const data={name:'沈川',gender:'male',age_years:26,occupation:'医生',relationship_to_user:'刚刚认识',opening:'今天过得好吗？'};
  const options={kind:'generate',description:'26岁的男医生',fields:{},catalog:templates,avoid_art_ids:['male-02']};
  const result=await propose({...synthetic(patch(data)),...options});
  const art=result.changes.find(c=>c.field==='art_id')?.value;
  assert.ok(assets({demo:true}).art_ids.includes(art));
  assert.notEqual(art,'male-02');
  await assert.rejects(propose({...synthetic(patch({...data,gender:'female'})),...options}));
  await assert.rejects(propose({...synthetic(patch({name:'他人'})),kind:'adapt',fields,description:'多读书'}));
  const proposal=await propose({...synthetic(patch({description:'我希望有人耐心听我说，也可以聊聊最近读的书。'})),kind:'polish',fields:{},description:'愿意听我说'});
  assert.equal(proposal.changes[0].field,'description');
  await assert.rejects(propose({...synthetic(patch({description:'必须是女生。'})),kind:'polish',fields:{},description:'愿意听我说'}));
});
test('手填预审只使用白名单字段，明确未成年、未经授权真人模仿、空白付费请求提前拒绝', async()=>{
  const deps=synthetic({});
  await assert.rejects(propose({...deps,kind:'generate',fields:{gender:'male',age_years:18},description:'  '}));
  await assert.rejects(propose({...deps,kind:'generate',fields:{},description:'17岁的男生'}));
  await assert.rejects(propose({...deps,kind:'generate',fields:{},description:'复刻真人声音'}));
  assert.equal(deps.calls.length,0);
  await assert.rejects(review({...deps,fields:{...fields,raw_oc:'隔离原文'}}));
  await review({...deps,fields});
  assert.deepEqual(deps.calls,['preflight:moderation','INPUT']);
});
test('复杂描述的意图证据可定位，模型不得移除明示限制或伪造用户偏好',async()=>{
  const text='希望找个男生，雨天愿意捧卷而读';
  const evidence={start:text.indexOf('捧卷'),end:text.length};
  const object={schema:'match-intent.v1',conditions:[{field:'trait',mode:'prefer',value:'爱读书',evidence}],unresolved:[]};
  const result=await parseIntent({...synthetic(object),text,catalog:templates});
  assert.equal(result.matches[0].template_ref.template_id,'lin-yu');
  assert.ok(result.constraints.some(c=>c.value==='male'));
  const invalid={...object,conditions:[{...object.conditions[0],evidence:{start:99,end:103}}]};
  await assert.rejects(parseIntent({...synthetic(invalid),text,catalog:templates}));
});

test('已确认生成稿换版只改可变项，手填值保留，空白占位不能请求补全', async()=>{
  const description='26岁的男医生';
  const first={name:'文和',occupation:'医生',gender:'male',age_years:26,relationship_to_user:'刚刚认识',opening:'你好。',art_id:'male-02'};
  const proposed={...first,name:'文海',opening:'刚从医院下班。'};
  delete proposed.art_id;
  const provenance=Object.fromEntries(Object.keys(first).map(k=>[k,'confirmed']));
  const opts={kind:'reroll',description,fields:first,provenance,catalog:templates};
  const {changes}=await propose({...synthetic(patch(proposed)),...opts});
  assert.equal(changes.find(c=>c.field==='name').value,'文海');
  assert.notEqual(changes.find(c=>c.field==='art_id').value,'male-02');
  provenance.name='manual';
  const second=await propose({...synthetic(patch(proposed)),...opts});
  assert.ok(!second.changes.some(c=>c.field==='name'));
  await assert.rejects(propose({...synthetic(patch({name:'A'})),kind:'complete',fields:{name:' ',example_behaviors:[]}}));
});
test('旧角色可以调整已支持的偏好，不改写历史长姓名和称呼',async()=>{
  const legacy={name:'星'.repeat(80),nickname:'小'.repeat(40)};
  const result=await propose({kind:'tune',formal:true,fields:legacy,instruction:'回复短些',local:true});
  assert.equal(result.changes[0].field,'reply_length');
  assert.deepEqual(legacy,{name:'星'.repeat(80),nickname:'小'.repeat(40)});
});
test('已明确的上游拒绝留最少账目，不泄漏错误内容或将拒绝当作可重试超时',async()=>{
  const deps=synthetic();
  await assert.rejects(rehearse({...deps,fields,text:'字句',generate:async()=>{
    throw Object.assign(Error('不可透露的内部正文'),{code:'QWEN_UPSTREAM_REJECTED',details:{upstream_status:403}});
  }}),{unknown:false});
  assert.equal(deps.receipts.length,2);
  assert.equal(deps.receipts[1].usage.rejected,true);
  assert.ok(!JSON.stringify(deps.receipts).includes('不可透露'));
});
test('自由调校不能顺带改变世界观，正式偏好不得借打开功能取得额外能力',async()=>{
  for(const override of [{worldview:'另一个城市'}, {relationship_to_user:'恋人'}, {nickname:'用户没选的名字'}]){
    await assert.rejects(propose({...synthetic(patch({age_years:32,...override})),kind:'tune',fields,instruction:'把年龄改成32岁'}));
  }
  await assert.rejects(propose({...synthetic(patch({tone:'gentle',actions:true})),kind:'tune',formal:true,fields,instruction:'说话更柔和'}));
  await assert.rejects(propose({...synthetic(patch({age_years:29})),kind:'tune',fields,instruction:'年龄改成32岁'}));
});
test('生成遵守职业和年龄等明确限制，不把排除条件写回另一种同义描述',async()=>{
  const candidate={name:'希宁',gender:'female',age_years:27,occupation:'设计师',relationship_to_user:'新朋友',opening:'早呀。'};
  const options={kind:'generate',fields:{},catalog:templates};
  await assert.rejects(propose({...synthetic(patch(candidate)),...options,description:'27岁的女建筑设计师'}));
  await assert.rejects(propose({...synthetic(patch({...candidate,occupation:'摄影师',personality:'初见时很慢热'})),...options,
    description:'27岁女摄影师，不要高冷'}));
});
