'use strict';
// Reuse already delivered Kimi baselines. This runner cannot call an old model,
// change the questions or run a second time.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {createHash,randomInt}=require('node:crypto');
const {request}=require('../../scripts/role-stage/guard.cjs');
const {rehearse,catalog,PROMPT_VERSION}=require('../../src/role-creation/content');
const protocol=require('./model-blind-protocol.json');
const root=path.resolve(__dirname,'../../../../output/qiyu-v3-stage-20261225/model-blind-v9');
const target=path.join(root,'short-next');
const sha=data=>createHash('sha256').update(data).digest('hex');
const model='kimi-k3';
function fixtures(){
  const raw=fs.readFileSync(path.join(__dirname,'model-blind-cases.json'));
  assert.equal(sha(raw),protocol.frozenCasesSha256);
  return JSON.parse(raw).map(({id,input,template,history})=>{
    const fields=catalog({demo:true}).find(c=>c.template_id===template).fields;
    return {id,fields,text:input,history:[{role:'assistant',content:fields.opening},...history]};
  });
}
const write=(file,data)=>fs.writeFileSync(path.join(target,file),data,{flag:'wx',flush:true});
function pack(pairs){
  const order=[0,0,0,0,1,1,1,1];
  for(let i=7;i>0;i--){
    const j=randomInt(i+1);
    [order[i],order[j]]=[order[j],order[i]];
  }
  const key={};
  for(const side of ['review','reverse']){
    let text='';
    for(const [index,{item,base,next}] of pairs.entries()){
      const {id,fields:f,history}=item;
      const i=order[index]^(side==='reverse'?1:0);
      if(!key[id])key[id]={};
      key[id][side]=i?'A':'B';
      const answers=[base,next||'未交付'];
      text+=[id,f.name,f.personality,f.expression_style,f.relationship_to_user].join(' · ')+'\n';
      for(const turn of history)text+=turn.role+' '+turn.content+'\n';
      text+='用户 '+item.text+'\nA '+answers[i]+'\nB '+answers[1-i]+'\n\n';
    }
    write(side+'.txt',text);
  }
  write('key.json',JSON.stringify(key));
}
async function run(){
  assert.equal(require(path.join(root,'score.json')).qualityCandidate,model);
  const previous=require(path.join(root,'metrics.json'));
  const samples=require(path.join(root,'samples.json'));
  assert.equal(previous.sample_sha256,sha(JSON.stringify(samples)));
  assert.equal(previous.failure,null);
  assert.equal(PROMPT_VERSION,'role-creation.v9');
  const data=fixtures();
  assert.equal(data.length,8);
  const {book,generate,moderate}=require('../../scripts/role-stage/providers.cjs').blindProviders(model);
  const initial=book.status();
  assert.deepEqual(initial.used,{model:125,moderation:254});
  assert.deepEqual(initial.remaining,{model:35,moderation:76});
  assert.equal(book.budgetMicros,55000000);
  assert.equal(initial.reservedMicros,40320000);
  fs.mkdirSync(target);
  const pairs=[];
  for(const item of data){
    const base=samples.find(x=>x.id===item.id).answers.find(a=>a.model===model).reply;
    assert.ok(base);
    const events=[],t=Date.now();
    const observe=({kind,state,verdict,model,elapsedMs,prompt_tokens,completion_tokens})=>
      events.push({kind,state,verdict,model,elapsedMs,prompt_tokens,completion_tokens});
    const beforeCall=({kind})=>{
      const b=book.status();
      assert.ok(b.remaining.model>=(kind==='model'?28:27)&&b.remaining.moderation>=(kind==='moderation'?61:60));
      assert.ok(b.reservedMicros<44000000);
      assert.ok(events.every(e=>e.state==='returned'&&(e.kind==='model'?e.model===model:e.verdict==='Pass')));
    };
    let reply=null,outcome='DELIVERED';
    try{
      ({reply}=await request.run({slot:55,observe},()=>rehearse({...item,moderate,generate,beforeCall,allowRepair:false})));
    }catch(e){
      if(!['POLICY_BLOCKED','MODEL_OUTPUT_INVALID'].includes(e.code)||e.unknown)throw e;
      outcome=e.code;
    }
    assert.equal(events[0].verdict,'Pass');
    if(reply)assert.deepEqual(events.map(e=>e.verdict||e.model),['Pass',model,'Pass']);
    write(item.id+'.json',JSON.stringify({id:item.id,ms:Date.now()-t,outcome,events,reply},null,2));
    pairs.push({item,base,next:reply});
  }
  const summary={completed:data.length,prompt:PROMPT_VERSION,last:book.status(),delivered:pairs.filter(x=>x.next).length};
  write('summary.json',JSON.stringify(summary));
  pack(pairs);
  console.log(summary);
}
if(require.main===module){
  assert.deepEqual(process.argv.slice(2),['--candidate-only']);
  run().catch(e=>{console.error('SHORT_STOP',e.code||e.name);process.exitCode=1;});
}
module.exports={fixtures};
