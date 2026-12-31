'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID,createHash}=require('node:crypto');
const {join}=require('node:path');
const {mkdtempSync,readFileSync,rmSync,mkdirSync,writeFileSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {createServer}=require('node:http');
const {createApp}=require('../../src/app');
const {DevelopmentStore}=require('../../src/domain/store');
const {runOffline,parseArgs}=require('./style-stage');
const {loadBaseline}=require('./pair-review');

// The application and both providers below are test-owned only. Never use a
// configured development host, a database binding or live service credentials.
async function setup(t,{unknown,leak,low,duplicate,offMode,recheck,finish}={}){
  const tmp=mkdtempSync(join(tmpdir(),'qiyu-style-'));
  t.after(()=>rmSync(tmp,{recursive:true,force:true}));
  const out=join(tmp,finish?'style-finish':'proof'),remaining=finish?
    {model:low==='model'?14:15,moderation:low==='moderation'?29:32}:recheck?
    {model:low==='model'?22:23,moderation:low==='moderation'?46:48}:
    {model:low==='model'?23:25,moderation:low==='moderation'?70:79};
  const sessions=new Map(),requests=[],slots=[];
  function fixture(){
    const store=new DevelopmentStore(),grants=new Map();
    store.client={async query(sql,[,feature,notice_version,enabled]=[]){
      if(sql.includes('companion_feature_access')){
        if(sql.startsWith('INSERT'))grants.set(feature,{feature,notice_version,enabled});
        const rows=[...grants.values()];
        return {rows,rowCount:rows.length};
      }
      if(sql.includes('reserve_role_call'))return {rows:[{accepted:true}]};
      if(sql.includes('role_creation_events'))return {rowCount:0};
      throw Error('Unexpected test query');
    }};
    const moderate=async()=>{remaining.moderation--;return {decision:'PASS'};};
    const generate=async()=>{
      remaining.model--;
      if(unknown)throw Error('private detail');
      return {text:JSON.stringify({schema:'reply-preview.v1',lines:[leak?'霜羽相框':'想想都挺开心。']})};
    };
    const app=createApp({store,publicProfile:'email-companion',publicRequestPolicy:()=>true,
      emailSessionReader:{resolveSession:()=>({account_id:'acct_dev_alice',has_trial_access:false})},
      summaryEnabled:false,textModerator:moderate,
      roleCreation:{enabled:true,demo:true,maxExternalCalls:100,hourlyLimit:100,dailyLimit:200,generate,moderate},
      replyGenerator:async()=>{
        remaining.model--;
        return {provider:'synthetic',model_version:'offline',reply_text:'我听到了。',ai_generated:true};
      }});
    return (req,res)=>{
      // PG projects roleCreation on the account-scoped store for home-bootstrap.
      // The single-process DevelopmentStore stores the same state by account.
      store.roleCreation=store.roleCreationAccounts?.get('acct_dev_alice');
      app.emit('request',req,res);
    };
  }
  const server=createServer(async(req,res)=>{
    const end=data=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));};
    if(req.url==='/__stage/status')return end({mode:offMode?'live':'test',available:true,remaining});
    if(req.method==='POST')requests.push([req.url,req.headers['idempotency-key']]);
    if(req.url==='/__stage/session'){
      let json='';for await(const chunk of req)json+=chunk;
      slots.push(JSON.parse(json).slot);
      const key=duplicate?'constant-synthetic-token':randomUUID();
      sessions.set('Bearer '+key,fixture());
      return end({access_token:key,refresh_token:'ignore-private-field',expires_at:Date.now()+120000});
    }
    req.url=req.url.slice('/api/email-pilot/app'.length);
    sessions.get(req.headers.authorization)(req,res);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const url='http://127.0.0.1:'+server.address().port;
  const get=file=>JSON.parse(readFileSync(join(out,file),'utf8'));
  return {tmp,out,get,slots,remaining,requests,run:()=>runOffline(url,out,finish?'--finish-custom':recheck?'--recheck':'--live')};
}

function priorRecheck(s,mutate=()=>{}){
  const folder=join(s.tmp,'style-recheck');
  const metrics={mode:'test',completed:1,baseline_sha256:createHash('sha256').update(JSON.stringify(loadBaseline())).digest('hex'),
    failure:{path:'described',step:'formal',code:'REQUEST_TIMEOUT'},meter_delta:{model:8,moderation:16},
    cases:[{path:'official',slot:35,completed:true},
      {path:'described',slot:36,completed:false,steps:[{name:'formal',ok:false}]},
      {path:'custom',slot:37,completed:false,steps:[],checks:[]}]};
  const cards=['official','described'].flatMap(path=>['before','preview','after'].map(kind=>({path,kind,candidate:'合成回复'})));
  const formal=[{path:'official',candidate:'合成回复'}];
  const files={metrics,cards,formal};
  mutate(files);
  mkdirSync(folder);
  for(const [name,data] of Object.entries(files))writeFileSync(join(folder,name+'.json'),JSON.stringify(data));
}
test('finish requires the exact recheck interruption and never runs an occupied or unaffordable slot',async t=>{
  for(const mutate of [null,f=>f.metrics.failure.path='official',f=>f.metrics.failure.step='after',
    f=>f.metrics.failure.code='OTHER',f=>f.metrics.cases[2].checks.push({key:'unused_account',ok:true}),
    f=>f.cards.push({path:'custom'}),f=>f.formal.push({path:'custom'})]){
    const s=await setup(t,{finish:true});
    if(mutate)priorRecheck(s,mutate);
    await assert.rejects(s.run(),/RECHECK_EVIDENCE/);
    assert.deepEqual(s.requests,[]);
  }
  for(const low of ['model','moderation']){
    const s=await setup(t,{finish:true,low});
    priorRecheck(s);
    assert.equal((await s.run()).failure.code,'BUDGET_SHORTFALL');
    assert.deepEqual(s.requests,[]);
  }
});
test('finish uses only slot 37, retains the adjustment and never sends a formal message',async t=>{
  const s=await setup(t,{finish:true});
  priorRecheck(s);
  const r=await s.run();
  assert.equal(r.failure,null);
  assert.equal(r.completed,1);
  assert.deepEqual(s.slots,[37]);
  assert.deepEqual(r.limits,{model:3,moderation:7});
  assert.deepEqual(r.planned,r.limits);
  assert.deepEqual(r.meter_delta,r.limits);
  assert.deepEqual(s.remaining,{model:12,moderation:25});
  assert.deepEqual(s.get('cards.json').map(c=>[c.path,c.kind]),['before','preview','after'].map(k=>['custom',k]));
  assert.deepEqual(s.get('formal.json').map(c=>[c.path,c.status,c.candidate]),[['custom','not_repeated',null]]);
  assert.equal(s.requests.filter(([u])=>u.endsWith('/messages')).length,0);
  assert.equal(s.requests.filter(([u])=>u.endsWith('/commit')).length,1);
  assert.ok(r.cases[0].checks.some(c=>c.key==='formal_style'&&c.ok));
  await assert.rejects(s.run(),/EEXIST/);
  assert.deepEqual(s.slots,[37]);
});

test('live requires the exact single CLI flag, offline never targets a stage port',async()=>{
  assert.doesNotThrow(()=>parseArgs(['--live']));
  assert.doesNotThrow(()=>parseArgs(['--recheck']));
  assert.doesNotThrow(()=>parseArgs(['--finish-custom']));
  assert.throws(()=>parseArgs(['--finish-custom','--recheck']));
  for(const args of [[],['--live','--live'],['--live','--recheck'],['--recheck','--recheck'],['--base','bad'],['test']])assert.throws(()=>parseArgs(args));
  for(const url of ['http://127.0.0.1:39127','http://127.0.0.1:39126','https://example.invalid']){
    await assert.rejects(runOffline(url,'unused'),/OFFLINE_TARGET/);
  }
});
test('recheck uses fresh slots and verifies all three commits but repeats only two formal messages',async t=>{
  const s=await setup(t,{recheck:true}),report=await s.run();
  assert.equal(report.failure,null,JSON.stringify(report));
  assert.equal(report.completed,3);
  assert.deepEqual(s.slots,[35,36,37]);
  assert.deepEqual(report.limits,{model:11,moderation:25});
  assert.deepEqual(report.planned,{model:11,moderation:24});
  assert.deepEqual(report.meter_delta,report.planned);
  assert.deepEqual(s.remaining,{model:12,moderation:24});
  const cards=s.get('cards.json'),formal=s.get('formal.json');
  assert.equal(cards.length,9);
  for(const item of report.cases){
    assert.deepEqual(cards.filter(c=>c.path===item.path).map(c=>c.kind),['before','preview','after']);
    for(const key of ['commit_once','formal_style','formal_prefix','quota_unaffected']){
      assert.ok(item.checks.some(c=>c.key===key&&c.ok));
    }
    if(item.path!=='custom'){
      for(const key of ['formal_provider','formal_saved'])assert.ok(item.checks.some(c=>c.key===key&&c.ok));
    }else{
      assert.equal(item.formal_status,'not_repeated');
      assert.ok(!item.steps.some(step=>step.name==='formal'));
    }
  }
  assert.deepEqual(formal.map(f=>f.path),['official','described','custom']);
  assert.ok(formal.slice(0,2).every(f=>f.candidate==='我听到了。'));
  assert.equal(formal[2].status,'not_repeated');
  assert.equal(formal[2].candidate,null);
  assert.equal(s.requests.filter(([u])=>u.endsWith('/messages')).length,2);
  assert.equal(s.requests.filter(([u])=>u.endsWith('/commit')).length,3);
  await assert.rejects(s.run(),/EEXIST/);
  assert.deepEqual(s.slots,[35,36,37]);
});
test('recheck protects the user reserve before the first session',async t=>{
  for(const low of ['model','moderation']){
    const s=await setup(t,{recheck:true,low}),r=await s.run();
    assert.equal(r.failure.code,'BUDGET_SHORTFALL');
    assert.deepEqual(s.requests,[]);
  }
});
test('three distinct accounts retain the new style, before and after are paired, fresh and carry differ',async t=>{
  const s=await setup(t);
  const report=await s.run();
  assert.equal(report.failure,null,JSON.stringify(report));
  assert.equal(report.completed,3);
  assert.deepEqual(s.slots,[31,32,33]);
  assert.deepEqual(report.meter_delta,{model:12,moderation:26});
  const cards=s.get('cards.json'),formal=s.get('formal.json');
  assert.equal(cards.length,9);
  assert.deepEqual(cards.slice(0,3).map(c=>c.kind),['before','preview','after']);
  assert.equal(formal.length,3);
  assert.equal(s.requests.filter(([u])=>u.endsWith('/turns')).length,6);
  assert.equal(s.requests.filter(([u])=>u.endsWith('/commit')).length,3);
  assert.equal(new Set(s.requests.map(([,key])=>key)).size,s.requests.length);
  assert.doesNotMatch(JSON.stringify([cards,formal,report]),/1990-01|acct_dev_|access_token|ignore-private|Bearer |refresh_token/);
  await assert.rejects(s.run(),/EEXIST/);
  assert.deepEqual(s.slots,[31,32,33]);
});
test('wrong mode or insufficient budget makes no session or paid request',async t=>{
  for(const opt of [{low:'model'},{low:'moderation'},{offMode:true}]){
    const s=await setup(t,opt),report=await s.run();
    assert.ok(report.failure);assert.deepEqual(s.slots,[]);
  }
});
test('unknown delivery, leaking sample, or duplicate session stops before any further model action',async t=>{
  for(const opt of [{unknown:true},{leak:true},{duplicate:true}]){
    const s=await setup(t,opt),r=await s.run();
    assert.ok(r.failure);
    assert.equal(r.completed,opt.duplicate?1:0);
    assert.equal(25-s.remaining.model,opt.duplicate?4:1);
    assert.deepEqual(s.get('metrics.json').failure,r.failure);
    assert.doesNotMatch(JSON.stringify([s.get('cards.json'),r]),/private detail|constant-synthetic-token|霜羽相框/);
  }
});
