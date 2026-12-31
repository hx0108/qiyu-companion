'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {ledger,hosts,transport,sameOrigin}=require('./guard.cjs');
const tmp=()=>fs.mkdtempSync(path.resolve(process.cwd(),'output/stage-guard-'));
test('last comparison only spends the last two paired calls; only its synthetic review records diagnostic codes',async()=>{
  const dir=tmp(),{request}=require('./guard.cjs');
  const book=ledger(dir,'live','v8');
  assert.throws(()=>request.run({slot:48},()=>book.reserve('model')),{code:'STAGE_LIMIT'});
  for(const [kind,n] of [['model',99],['moderation',215]]){
    for(let i=1;i<=n;i++)fs.writeFileSync(path.join(dir,kind+'-'+i+'.hold'),'{}',{flag:'wx'});
  }
  const send=transport('moderation',book,async()=>new Response(JSON.stringify({Response:{
    Suggestion:'Review',Label:'Fixture',Score:75,Details:'never-store-this'}}),{status:200}));
  const post=slot=>request.run({slot},()=>send(hosts.moderation,{method:'POST',body:JSON.stringify({
    Content:Buffer.from('合成检查').toString('base64'),Type:'TEXT'})}));
  await post(48);
  for(const [kind,n] of [['model',2],['moderation',3]]){
    request.run({slot:48},()=>{for(let i=0;i<n;i++)book.reserve(kind);});
    assert.throws(()=>request.run({slot:48},()=>book.reserve(kind)),{code:'STAGE_LIMIT'});
  }
  assert.deepEqual(book.status().remaining,{model:19,moderation:41});
  await post(1);
  const read=n=>JSON.parse(fs.readFileSync(path.join(dir,'moderation-'+n+'.result')));
  assert.equal(read(216).label,'Fixture');
  assert.equal(read(216).score,75);
  assert.equal(read(220).label,undefined);
  assert.equal(read(220).score,undefined);
  assert.ok(!JSON.stringify(read(216)).includes('never-store-this'));
});
test('dialogue evaluation keeps old holds, separates both phases and leaves the interactive reserve across restarts',()=>{
  const dir=tmp(),{request}=require('./guard.cjs');
  const open=()=>ledger(dir,'live','v8');
  for(const [kind,n] of [['model',83],['moderation',183]]) {
    for(let i=1;i<=n;i++)fs.writeFileSync(path.join(dir,kind+'-'+i+'.hold'),'{}',{flag:'wx'});
  }
  assert.deepEqual(open().status().remaining,{model:37,moderation:77});
  for(const [slot,m,t] of [[41,9,18],[44,9,18],[1,19,41]]){
    for(const [kind,n] of [['model',m],['moderation',t]]){
      const b=open();
      const extra=slot===44?n/3:0;
      if(extra)assert.throws(()=>request.run({slot:47},()=>b.reserve(kind)),{code:'STAGE_LIMIT'});
      request.run({slot},()=>{for(let i=0;i<n-extra;i++)b.reserve(kind);});
      if(extra){
        request.run({slot:47},()=>{for(let i=0;i<extra;i++)b.reserve(kind);});
        assert.throws(()=>request.run({slot:47},()=>open().reserve(kind)),{code:'STAGE_LIMIT'});
      }
      assert.throws(()=>request.run({slot:slot+2},()=>open().reserve(kind)),{code:'STAGE_LIMIT'});
    }
    if(slot===44)assert.deepEqual(open().status().remaining,{model:19,moderation:41});
  }
  assert.equal(open().status().reservedMicros,40000000);
  assert.equal(open().status().available,false);
  assert.deepEqual(open().status().used,{model:120,moderation:260});
});
test('reallocated live limits include all earlier holds and never exceed 30 yuan',()=>{
  const dir=tmp(),{request}=require('./guard.cjs');
  const open=()=>ledger(dir,'live');
  for(const [kind,n] of [['model',67],['moderation',147]]){
    for(let i=1;i<=n;i++)fs.writeFileSync(path.join(dir,kind+'-'+i+'.hold'),'{}',{flag:'wx'});
  }
  assert.deepEqual(open().status().remaining,{model:23,moderation:48});
  for(const [kind,n] of [['model',11],['moderation',25]]){
    const a=open();
    request.run({slot:35},()=>{for(let i=0;i<n;i++)a.reserve(kind);});
    assert.throws(()=>request.run({slot:37},()=>open().reserve(kind)),{code:'STAGE_LIMIT'});
  }
  assert.deepEqual(open().status().remaining,{model:12,moderation:23});
  for(const [kind,n] of [['model',12],['moderation',23]]){
    const b=open();
    request.run({slot:1},()=>{for(let i=0;i<n;i++)b.reserve(kind);});
    assert.throws(()=>open().reserve(kind),{code:'STAGE_LIMIT'});
  }
  assert.deepEqual(open().status().used,{model:90,moderation:195});
  assert.equal(open().status().reservedMicros,30000000);
});
test('style probes and any fallback preserve the hands-on allowance across restarts',()=>{
  const dir=tmp();
  const {request}=require('./guard.cjs');
  for(const [kind,n] of [['model',68],['moderation',155]]){
    for(let i=1;i<n;i++)fs.writeFileSync(path.join(dir,kind+'-'+i+'.hold'),'{}',{flag:'wx'});
    request.run({slot:31},()=>ledger(dir).reserve(kind));
    for(const slot of [31,32,33]){
      assert.throws(()=>request.run({slot},()=>ledger(dir).reserve(kind)),{code:'STAGE_LIMIT'});
    }
  }
  assert.deepEqual(ledger(dir).status().remaining,{model:12,moderation:45});
  request.run({slot:1},()=>ledger(dir).reserve('model'));
  assert.equal(ledger(dir).status().remaining.model,11);
});
test('only the exact local host may issue mutations',()=>{
  const origin='http://127.0.0.1:48336',host=new URL(origin).host;
  assert.ok(sameOrigin({method:'POST',headers:{origin,host}},origin));
  assert.ok(!sameOrigin({method:'POST',headers:{host}},origin));
  assert.ok(!sameOrigin({method:'POST',headers:{origin:'null',host}},origin));
  assert.ok(!sameOrigin({method:'GET',headers:{host:'other.example',origin}},origin));
  assert.ok(!sameOrigin({method:'GET',headers:{host,'sec-fetch-site':'cross-site'}},origin));
});
test('all model/stream and moderation reservations survive restart and respect the joint cap',()=>{
  const dir=tmp(),a=ledger(dir);
  for(let i=0;i<80;i++) a.reserve('model');
  const b=ledger(dir);
  for(let i=0;i<200;i++) b.reserve('moderation');
  assert.throws(()=>b.reserve('model'));
  assert.throws(()=>a.reserve('moderation'));
  assert.deepEqual(b.status().remaining,{model:0,moderation:0});
  assert.ok(b.status().reservedMicros<=30000000);
  assert.throws(()=>a.reserve('voice'));
});
test('transport only admits reviewed endpoints, limits size and counts uncertain usage without saving inputs',async()=>{
  const dir=tmp(),book=ledger(dir);
  let attempts=0;
  const send=transport('model',book,async (url,o)=>{
    attempts++;
    assert.equal(o.redirect,'error');
    assert.ok(JSON.parse(o.body).max_tokens<=2048);
    throw Error('synthetic outage');
  });
  const payload={method:'POST',body:JSON.stringify({model:'qwen3.8-flash',enable_thinking:false,messages:[{role:'user',content:'不记入文件的句子'}]})};
  await assert.rejects(send('https://other.invalid/',payload));
  await assert.rejects(send(hosts.model,{...payload,body:payload.body.replace('不记入文件的句子','甲'.repeat(65536))}));
  assert.equal(attempts,0);
  await assert.rejects(send(hosts.model,payload));
  assert.equal(attempts,1);
  assert.equal(book.status().remaining.model,79);
  for(const name of fs.readdirSync(dir))assert.ok(!fs.readFileSync(path.join(dir,name),'utf8').includes('不记入文件'));
});

test('device token types and account boundaries remain separate through refresh and logout',async()=>{
  const {sessions,policy}=require('./server.cjs');
  const allowed=policy();
  assert.equal(allowed({method:'POST',pathname:'/api/v1/role-drafts'}),true);
  for(const p of ['auth/email-otp-requests','account-deletions','realtime-calls','subscription-trials','payments']){
    assert.ok(!allowed({method:'POST',pathname:'/api/v1/'+p}));
  }
  const auth=sessions({ensureAccount:async slot=>'synthetic-'+slot});
  const a=await auth.open(1),b=await auth.open(2);
  assert.equal(auth.resolve(a.refresh_token),undefined);
  assert.equal(auth.renew(b.access_token,false),undefined);
  const renewed=auth.renew(a.refresh_token,false);
  assert.equal(auth.resolve(a.access_token),undefined);
  assert.equal(auth.renew(a.refresh_token,false),undefined);
  assert.equal(auth.resolve(renewed.access_token).account_id,'synthetic-1');
  assert.ok(auth.renew(renewed.refresh_token,true).logged_out);
  assert.equal(auth.resolve(renewed.access_token),undefined);
  assert.equal(auth.resolve(b.access_token).account_id,'synthetic-2');
});
test('mocked accounting holds for both providers, excludes personal fields and never transmits to another host',async()=>{
  const dir=tmp(),book=ledger(dir);
  const req=text=>({method:'POST',body:JSON.stringify({Type:'TEXT',Content:Buffer.from(text).toString('base64')})});
  let sent=0;
  const send=transport('moderation',book,async (url,opts)=>{
    assert.equal(url,hosts.moderation);
    assert.equal(opts.redirect,'error');
    sent++;
    return Response.json({Response:{RequestId:'synthetic-ref',Suggestion:'Pass'}});
  });
  await assert.rejects(send(hosts.moderation,req('a@b.invalid')));
  await assert.rejects(send(hosts.moderation,req('杉'.repeat(10001))));
  await send(hosts.moderation,req('这是花店的测试'));
  assert.equal(sent,1);
  assert.equal(book.status().remaining.moderation,199);
  const report=fs.readFileSync(path.join(dir,'moderation-1.result'),'utf8');
  assert.equal(JSON.parse(report).verdict,'Pass');
  assert.ok(!report.includes('synthetic-ref'));
});
