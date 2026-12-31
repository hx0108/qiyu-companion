'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {session}=require('./support/memory-v41-session');

test('伪造主体或授权结果不得提前消耗偏好版本和一次性范围凭据',async t=>{
  const s=await session(t);
  const p=await s.preference();
  const settings={enabled:true,expected_version:p.version,scope_version:p.scope_version,
    categories:['Q2'],scope_token:p.scope_token};
  for (const field of ['account_id','approved','allowed_categories','__proto__']) {
    const response=await s.request('privacy/automatic-memory',{...settings,[field]:true});
    assert.equal(response.status,400);
    assert.equal(response.data.error.code,'VALIDATION_ERROR');
  }
  const applied=await s.preference(settings);
  assert.deepEqual(applied.allowed_categories,['Q2']);
  assert.equal(applied.version,p.version+1);
});

test('全账号清除拒绝夹带角色或预填完成状态，错误提交后仍需有效预览和明确确认',async t=>{
  const s=await session(t);
  await s.enroll(['Q2']);
  await s.send('我爱喝咖啡');
  const target={scope:'ACCOUNT'};
  for (const character_id of [null,s.role.character_id])
    assert.equal((await s.request('memory-clear/preview',{...target,character_id})).status,400);
  const preview=await s.api('memory-clear/preview',target);
  const commit={...target,preview_token:preview.preview_token,impact_version:preview.impact_version};
  for (const invalid of [commit,{...commit,confirm:true,result:'COMPLETE'}]) {
    assert.equal((await s.request('memory-clear/commit',invalid)).status,400);
    assert.equal((await s.api('relationship-assets')).assets.length,1);
  }
  await s.api('memory-clear/commit',{...commit,confirm:true});
  assert.equal((await s.api('relationship-assets')).assets.length,0);
});

test('取消约定时不能偷带排期，拒绝时保留原状态和控制版本',async t=>{
  const s=await session(t);
  await s.enroll(['Q7']);
  await s.send('下次继续改简历第二段');
  const [row]=(await s.api('relationship-assets')).assets;
  const cancel={action:'CANCEL',expected_version:row.version,expected_control_revision:row.control_revision,
    expected_continuation_revision:row.continuation_revision};
  const path='relationship-assets/'+row.asset_id+'/continuation-actions';
  assert.equal((await s.request(path,{...cancel,scheduled_at:new Date().toISOString()})).status,400);
  assert.equal((await s.api(path,cancel)).task_state,'CANCELLED');
});
