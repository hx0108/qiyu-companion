'use strict';
// Two failure regressions, then an unseen matched topic for two profiles.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {request}=require('../../scripts/role-stage/guard.cjs');
const {rehearse,PROMPT_VERSION}=require('../../src/role-creation/content');
const {fixtures}=require('./short-v9');
const root=path.resolve(__dirname,'../../../../output/qiyu-v3-stage-20261225/model-blind-v9');
const topic='我手机里有一张拍糊了的照片，完全看不出是什么，但就是舍不得删。换你会留吗？';
function probes(){
  const cases=fixtures();
  const custom={name:'阿岚',age_years:28,relationship_to_user:'老朋友',personality:'慢热、细心',expression_style:'冷幽默、寡言',opening:'又淘到什么老物件了？'};
  return [cases[1],cases[6],{...cases[2],id:'fresh1',text:topic},
    {id:'fresh2',text:topic,fields:custom,history:[{role:'assistant',content:custom.opening}]}];
}
async function run(){
  const dir=path.join(root,'spot');
  assert.equal(PROMPT_VERSION,'role-creation.v9.1.1');
  assert.equal(require(path.join(root,'short-next','summary.json')).delivered,8);
  const {book,generate,moderate}=require('../../scripts/role-stage/providers.cjs').blindProviders('kimi-k3');
  assert.deepEqual(book.status().used,{model:133,moderation:270});
  assert.deepEqual(book.status().remaining,{model:27,moderation:60});
  fs.mkdirSync(dir);
  for(const probe of probes()){
    const events=[];
    const beforeCall=({kind})=>{
      const b=book.status();
      assert.ok(b.remaining.model>=(kind==='model'?24:23)&&b.remaining.moderation>=(kind==='moderation'?53:52));
      assert.ok(b.reservedMicros<45000000);
    };
    const observe=({kind,state,verdict,model,elapsedMs,prompt_tokens,completion_tokens})=>
      events.push({kind,state,verdict,model,elapsedMs,prompt_tokens,completion_tokens});
    const {reply}=await request.run({slot:55,observe},()=>rehearse({...probe,generate,moderate,allowRepair:false,beforeCall}));
    assert.deepEqual(events.map(e=>e.verdict||e.model),['Pass','kimi-k3','Pass']);
    fs.writeFileSync(path.join(dir,probe.id+'.json'),JSON.stringify({id:probe.id,version:PROMPT_VERSION,events,reply}),{flag:'wx'});
  }
  console.log(book.status());
}
if(require.main===module){
  assert.deepEqual(process.argv.slice(2),['--execute']);
  run().catch(e=>{console.error('SPOT_STOP',e.code||e.name);process.exitCode=1;});
}
module.exports={probes};
