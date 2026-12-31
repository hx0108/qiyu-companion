'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const root=path.resolve(__dirname,'../../../../output/qiyu-v3-stage-20261225/model-blind-v9');
const sum=values=>values.reduce((a,b)=>a+b,0);
const median=xs=>[...xs].sort((a,b)=>a-b).slice(3,5).reduce((a,b)=>a+b)/2;
function score(key,ballots){
  assert.equal(Object.keys(key).length,8);
  for(const judge of ['review','reverse'])assert.equal(new Set(ballots[judge].map(row=>row.id)).size,8);
  const sides=[true,false].map(old=>{
    const grades=Object.entries(key).map(([id,map])=>{
      assert.ok(['AB','BA'].includes(map.review+map.reverse));
      return ['review','reverse'].map(j=>{
        const letter=old?(map[j]==='A'?'B':'A'):map[j];
        const scores=ballots[j].find(v=>v.id===id)[letter];
        assert.equal(scores.length,4);
        assert.ok(scores.every(n=>[0,1,2].includes(n)));
        return scores;
      });
    });
    return {byJudge:[0,1].map(i=>sum(grades.map(row=>sum(row[i])))),
      axes:[0,1,2,3].map(i=>sum(grades.flat().map(v=>v[i]))/2),
      perCase:grades.map(row=>sum(row.flat())/2),total:sum(grades.flat(2))/2};
  });
  return {old:sides[0],next:sides[1]};
}
if(require.main===module){
  const dir=path.join(root,'short-next');
  const key=require(path.join(dir,'key.json'));
  const r=score(key,require(path.join(dir,'ballots.json')));
  const steps=require(path.join(root,'metrics.json')).steps.filter(s=>s.model==='kimi-k3');
  for(const [keyName,samples] of [['old',steps],['next',Object.keys(key).map(id=>require(path.join(dir,id+'.json')))]]){
    const models=samples.map(s=>(s.events||s.receipts).find(e=>e.kind==='model'));
    assert.equal(samples.length,8);
    assert.ok(models.every(m=>m.model==='kimi-k3'));
    Object.assign(r[keyName],{medianMs:median(samples.map(s=>s.ms)),modelMs:median(models.map(m=>m.elapsedMs)),
      input:sum(models.map(s=>s.prompt_tokens)),output:sum(models.map(s=>s.completion_tokens))});
  }
  console.log(JSON.stringify(r));
}
module.exports={score};
