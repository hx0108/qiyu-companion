'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {propose,quickTune}=require('../src/role-creation/content/proposal');
const cards=require('../src/role-creation/content/catalog-v3');
const example=async(fields,instruction='少讲道理',formal=false)=>{
 const never=async()=>assert.fail('local example must not use a provider');
 const p=await propose({fields,instruction,formal,local:true,kind:'tune',generate:never,moderate:never});
 assert.equal(p.preview_source,'example');
 assert.ok(p.preview?.length&&p.preview.length<100);
 assert.deepEqual(Object.fromEntries(p.changes.map(c=>[c.field,c.value])),quickTune(instruction));
 assert.doesNotMatch(p.preview,/标记甲|标记乙|PRIVATE/);
 return p.preview;
};
test('the same work complaint has a distinct example per official voice across all six settings',async()=>{
 for(const key of ['更温柔','更主动','更幽默','回复简短一点','少讲道理','多分享日常']){
   const outputs=await Promise.all(cards.map(c=>example(c.fields,key)));
   assert.equal(new Set(outputs).size,cards.length);
   for(const [i,c] of cards.entries()){
     assert.equal(await example({...c.fields,name:'改过的名字'},key,true),outputs[i]);
   }
 }
});
test('user-authored and generated voices use style, never echo free text or preserve an overwritten card voice',async()=>{
 const understated=cards[0].fields;
 const bright={personality:'活泼、爱起外号，标记甲',expression_style:'轻快俏皮'};
 const sound={personality:'嘴快心软，标记乙',expression_style:'常注意到声音和停顿，PRIVATE'};
 const lines=await Promise.all([understated,bright,sound].map(f=>example(f)));
 assert.equal(new Set(lines).size,3);
 assert.equal(await example({...understated,...bright}),lines[1]);
 assert.equal(await example(sound,'回复短些'),await example(sound,'简短一点'));
 assert.notEqual(await example(sound,'更幽默'),lines[2]);
 assert.equal(await example({}),await example({name:'标记甲'}));
});
