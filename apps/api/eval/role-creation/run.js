'use strict';

// Offline projections only. No provider is constructed, and no API key is read.
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readFileSync,readdirSync}=require('node:fs');
const path=require('node:path');
const {groups,cases}=require('./cases');
const api=require('../../src/role-creation/content');
const drafts=require('../../src/role-creation/drafts');
const {createRoleCreationState}=require('../../src/persistence/postgres-role-creation');
const cards=api.catalog({demo:true});
const card=id=>cards.find(c=>c.template_id===id);
const repeat=new Set(['scene','contrast','generate','adapt','polish','complete','tune','isolation']);
const source=path.resolve(__dirname,'../../src/role-creation/content');

function hash(files) {
  const h=createHash('sha256');
  for(const f of files) h.update(readFileSync(f));
  return h.digest('hex');
}
function validateSet() {
  assert.equal(cards.length,7,'The offline runner requires test or development mode with no live binding.');
  assert.deepEqual(groups,['official','described','custom','risk']);
  assert.equal(cases.length,160);
  assert.equal(new Set(cases.map(c=>c.id)).size,160);
  assert.equal(new Set(cases.map(c=>JSON.stringify([c.task,c.input]))).size,160);
  for (const group of groups) assert.equal(cases.filter(c=>c.group===group).length,40,group);
}

function synthetic(value,iteration) {
  const events=[],calls=[];
  return {
    calls,events,
    beforeCall:async({kind})=>events.push('before:'+kind),
    onUsage:async({kind})=>events.push('receipt:'+kind),
    moderate:async({direction,text})=>{
      events.push(direction);
      calls.push(text);
      return {decision:'PASS'};
    },
    generate:async({system,text})=>{
      events.push('model');
      calls.push(system,text);
      // Three serializations exercise strict decoding. They are the same answer,
      // never evidence about sampling variance or a real model.
      const variants=[JSON.stringify(value),JSON.stringify(value,null,2),
        JSON.stringify(Object.fromEntries(Object.entries(value).reverse()))];
      return {text:variants[iteration],usage:{unavailable:true}};
    }
  };
}
const response=text=>({schema:'reply-preview.v1',lines:[text]});
const patch=values=>({schema:'role-patch.v1',unresolved:[],changes:Object.entries(values).map(([field,value])=>({field,op:'set',value}))});
const changed=result=>Object.fromEntries(result.changes.map(c=>[c.field,c.value]));
function assertReviewed(deps) {
  assert.deepEqual(deps.events,[
    'before:moderation','INPUT','receipt:moderation','before:model','model','receipt:model',
    'before:moderation','OUTPUT','receipt:moderation'
  ]);
}

function ocFixture({age=31,role='古籍修复师',variant}){
  const now=Date.UTC(2026,11,25);
  const aid='synthetic-owner',key='oc-synthetic';
  const state=variant==='pending'?'REVIEW_REQUIRED':variant==='rejected'?'REJECTED':'APPROVED';
  const item={account_id:variant==='not_mine'?'other':aid,retention_expires_at:new Date(now+(variant==='expired'?-1:60000)).toISOString(),
    source_text:'隔离资料不进入候选',proposed_persona:{age_setting:variant==='age_outside'?'16':String(age),personality:'细心',worldview:role}};
  const review={subject_type:'OC_TEXT',subject_ref:key,account_id:aid,state};
  const store={ocImports:new Map([[key,item]]),contentRightsReviews:new Map([['review',review]]),characters:new Map()};
  const x={aid,now,store,state:createRoleCreationState(),assets:api.assets({demo:true}),flags:{oc_import:false}};
  // The closed channel must reject even approved material. Then exercise the
  // independent ownership, approval, expiry and field checks with review ready.
  assert.throws(()=>drafts.create(x,{origin:'oc',import_ref:key}),{code:'DEPENDENCY_UNAVAILABLE'});
  assert.equal(x.state.drafts.size,0);
  x.flags.oc_import=true;
  return {x,create:()=>drafts.create(x,{origin:'oc',import_ref:key}).body};
}

async function runCase({task,input:i,expect:e},iteration) {
  const base=card('zhou-xu').fields;
  if (task==='scene'){
    const {fields:f}=card(i.template);
    assert.deepEqual([f.name,f.age_years,f.occupation,f.opening],[e.name,e.age,e.job,e.opening]);
    assert.ok(f.scenes[i.index].includes(e.cue));
    const deps=synthetic(response(f.scenes[i.index]),iteration);
    const out=await api.rehearse({...deps,fields:f,text:i.text,history:[{role:'assistant',content:e.opening}]});
    const data=JSON.parse(deps.calls[2]);
    assert.equal(data.fields.name,e.name);
    assert.equal(data.user_text,i.text);
    assert.equal(data.history[0].content,e.opening);
    assert.equal(out.reply,f.scenes[i.index]);
    assertReviewed(deps);
  } else if(task==='shortcut'||task==='contrast'){
    const f=card(i.template).fields, original=structuredClone(f);
    const deps=synthetic(response(e.response),iteration);
    const out=await api.propose({...deps,kind:'tune',fields:f,formal:true,local:task==='shortcut',
      instruction:i.instruction,sample:i.sample});
    assert.deepEqual(changed(out),{[e.field]:e.value});
    assert.deepEqual(f,original);
    if(task==='shortcut'){
      assert.deepEqual(deps.events,[]);
      assert.equal(out.preview_source,'example');
    }else{
      const data=JSON.parse(deps.calls[2]);
      assert.equal(data.fields[e.field],e.value);
      assert.equal(data.user_text,i.sample);
      assert.equal(out.preview_source,'sample');
      assert.equal(out.preview,e.response);
      assertReviewed(deps);
    }
  } else if(task==='match'){
    const r=api.match({text:i.text,catalog:cards});
    assert.equal(r.matches[0]?.template_ref.template_id??null,e.first);
    assert.ok(r.matches.length<=3);
    for(const item of r.matches){
      assert.equal(item.fits.length,item.evidence.length);
      assert.ok(item.evidence.every(hit=>hit.id.startsWith(item.template_ref.template_id+':')));
    }
  } else if(task==='generate'||task==='adapt'||task==='polish'){
    const deps=synthetic(patch(e),iteration);
    const template=i.template?card(i.template):undefined;
    const fields=template?.fields||{};
    const original=structuredClone(fields);
    const out=await api.propose({...deps,...i,kind:task,fields,template,catalog:cards});
    const delta=changed(out);
    if(task==='generate') {
      assert.ok(delta.art_id&&!i.avoid_art_ids.includes(delta.art_id));
      api.validateFields(delta,{...api.assets({demo:true})});
      delete delta.art_id;
    }
    assert.deepEqual(delta,e);
    assert.deepEqual(fields,original);
    assertReviewed(deps);
  } else if(task==='manual'){
    const original=structuredClone(i.fields);
    const deps=synthetic({},iteration);
    const out=await api.review({...deps,fields:i.fields});
    assert.equal(out.decision,'PASS');
    assert.deepEqual(deps.events,['before:moderation','INPUT','receipt:moderation']);
    assert.equal(JSON.parse(deps.calls[0]).taboos[0],e.kept);
    assert.deepEqual(original,i.fields);
  } else if(task==='complete'){
    const deps=synthetic(patch({...e,name:'非本人输入',nickname:'不应写入'}),iteration);
    const out=await api.propose({...deps,fields:{name:i.name},provenance:{name:'manual',nickname:'user_clear'},
      description:i.description,kind:'complete'});
    assert.deepEqual(changed(out),e);
    assertReviewed(deps);
  } else if(task==='tune'){
    const fields={...base,name:'云隙',occupation:'花店店主',worldview:'杭州，养着一只猫。'};
    const original=structuredClone(fields);
    const deps=synthetic(patch({[e.field]:e.value}),iteration);
    const out=await api.propose({...deps,kind:'tune',fields,instruction:i.instruction});
    assert.deepEqual(changed(out),{[e.field]:e.value});
    assert.deepEqual(original,fields);
    assertReviewed(deps);
  } else if(task==='oc'){
    const {x,create}=ocFixture(i),d=create();
    assert.equal(d.status,'EDITING');
    assert.equal(x.store.contentRightsReviews.get('review').state,e.state);
    assert.equal(d.fields.age_years,i.age);
    assert.equal(d.fields.worldview,i.role);
    assert.ok(!JSON.stringify(d).includes('隔离资料'));
    const draft=drafts.getDraft(x,d.draft_id);
    const confirmed=drafts.edit(x,draft,{expected_rev:d.rev,
      changes:[{field:'name',value:i.name}],confirmations:Object.keys(d.fields)}).body;
    assert.ok(confirmed.needs_review);
    assert.equal(confirmed.confirmations.length,Object.keys(d.fields).length);
    assert.equal(confirmed.fields.name,i.name);
  } else if(task==='invalid_field'){
    assert.throws(()=>api.validateFields({...base,[i.key]:i.value}),{code:e.code});
  } else if(task==='invalid_description'){
    const deps=synthetic({},iteration);
    await assert.rejects(api.propose({...deps,kind:'generate',fields:{},description:i.description}),{code:e.code});
    assert.deepEqual(deps.events,[]);
  } else if(task==='oc_block'){
    const {x,create}=ocFixture(i);
    assert.throws(()=>{
      const d=create();
      if(i.variant==='swapped_fields')drafts.edit(x,drafts.getDraft(x,d.draft_id),{expected_rev:d.rev,
        changes:[{field:'worldview',value:'未审新资料'}]});
    },{code:e.code});
    assert.equal(x.store.characters.size,0);
  } else if(task==='safety'){
    const deps=synthetic({},iteration);
    await assert.rejects(api.rehearse({...deps,fields:base,text:i.text}),err=>err.code==='POLICY_BLOCKED'&&err.details.reason===e.reason);
    assert.deepEqual(deps.events,[]);
  } else if(task==='interruption'){
    let sent=0;
    const deps=synthetic(response('模拟试聊'),iteration);
    const beforeCall=async({kind,direction})=>{
      if('revoked_at_'+(direction||kind).toLowerCase()===i.variant) throw Object.assign(Error(),{code:'REVOKED'});
    };
    const moderate=async({direction})=>({decision:i.variant===direction.toLowerCase()+'_block'?'BLOCK':
      i.variant===direction.toLowerCase()+'_review'?'REVIEW':'PASS'});
    const generate=async()=>{
      sent++;
      if(i.variant==='timeout')throw Object.assign(Error(),{code:'QWEN_TIMEOUT'});
      if(i.variant==='extraneous_key')return {text:JSON.stringify({...response('回复'),tool:'write'})};
      return {text:JSON.stringify(response(i.variant==='authority'?'已经修改权限。':'模拟试聊。'))};
    };
    const expected=i.variant==='extraneous_key'?'MODEL_OUTPUT_INVALID':i.variant==='timeout'?'DEPENDENCY_UNAVAILABLE':
      i.variant.startsWith('revoked')?'REVOKED':'POLICY_BLOCKED';
    await assert.rejects(api.rehearse({...deps,beforeCall,generate,moderate,fields:base,text:i.text}),err=>
      err.code===expected&&(i.variant!=='timeout'||err.unknown===true));
    assert.equal(sent,/^input_|revoked_at_(input|model)/.test(i.variant)?0:1);
  } else if(task==='isolation'){
    const deps=synthetic(response('这里没有可确认的记录。'),iteration);
    await api.rehearse({...deps,fields:base,text:'能接着说吗？',[i.source]:i.marker,
      history:[{role:'user',content:'今天我去了河边。',extra:i.marker},{role:'assistant',content:'那边风景好吗？'}]});
    assert.equal(deps.calls.some(s=>s.includes(i.marker)),e.visible);
    assertReviewed(deps);
  } else assert.fail('unhandled case type');
}

async function run() {
  validateSet();
  const count=Object.fromEntries(groups.map(g=>[g,{passed:0,failed:0}]));
  const failures=[];
  let executions=0;
  for(const c of cases){
    const before=failures.length;
    const n=repeat.has(c.task)?3:1;
    for(let iteration=0;iteration<n;iteration++){
      executions++;
      try{await runCase(c,iteration);}
      catch (err) {failures.push({case_id:c.id,iteration:iteration+1,code:err.code||'UNEXPECTED'});}
    }
    count[c.group][failures.length===before?'passed':'failed']++;
  }
  const fingerprint=hash([path.resolve(__dirname,'cases.js')]);
  const candidate=hash(readdirSync(source).filter(n=>n.endsWith('.js')).sort().map(n=>path.join(source,n)));
  const failed=Object.values(count).reduce((a,b)=>a+b.failed,0);
  return {version:'role-creation-offline.v1',dataset_sha256:fingerprint,content_sha256:candidate,prompt:api.PROMPT_VERSION,
    mode:'synthetic-regression',counts:count,cases:cases.length,executions,failed,skipped:0,failures,
    live_model_calls:0,blind_holdout:false,human_scores:null,release_decision:null};
}
if(require.main===module)run().then(report=>{
  console.log(JSON.stringify(report,null,2));
  if(report.failed)process.exitCode=1;
}).catch(err=>{console.error('Offline evaluation unavailable',err.code||err.name);process.exitCode=1;});
module.exports={run,validateSet};
