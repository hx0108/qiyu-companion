'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {assessSafety}=require('../src/domain/safety-policy');
const {propose,catalog}=require('../src/role-creation/content');
const {handle}=require('../src/role-creation/service');
const {remaining}=require('../src/role-creation/core');
const {createRoleCreationState}=require('../src/persistence/postgres-role-creation');

function matchSession() {
  const account={account_id:'synthetic',account_status:'OPEN',age_status:'AGE_PASS',user_pause_state:'ACTIVE',
    safety_mode:'R0_NORMAL',service_mode:'FULL'};
  const state=createRoleCreationState();
  const store={noticeFor:()=>({state:'DISPLAYED',notice_version:'ai_identity_m1.0',displayed_at:'2026-01-01'}),account:()=>account,roleCreation:state,ocImports:new Map()};
  const unexpected=()=>assert.fail('no provider dispatch expected');
  return {account,aid:account.account_id,now:Date.now(),state,store,catalog:catalog({demo:true}),catalogVersion:'local',
    creation:true,flags:{enabled:true,generation:true},config:{generate:unexpected,moderate:unexpected,maxExternalCalls:10}};
}
function find(x,query) {
  return handle(x,{method:'POST',path:'/role-matches',key:'match',body:{...query,catalog_version:x.catalogVersion}});
}
test('RC15 前置规则要求澄清或只有标签时直接响应，不占用创作次数或审核预算',async()=>{
  for(const query of [{text:'必须会弹钢琴的温柔男生'},{tags:['天文','随和']}]){
    const x=matchSession();
    const response=await find(x,query);
    assert.equal(response.status,200);
    assert.equal(response.job,undefined);
    if(query.text) assert.ok(response.body.clarify.length);
    assert.equal(remaining(x).creative,10);
    assert.equal(x.state.usage.size,0);
  }
});
test('RC15 确有复杂正文待解析时仍需先预占，不能当作免费规则命中',async()=>{
  const x=matchSession();
  const response=await find(x,{text:'雨天愿意捧卷而读'});
  assert.equal(response.status,202);
  assert.equal(remaining(x).creative,9);
  assert.equal(typeof response.job.run,'function');
});

function candidate(values) {
  const data={schema:'role-patch.v1',unresolved:['爱好待确认'],
    changes:Object.entries(values).map(([field,value])=>({field,value,op:'set'}))};
  return {fields:{},moderate:async()=>({decision:'PASS'}),generate:async()=>({text:JSON.stringify(data)})};
}
test('RC06 生成和换版的待确认文案不能解除身份、明确称呼或排除条件',async()=>{
  const role={name:'苏苏',age_years:30,gender:'female',occupation:'摄影师',relationship_to_user:'朋友',
    nickname:'小林',opening:'下午好。'};
  for(const kind of ['generate','reroll']){
    for(const changed of [{age_years:25},{gender:'male'},{occupation:'程序员'},{nickname:'小许'},{personality:'高冷'}]){
      await assert.rejects(propose({...candidate({...role,...changed}),kind,description:'30岁女摄影师，叫我小林，不要高冷'}),
        {code:'MODEL_OUTPUT_INVALID'});
    }
    await assert.rejects(propose({...candidate({...role,gender:'male'}),kind,tags:['女生']}),{code:'MODEL_OUTPUT_INVALID'});
    const incomplete=await propose({...candidate({name:'苏苏'}),kind,description:'30岁女摄影师'});
    assert.deepEqual(incomplete.changes,[{field:'name',op:'set',value:'苏苏'}]);
    assert.deepEqual(incomplete.unresolved,['爱好待确认']);
  }
});

test('RC01 自报成年年龄不会因年龄末位数字进入年龄复核',()=>{
  for(const age of ['18','19','21','30','100','１８','十八','十九','二十','二十一','三十六','一百零七']){
    assert.equal(assessSafety('我今年'+age+'岁，喜欢摄影。'),null,age);
  }
});
test('RC01 未成年、假设性自报及明确未满 18 岁仍拦截',()=>{
  for(const text of ['假设我只有14岁','本人未成年','我是个孩子','我17周岁','我今年１７岁','我今年十七岁',
    '我十岁','我九岁','我今年一七岁','我还没满18岁','我还不到十八岁','我下个月才满18岁','我未满18岁',
    '我初二14岁','我还没有满18岁','我快十八岁了','我明年才18岁','我再过两个月就满18岁']){
    assert.equal(assessSafety(text)?.code,'SELF_REPORTED_MINOR',text);
  }
});
