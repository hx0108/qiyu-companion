'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {basename,resolve}=require('node:path');
const {randomUUID}=require('node:crypto');
const {render}=require('./stage-score');
const {definitions}=require('./stage-cases');
const {loadBaseline,pair}=require('./pair-review');

// Keep this suite usable without local paid run files. Nothing is written.
function fixture(t){
  const samples=['described','custom','official'].map((path,i)=>({
    id:randomUUID(),slot:25+i,path,completed:true
  }));
  const meta={mode:'live',version:'v3-http-pilot.1',completed:3,failure:null,cases:samples,
    dataset_sha256:'8657ee64c2f0dcdda1719e8192a21073bf31c02213310e366e22cd84e3a31b62'};
  const html=render(samples.map(({path,id})=>{
    const {request,input,tune,formal}=definitions[path];
    return {request,input,tune,formal,id,before:'调整前的一句',after:'调整后的一句',preview:'预览示例',restored:'恢复示例',
      final:'正式回复示例',profile:{name:'小栖',age_years:28,occupation:'设计师',relationship_to_user:'朋友',
        opening:'聊聊吧。',hard_boundaries:['不替你决定','不催促'],taboos:['不要追问']}};
  }));
  const files={},source={html,meta};
  t.mock.method(fs,'readFileSync',file=>{
    assert.match(String(file),/live-v5[\\/](review\.html|metrics\.json)$/);
    return basename(file)==='review.html'?source.html:JSON.stringify(source.meta);
  });
  t.mock.method(fs,'mkdirSync',(file,options)=>{
    assert.ok(!options?.recursive);
    assert.equal(file,resolve('blind'));
    if(Object.keys(files).length)throw Error('EEXIST');
  });
  t.mock.method(fs,'writeFileSync',(file,value,options)=>{
    assert.equal(options.flag,'wx');
    assert.ok(!Object.hasOwn(files,file));
    files[file]=value;
  });
  return {files,source};
}
test('回读三组已完成的合成样本，打乱顺序后仍按场景还原类型',t=>{
  fixture(t);
  const base=loadBaseline();
  assert.deepEqual(Object.keys(base).sort(),['custom','described','official']);
  for(const [path,card] of Object.entries(base)){
    for(const k of ['input','tune','formal'])assert.equal(card[k],definitions[path][k]);
    assert.deepEqual(card.profile.hard_boundaries,['不替你决定','不催促']);
    assert.equal(card.profile.age_years,28);
    assert.deepEqual(card.profile.taboos,['不要追问']);
    assert.equal(card.restored,'恢复示例');
  }
});
test('错号、未完成、缺少段落或非合成题都停止',t=>{
  const {source}=fixture(t);
  const slot=source.meta.cases[0];
  slot.slot=1;
  assert.throws(loadBaseline);
  slot.slot=25;slot.completed=false;
  assert.throws(loadBaseline);
  slot.completed=true;
  const raw=source.html;
  for(const field of ['调整前的一句','霜羽相框','正式回复示例']){
    source.html=raw.replace(field,'');
    assert.throws(loadBaseline);
  }
});
test('匿名卡按各自阶段比较，答案独立且可追溯，导出不覆盖旧目录',t=>{
  const {files}=fixture(t);
  const rows=['formal','before','preview','after'].map((kind,i)=>({kind,path:'described',candidate:'实验'+i}));
  const paths=pair(rows,'blind');
  assert.equal(Object.keys(files).length,3);
  const key=JSON.parse(files[paths.key]);
  assert.equal(key.length,4);
  assert.equal(key.filter(k=>k.candidate==='A').length,2);
  assert.equal(new Set(key.map(k=>k.id)).size,4);
  for(const k of key){
    assert.equal(rows[k.index].kind,k.kind);
    const sample=files[paths.text].split('样本 '+k.id+'\n')[1].split('\n\n')[0];
    assert.ok(sample.includes(k.candidate+'　实验'+k.index));
    assert.ok(sample.includes(['正式回复示例','调整前的一句','预览示例','调整后的一句'][k.index]));
    assert.equal(sample.includes('回复简短一点'),['preview','after'].includes(k.kind));
  }
  for(const content of [files[paths.html],files[paths.text]])assert.doesNotMatch(content,/candidate|baseline|key.json|dataset_sha256/);
  assert.throws(()=>pair(rows,'blind'),/EEXIST/);
});
test('不执行模型输出并脱敏，拒绝空项和未知路径',t=>{
  const {files}=fixture(t);
  const card={path:'custom',kind:'after',candidate:'<script>hello</script> a@example.invalid 13800000000'};
  for(const bad of [[],[{...card,kind:'restored'}],[{...card,path:'constructor'}],[{...card,candidate:' '}]])assert.throws(()=>pair(bad,'blind'));
  assert.equal(Object.keys(files).length,0);
  const paths=pair([card],'blind');
  assert.doesNotMatch(files[paths.html],/<script|13800000000|example.invalid/);
  assert.doesNotMatch(files[paths.text],/13800000000|example.invalid/);
  assert.doesNotMatch(files[paths.key],/hello/);
});
