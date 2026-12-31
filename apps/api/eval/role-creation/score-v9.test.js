'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {score}=require('./model-blind-score');
const short=require('./score-short');
const {models}=require('./model-blind-protocol.json');
function fixture(){
  const f={key:[],samples:[],metrics:{steps:[],completed:24,failure:null},review:[],reverse:[]};
  const [A,B,C]=models;
  for(let i=1;i<=8;i++){
    const id='0'+i;
    f.key.push({id,review:{A,B,C},reverse:{A:C,B,C:A}});
    const answers=models.map((model,j)=>{
      const reply=(i<=6||j!==0)?'模拟回复':null;
      f.metrics.steps.push({case:id,model,outcome:reply?'DELIVERED':'MODEL_OUTPUT_INVALID',ms:200,
        receipts:[{kind:'model',elapsedMs:150}]});
      return {model,reply};
    });
    f.samples.push({id,answers});
    const best=i<=6?[2,2,2,2]:[0,0,0,0],mid=[1,1,1,2],low=[1,0,0,0];
    f.review.push({id,A:best,B:mid,C:low});
    f.reverse.unshift({id,A:low,B:mid,C:best});
  }
  return f;
}
test('六题优秀但两次格式失败不入选，未交付计零，反序按题号对齐',()=>{
  const result=score(fixture());
  assert.equal(result.qualityCandidate,models[1]);
  assert.equal(result.rows[0].mean,48);
  assert.equal(result.rows[0].conditional,8);
  assert.equal(result.rows[1].mean,40);
  assert.equal(result.rows[2].mean,8);
});
test('拒绝漏评、把未交付当作正常回答、越界打分与反序错位',()=>{
  for(const change of [f=>f.review.pop(),f=>f.review[7].A[0]=1,f=>f.reverse[1].B[3]=3,
    f=>f.key[1].review.A=models[1]]){
    const f=fixture(); change(f);
    assert.throws(()=>score(f));
  }
});
test('同模型前后对照单独解盲，不根据输出顺序推定版本',()=>{
  const {review,reverse}=fixture();
  const key={};
  for(const r of review){
    const v=reverse.find(x=>x.id===r.id);
    key[r.id]={review:'B',reverse:'A'};
    v.A=r.B;v.B=r.A;
  }
  const r=short.score(key,{review,reverse});
  assert.equal(r.old.total,48);
  assert.equal(r.next.total,40);
  assert.deepEqual(r.next.axes,[8,8,8,16]);
  key['03'].review='A';
  assert.throws(()=>short.score(key,{review,reverse}));
});
