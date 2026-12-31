'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const protocol=require('./model-blind-protocol.json');
const sum=values=>values.reduce((a,b)=>a+b,0);
function median(values){
  const sorted=[...values].sort((a,b)=>a-b);
  const mid=Math.floor(sorted.length/2);
  return sorted.length%2?sorted[mid]:(sorted[mid-1]+sorted[mid])/2;
}
function score({metrics,key,samples,review,reverse}){
  assert.equal(metrics.failure,null);
  assert.equal(metrics.completed,24);
  for(const group of [key,samples,review,reverse]){
    assert.equal(group.length,8);
    assert.equal(new Set(group.map(s=>s.id)).size,8);
  }
  const rows=protocol.models.map(model=>{
    const steps=metrics.steps.filter(row=>row.model===model);
    assert.equal(steps.length,8);
    const times=steps.map(s=>s.receipts.find(r=>r.kind==='model')?.elapsedMs).filter(Number.isFinite);
    const delivered=steps.filter(s=>s.outcome==='DELIVERED').length;
    const raw=[review,reverse].map((group,i)=>key.map(k=>{
      const order=i?k.reverse:k.review;
      const letter=Object.keys(order).find(x=>order[x]===model);
      assert.equal(k.review.A,k.reverse.C);
      assert.equal(k.review.B,k.reverse.B);
      assert.equal(k.review.C,k.reverse.A);
      const values=group.find(x=>x.id===k.id)[letter];
      assert.equal(values.length,4);
      assert.ok(values.every(n=>[0,1,2].includes(n)));
      const delivered=steps.find(x=>x.case===k.id).outcome==='DELIVERED';
      assert.equal(delivered,!!samples.find(x=>x.id===k.id).answers.find(a=>a.model===model).reply);
      if(!delivered)assert.equal(sum(values),0);
      return values;
    }));
    const axes=[0,1,2,3].map(j=>sum(raw.flat().map(v=>v[j]))/2);
    const totals=raw.map(r=>sum(r.flat()));
    return {model,delivered,axes,totals,mean:sum(totals)/2,conditional:delivered?sum(totals)/2/delivered:null,
      modelMedian:median(times),endMedian:median(steps.map(x=>x.ms)),perCase:raw.map(r=>r.map(sum))};
  });
  const eligible=rows.filter(r=>r.delivered>=7).sort((a,b)=>b.mean-a.mean||b.delivered-a.delivered||
    a.modelMedian-b.modelMedian||protocol.models.indexOf(a.model)-protocol.models.indexOf(b.model));
  return {rows,qualityCandidate:eligible[0]?.model??null};
}
if(require.main===module){
  const root=path.resolve(__dirname,'../../../../output/qiyu-v3-stage-20261225/model-blind-v9');
  const data=Object.fromEntries(['metrics','pairs/key','samples','review','reverse'].map(n=>
    [path.basename(n),JSON.parse(fs.readFileSync(path.join(root,n+'.json')))]));
  const result=score(data);
  fs.writeFileSync(path.join(root,'score.json'),JSON.stringify(result,null,2),{flag:'wx'});
  console.log(JSON.stringify(result));
}
module.exports={score};
