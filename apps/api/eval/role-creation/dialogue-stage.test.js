'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {mkdtempSync,readFileSync,rmSync,existsSync,writeFileSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {createServer}=require('node:http');
const {createApp}=require('../../src/app');
const {DevelopmentStore}=require('../../src/domain/store');
const {runOffline,parseArgs}=require('./dialogue-stage');

// Each synthetic session gets a separate in-memory app and no real bindings.
async function fixture(t,options={}){
  const root=mkdtempSync(join(tmpdir(),'qiyu-dialogue-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const remaining={model:33,moderation:68,...options.remaining};
  const slots=[],texts=[],sessions=new Map();
  function makeApp(slot){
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
    const generate=async({text})=>{
      remaining.model--;
      const user=JSON.parse(text);
      texts.push(user.user_text);
      if(options.unknown)throw Error('private detail');
      if(options.extra)remaining.model--;
      const reply=options.leak?'sample@example.invalid':(slot<44?'甲':'乙')+'试聊'+user.history.length;
      return {text:JSON.stringify({schema:'reply-preview.v1',lines:[reply]})};
    };
    const app=createApp({store,publicProfile:'email-companion',publicRequestPolicy:()=>true,
      emailSessionReader:{resolveSession:()=>({account_id:'acct_dev_alice',has_trial_access:false})},
      summaryEnabled:false,textModerator:moderate,
      roleCreation:{enabled:true,demo:true,maxExternalCalls:100,hourlyLimit:100,dailyLimit:200,generate,moderate},
      replyGenerator:async text=>{
        texts.push(text);remaining.model--;
        return {provider:'synthetic',model_version:'offline',reply_text:(slot<44?'甲':'乙')+'正式',ai_generated:true};
      }});
    return (req,res)=>{
      store.roleCreation=store.roleCreationAccounts?.get('acct_dev_alice');
      app.emit('request',req,res);
    };
  }
  const server=createServer(async(req,res)=>{
    const send=data=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));};
    if(req.url==='/__stage/status')return send({mode:options.badMode?'live':'test',available:true,remaining});
    if(req.url==='/__stage/session'){
      let json='';for await(const chunk of req)json+=chunk;
      const {slot}=JSON.parse(json);
      slots.push(slot);
      const key=options.duplicate?'private-session':randomUUID();
      sessions.set('Bearer '+key,makeApp(slot));
      return send({access_token:key,refresh_token:'do-not-save',expires_at:Date.now()+120000});
    }
    req.url=req.url.slice('/api/email-pilot/app'.length);
    sessions.get(req.headers.authorization)(req,res);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const url='http://127.0.0.1:'+server.address().port;
  const read=file=>readFileSync(join(root,'dialogue-'+file),'utf8');
  return {root,slots,texts,remaining,read,run:flag=>runOffline(url,root,flag)};
}
test('live accepts only an explicit phase, offline refuses stage and arbitrary URLs',async()=>{
  for(const flag of ['--base','--candidate'])assert.equal(parseArgs([flag]),flag);
  for(const args of [[],['--live'],['--base','--candidate'],['--candidate','extra']])assert.throws(()=>parseArgs(args));
  for(const url of ['https://example.invalid','http://127.0.0.1:39126','http://127.0.0.1:39127']){
    await assert.rejects(runOffline(url,'unused','--base'),/OFFLINE_TARGET/);
  }
});
test('matched three-turn dialogues carry both turns once and produce reversed, masked comparisons',async t=>{
  const s=await fixture(t);
  await assert.rejects(s.run('--candidate'),/BASE_REQUIRED/);
  assert.deepEqual(s.slots,[]);
  for(const name of ['base','candidate']){
    const result=await s.run('--'+name);
    assert.equal(result.failure,null,JSON.stringify(result.failure));
    assert.equal(result.completed,3);
    assert.deepEqual(result.meter_delta,{model:9,moderation:18});
    for(const item of result.cases){
      assert.ok(item.checks.some(x=>x.key==='carry_prefix'&&x.ok));
      assert.ok(item.checks.some(x=>x.key==='formal_saved'&&x.ok));
      assert.equal(item.steps.length,3);
      assert.ok(item.steps.every(x=>x.ok&&Number.isInteger(x.ms)));
    }
    const saved=JSON.parse(s.read(name+'/samples.json'));
    assert.equal(saved.length,3);
    for(const item of saved)assert.deepEqual(item.replies,(name==='base'?['甲试聊1','甲试聊3','甲正式']:['乙试聊1','乙试聊3','乙正式']));
    const raw=s.read(name+'/metrics.json')+s.read(name+'/samples.json');
    assert.doesNotMatch(raw,/do-not-save|access_token|refresh_token|Bearer |acct_dev_alice/);
    await assert.rejects(s.run('--'+name),/EEXIST/);
  }
  assert.equal(s.texts.length,18);
  for(let i=3;i<18;i+=3)assert.deepEqual(s.texts.slice(i,i+3),s.texts.slice(0,3));
  assert.deepEqual(s.slots,[41,42,43,44,45,46]);
  assert.deepEqual(s.remaining,{model:15,moderation:32});
  const key=JSON.parse(s.read('candidate/pairs/key.json'));
  assert.equal(key.length,3);
  for(const name of ['review','reverse']){
    const file=s.read('candidate/pairs/'+name+'.txt');
    assert.doesNotMatch(file,/candidate|baseline|base|slot|acct_dev_alice|[0-9a-f]{32,}/i);
    assert.equal(file.match(/甲正式/g).length,3);
    assert.equal(file.match(/乙正式/g).length,3);
    for(const row of key){
      const section=file.split('样本 '+row.id+'\n')[1].split('样本 ')[0];
      assert.ok(section.includes('A\n')&&section.includes('B\n'));
      assert.equal(section.indexOf('乙正式')<section.indexOf('甲正式'),row[name]==='A');
    }
  }
});
test('a low budget in either lane or mismatched mode stops before any session',async t=>{
  for(const opt of [{remaining:{model:32}},{remaining:{moderation:67}},{badMode:true}]){
    const s=await fixture(t,opt);
    const result=await s.run('--base');
    assert.match(result.failure.code,/BUDGET_SHORTFALL|MODE_MISMATCH/);
    assert.deepEqual(s.slots,[]);
  }
});
test('unknown delivery, unaccounted attempt or leaked data never advances to the next paid call',async t=>{
  for(const opt of [{unknown:true},{extra:true},{leak:true}]){
    const s=await fixture(t,opt);
    const failed=await s.run('--base');
    assert.equal(failed.completed,0);
    assert.ok(failed.failure);
    assert.equal(s.texts.length,1);
    assert.doesNotMatch(s.read('base/metrics.json')+s.read('base/samples.json'),/example.invalid|private detail/);
    await assert.rejects(s.run('--candidate'),/BASE_REQUIRED/);
    await assert.rejects(s.run('--base'),/EEXIST/);
    assert.equal(s.texts.length,1);
  }
});
test('the next phase rejects tampered evidence or duplicate sessions',async t=>{
  const d=await fixture(t,{duplicate:true});
  assert.equal((await d.run('--base')).failure.code,'CHECK_DISTINCT_SESSION');
  assert.equal(d.texts.length,3);
  const s=await fixture(t);
  assert.equal((await s.run('--base')).failure,null);
  const path=join(s.root,'dialogue-base','samples.json');
  writeFileSync(path,readFileSync(path,'utf8').replace('甲试聊1','改写'));
  await assert.rejects(s.run('--candidate'),/BASE_REQUIRED/);
  assert.equal(s.texts.length,9);
  assert.equal(existsSync(join(s.root,'dialogue-candidate')),false);
});
