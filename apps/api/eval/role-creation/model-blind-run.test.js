'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {request}=require('../../scripts/role-stage/guard.cjs');
const {offline,parseArgs,models}=require('./model-blind-run');
const old={model:101,moderation:219};
function fixture(event='normal'){
  const used={...old},steps=[],disk=new Map();
  let packed,started=false,extraMicros=0,firstInput=true;
  const book={budgetMicros:55000000,status(){
    return {used:{...used},remaining:{model:160-used.model,moderation:330-used.moderation},
      available:true,reservedMicros:used.model*160000+used.moderation*80000+extraMicros};
  }};
  const providers=model=>{
    const cost=(kind,receipt)=>{
      const {slot,observe}=request.getStore();
      assert.equal(slot,51+models.indexOf(model));
      used[kind]++;
      if(kind==='model'&&model===models[2])extraMicros+=180000;
      if(event==='wrongFee')extraMicros++;
      if(event==='drift'&&kind==='model')used[kind]++;
      observe({kind,status:200,state:'returned',ref:'do-not-store-this-id',elapsedMs:4,...receipt});
    };
    return {book,async generate({text,system,dialogue}){
      assert.equal(dialogue,true);
      const i=steps.length;
      steps.push({model,system,text});
      if(i===0&&event==='unknown'){
        cost('model',{state:'unknown'});throw Error('do-not-store-this-id');
      }
      const usage={prompt_tokens:30,completion_tokens:10,total_tokens:event==='wrongTotal'?999:40};
      const version=event==='wrong'?'unapproved':model;
      cost('model',{model:version,...usage});
      const reply=i===0&&event==='review'?'禁止保存的未通过内容':'可交付合成回复';
      return {modelVersion:version,usage:event==='usage'?{}:usage,providerRequestId:'do-not-store-this-id',
        text:i===0&&event==='malformed'?'not-json':JSON.stringify({schema:'reply-preview.v1',lines:[reply]})};
    },async moderate({direction,text}){
      const review=direction==='OUTPUT'&&text.includes('禁止保存的未通过内容')||
        direction==='INPUT'&&firstInput&&event==='inputReview';
      firstInput=false;
      cost('moderation',{verdict:review?'Review':'Pass'});
      return {decision:review?'REVIEW':'PASS',providerRequestId:'do-not-store-this-id'};
    }};
  };
  const sink={start(){if(started)throw Error('already exists');started=true;},
    write(name,value){disk.set(name,structuredClone(value));},
    pack(rows){packed=structuredClone(rows);}
  };
  return {run:()=>offline(providers,sink),used,book,steps,disk,get packed(){return packed;},
    adjustCost(){extraMicros++;}};
}
test('only the explicit flag starts the paid CLI',()=>{
  for(const args of [[],['--execute','--execute'],['--run'],['--execute','--force']])assert.throws(()=>parseArgs(args));
  assert.doesNotThrow(()=>parseArgs(['--execute']));
});
test('24 trials use the audited opening and identical inputs in each group, with no repair or untrusted metadata saved',async()=>{
  const f=fixture(),r=await f.run();
  assert.equal(r.failure,null);assert.equal(r.completed,24);
  assert.deepEqual(f.used,{model:125,moderation:267});
  assert.equal(r.reservedMicros,42800000);
  assert.deepEqual(r.remaining,{model:35,moderation:63});
  assert.equal(f.packed.length,8);
  for(const [i,row] of f.packed.entries()){
    const group=f.steps.slice(i*3,i*3+3);
    assert.deepEqual(row.answers.map(v=>v.model),models);
    assert.ok(row.answers.every(v=>v.reply==='可交付合成回复'));
    assert.equal(row.history[0].role,'assistant');
    assert.equal(new Set(group.map(v=>v.model)).size,3);
    assert.equal(new Set(group.map(v=>v.system+' '+v.text)).size,1);
    assert.deepEqual(JSON.parse(group[0].text).history,row.history);
  }
  assert.doesNotMatch(JSON.stringify([...f.disk]),/do-not-store-this-id/);
  await assert.rejects(f.run());
  assert.equal(f.steps.length,24);
});
test('TMS Review and invalid JSON count as undelivered without saving hidden text or replaying a message',async()=>{
  for(const event of ['review','malformed']){
    const f=fixture(event),r=await f.run();
    assert.equal(r.failure,null);
    assert.equal(r.delivered,23);
    assert.equal(f.steps.length,24);
    assert.equal(f.packed[0].answers.filter(v=>v.reply===null).length,1);
    assert.doesNotMatch(JSON.stringify([...f.disk]),/禁止保存|do-not-store-this-id|not-json/);
  }
});
test('unknown outcome, usage mismatch, model mismatch or extra reservation stops all other calls',async()=>{
  for(const event of ['unknown','wrong','usage','drift','wrongTotal','wrongFee']){
    const f=fixture(event),r=await f.run();
    assert.ok(r.failure);
    assert.equal(f.steps.length,event==='wrongFee'?0:1);
    assert.equal(f.packed,undefined);
    assert.doesNotMatch(JSON.stringify([...f.disk]),/do-not-store-this-id/);
  }
});
test('incorrect initial spending in either direction or incorrect lifetime ceiling blocks before any call',async()=>{
  for(const alter of [f=>f.used.model--,f=>f.used.moderation++,f=>f.book.budgetMicros++,f=>f.adjustCost()]){
    const f=fixture();alter(f);
    assert.ok((await f.run()).failure);
    assert.equal(f.steps.length,0);
  }
});
test('an input under review is never resubmitted to another model',async()=>{
  const f=fixture('inputReview'),r=await f.run();
  assert.equal(r.failure,null);
  assert.equal(r.completed,24);
  assert.equal(r.delivered,21);
  assert.equal(f.steps.length,21);
  assert.equal(r.meter_delta.moderation,43);
  assert.deepEqual(f.packed[0].answers.map(a=>a.reply),[null,null,null]);
});
