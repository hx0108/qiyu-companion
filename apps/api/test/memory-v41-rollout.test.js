'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {session}=require('./support/memory-v41-session');
const scope=require('../src/domain/memory-v41-scope');
const defaults={QIYU_MEMORY_V41_MODE:'rollout',QIYU_MEMORY_V41_STAGE:'internal',
  QIYU_MEMORY_V41_ACCOUNTS:'acct_dev_alice',QIYU_MEMORY_V41_POLICY_VERSION:'local.r1',
  QIYU_MEMORY_V41_WRITE_CATEGORIES:'Q2,Q4',QIYU_MEMORY_V41_FEATURES:''};
function set(t,options={}){
  for (const [key,value] of Object.entries({...defaults,...options})) {
    const old=process.env[key];
    t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old;});
    process.env[key]=value;
  }
}
test('W14 stable assignment is nested across actual rollout tiers and preserves the internal cohort',()=>{
  const ids=Array.from({length:10000},(_,i)=>'account-'+i);
  let prior=new Set();
  for(const stage of ['internal','1%','10%','50%','100%']){
    const env={...defaults,QIYU_MEMORY_V41_STAGE:stage};
    assert.equal(scope.enabled('acct_dev_alice',env),true);
    const found=ids.filter(id=>scope.enabled(id,env));
    assert.deepEqual(ids.slice().reverse().filter(id=>scope.enabled(id,env)).reverse(),found);
    const next=new Set(found);
    assert.ok([...prior].every(id=>next.has(id)));
    if(stage==='internal')assert.equal(next.size,0);
    else if(stage==='100%')assert.equal(next.size,ids.length);
    else assert.ok(Math.abs(next.size-parseInt(stage)*100)<100);
    prior=next;
  }
});
test('W14 malformed stages and missing version never enable the feature, isolation stays list-only',()=>{
  for(const patch of [{QIYU_MEMORY_V41_STAGE:''},{QIYU_MEMORY_V41_STAGE:'75%'},{QIYU_MEMORY_V41_POLICY_VERSION:''},
    {QIYU_MEMORY_V41_STAGE:'all'},{QIYU_MEMORY_V41_MODE:'active'},{QIYU_MEMORY_V41_WRITE_CATEGORIES:'Q1,bad'},
    {QIYU_MEMORY_V41_FEATURES:'all'},{QIYU_MEMORY_V41_ACCOUNTS:'*'}]){
    assert.equal(scope.enabled('acct_dev_alice',{...defaults,...patch}),false);
  }
  assert.equal(scope.enabled('unknown',{...defaults,QIYU_MEMORY_V41_MODE:'isolated',QIYU_MEMORY_V41_STAGE:'100%'}),false);
  assert.equal(scope.enabled('',{...defaults,QIYU_MEMORY_V41_STAGE:'100%'}),false);
});
test('W14 rollout is not consent and the server refuses grants not included in its policy',async t=>{
  const s=await session(t);set(t);
  await s.send('我喜欢喝咖啡');
  const notice=await s.preference();
  assert.deepEqual(notice.available_categories,['Q2','Q4']);
  assert.deepEqual(notice.allowed_categories,[]);
  const grant={enabled:true,expected_version:notice.version,scope_token:notice.scope_token,
    scope_version:'v4.1',categories:['Q2','Q7']};
  assert.equal((await s.request('privacy/automatic-memory',grant)).status,400);
  process.env.QIYU_MEMORY_V41_POLICY_VERSION='local.r2';
  assert.equal((await s.request('privacy/automatic-memory',{...grant,categories:['Q2']})).status,409);
  await s.enroll(['Q2']);
  await s.send('我喜欢喝什么？',await s.open());
  assert.deepEqual(s.sent(),[]);
});
test('W14 tier policy changes fence live SSE and disable only the specified categories while keeping old controls',async t=>{
  const s=await session(t);set(t,{QIYU_MEMORY_V41_WRITE_CATEGORIES:'Q1,Q2,Q7'});
  await s.enroll(['Q1','Q2','Q7']);
  await s.send('我喜欢喝咖啡');
  const accepted=await s.send('我喜欢喝茶',await s.open(),true);
  process.env.QIYU_MEMORY_V41_WRITE_CATEGORIES='Q1';
  assert.equal((await s.request(accepted.stream.stream_url)).status,409);
  await s.send('我爱喝豆浆');
  await s.send('下次继续改简历第一段');
  await s.send('我现在住在杭州');
  const items=(await s.api('relationship-assets')).assets;
  assert.ok(items.some(i=>i.display_text.includes('杭州')));
  assert.ok(items.some(i=>i.display_text.includes('咖啡')));
  assert.ok(!items.some(i=>/豆浆|茶|简历/u.test(i.display_text)));
  process.env.QIYU_MEMORY_V41_WRITE_CATEGORIES='';
  await s.send('我喜欢喝什么？',await s.open());
  assert.match(s.sent().join(''),/咖啡/);
  await s.send('以后别再提咖啡');
  await s.send('我喜欢喝什么？',await s.open());
  assert.deepEqual(s.sent(),[]);
});
test('W14 prompt and feedback need explicit configuration and their categories, a kill switch always wins',t=>{
  set(t,{QIYU_MEMORY_V41_WRITE_CATEGORIES:'Q1,Q7,Q8'});
  assert.equal(scope.suspended('PROMPT'),true);
  assert.equal(scope.suspended('FEEDBACK'),true);
  process.env.QIYU_MEMORY_V41_FEATURES='PROMPT,FEEDBACK';
  assert.equal(scope.suspended('PROMPT'),false);
  assert.equal(scope.suspended('FEEDBACK'),false);
  process.env.QIYU_MEMORY_V41_SUSPEND='PROMPT';
  t.after(()=>{delete process.env.QIYU_MEMORY_V41_SUSPEND;});
  assert.equal(scope.suspended('PROMPT'),true);
  process.env.QIYU_MEMORY_V41_WRITE_CATEGORIES='Q1';
  assert.equal(scope.suspended('FEEDBACK'),true);
});
