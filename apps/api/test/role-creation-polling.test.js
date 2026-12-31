'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
test('interactive operation results avoid four-second blind spots while keeping the full wait window',async()=>{
  const {rolePollDelay}=await import('../../web/role-creation.js');
  const timeline=[0];
  for(let i=0;i<20;i++){
    const delay=rolePollDelay(i,500);
    if(delay===null)break;
    assert.ok(delay>=500);
    timeline.push(timeline.at(-1)+delay);
  }
  assert.equal(timeline.at(-1),15000);
  assert.ok(timeline.length<=12);
  for(let ready=0;ready<=8000;ready+=10)assert.ok(timeline.find(t=>t>=ready)-ready<=1000);
  assert.equal(rolePollDelay(0,2000),2000);
  assert.equal(rolePollDelay(0,1000000),4000);
  assert.equal(rolePollDelay(0,'unknown'),1000);
});
