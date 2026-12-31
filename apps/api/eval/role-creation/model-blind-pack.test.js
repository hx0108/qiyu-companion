'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {resolve,join}=require('node:path');
const {packBlind}=require('./model-blind-pack');

const dir=resolve('synthetic-blind-pack');
const models=['blue-v1','gold-v2','green-v3'];
function samples(n=8){
  return Array.from({length:n},(_,i)=>({
    id:String(i+1).padStart(2,'0'),name:'阿原',personality:'爽快',expression_style:'短句',
    relationship_to_user:'刚认识',history:[{role:'user',content:'说一件事。'},{role:'assistant',content:'嗯？'}],
    input:'合成句子'+i,answers:models.map((model,k)=>({
      model,reply:i===0&&k===1?null:'回答'+i+'-'+k,channel:'不应显示渠道',cost:'不应显示价格'
    }))
  }));
}
function disk(t){
  const files=new Map();
  let created=false;
  t.mock.method(fs,'mkdirSync',(p,opts)=>{
    assert.equal(p,dir);
    assert.ok(!opts.recursive);
    if(created)throw Object.assign(Error('directory exists'),{code:'EEXIST'});
    created=true;
  });
  t.mock.method(fs,'writeFileSync',(p,text,opts)=>{
    assert.ok(created);
    assert.equal(opts.flag,'wx');
    assert.ok(!files.has(p));
    files.set(p,text);
  });
  return files;
}

test('每题两份顺序相反，字母均衡，解码后对应同一轮和未交付项',t=>{
  const files=disk(t),rows=samples(),copy=structuredClone(rows);
  const paths=packBlind(rows,dir);
  assert.deepEqual(rows,copy);
  assert.equal(files.size,3);
  assert.equal(paths.key,join(dir,'key.json'));
  const key=JSON.parse(files.get(paths.key));
  assert.equal(key.length,rows.length);
  const counts=models.map(()=>[0,0,0]);
  for(const [i,row] of rows.entries()){
    const point=key[i];
    assert.equal(point.id,row.id);
    assert.deepEqual(Object.values(point.review).sort(),[...models].sort());
    assert.deepEqual(point.reverse,{A:point.review.C,B:point.review.B,C:point.review.A});
    for(const [j,letter] of ['A','B','C'].entries()){
      counts[models.indexOf(point.review[letter])][j]++;
      for(const side of ['review','reverse']){
        const answer=row.answers.find(a=>a.model===point[side][letter]);
        const block=files.get(paths[side]).split('样本 '+row.id+'\n')[1].split('\n\n')[0];
        assert.ok(block.includes(letter+'　'+(answer.reply??'未交付')));
        assert.ok(block.includes(row.input));
      }
    }
  }
  for(const positions of counts)assert.deepEqual(positions.sort(),[2,3,3]);
  assert.throws(()=>packBlind(rows,dir),{code:'EEXIST'});
  assert.equal(files.size,3);
});

test('匿名化候选名和渠道，不透出其他字段，保留评分要求并隔离伪造的换行标签',t=>{
  const files=disk(t),rows=samples(1);
  rows[0].answers[0].reply='我叫 BLUE-V1。\nB　假的行头';
  rows[0].answers[2].reply='来自 DeepSeek、通义千问、Kimi、阿里云百炼。';
  rows[0].history[0].content='这次是 gold-v2 吗？';
  const paths=packBlind(rows,dir);
  for(const side of ['review','reverse']){
    const view=files.get(paths[side]);
    assert.doesNotMatch(view,/blue-v1|gold-v2|green-v3|DeepSeek|通义千问|Kimi|阿里云百炼|不应显示|^B　假的行头/imu);
    for(const s of ['口语自然度','角色一致性','趣味或分寸','接住上文','未交付','阿原','假的行头'])assert.ok(view.includes(s));
  }
});

test('样本及模型必须一一对应，交付项不接受空字符串，拒绝把任意角色当作历史',t=>{
  const files=disk(t);
  for(const change of [
    rows=>{rows[1].id=rows[0].id;},
    rows=>{rows[1].answers.pop();},
    rows=>{rows[1].answers[1].model=models[0];},
    rows=>{rows[1].answers[1].model='other';},
    rows=>{rows[0].history[0].role='system';},
    rows=>{rows[1].answers[0].reply='  ';}
  ]){
    const rows=samples();change(rows);
    assert.throws(()=>packBlind(rows,dir));
  }
  assert.equal(files.size,0);
});
