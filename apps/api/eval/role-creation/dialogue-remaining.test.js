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
const {runOffline:original}=require('./dialogue-stage');
const {runOffline,parseArgs}=require('./dialogue-remaining');

// Each synthetic session gets a separate in-memory app and no real bindings.
async function fixture(t,options={}){
  const root=mkdtempSync(join(tmpdir(),'qiyu-dialogue-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const remaining={model:37,moderation:77,...options.remaining};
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
    let outputs=0;
    const moderate=async({direction})=>{
      remaining.moderation--;
      if(direction==='OUTPUT')outputs++;
      const review=slot===44||slot===45&&options.block45||slot===46&&outputs===2&&options.block46||slot===47&&options.block47;
      return {decision:review&&direction==='OUTPUT'?'REVIEW':'PASS'};
    };
    const generate=async({text})=>{
      remaining.model--;
      const user=JSON.parse(text);
      texts.push(user.user_text);
      if(slot===45&&options.unknown)throw Error('private detail');
      if(slot===45&&options.extra)remaining.model--;
      const reply=slot===45&&options.leak?'sample@example.invalid':(slot<44?'甲':'乙')+'试聊'+user.history.length;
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
  const run=()=>runOffline(url,root,'--remaining');
  await assert.rejects(run(),/PRIOR_EVIDENCE/);
  const base=await original(url,root,'--base');
  assert.equal(base.failure,null);
  await assert.rejects(run(),/PRIOR_EVIDENCE/);
  const partial=await original(url,root,'--candidate');
  assert.deepEqual(partial.failure,{slot:44,step:'trial1',code:'OP_BLOCKED_POLICY_BLOCKED'});
  assert.deepEqual(slots,[41,42,43,44]);
  assert.equal(texts.length,10);
  assert.deepEqual(remaining,{model:27,moderation:57});
  return {root,slots,texts,remaining,read,run,refine:()=>runOffline(url,root,'--refine-xu')};
}

test('only the single remaining phase may run and offline may not hit a real host',async()=>{
  assert.equal(parseArgs(['--remaining']),'--remaining');
  for(const args of [[],['--base'],['--candidate'],['--remaining','--live']])assert.throws(()=>parseArgs(args));
  for(const url of ['https://example.invalid','http://127.0.0.1:39126','http://127.0.0.1:39127']){
    await assert.rejects(runOffline(url,'unused','--remaining'),/OFFLINE_TARGET/);
  }
});
async function interrupted(t,opts={}){
  const s=await fixture(t,{...opts,block46:true});
  await assert.rejects(s.refine(),/PRIOR_EVIDENCE/);
  const r=await s.run();
  assert.deepEqual(r.failure,{slot:46,step:'trial2',code:'OP_BLOCKED_POLICY_BLOCKED'});
  assert.equal(r.completed,1);
  assert.deepEqual(s.remaining,{model:22,moderation:47});
  return s;
}
test('refine pairs only the one completed role with its original baseline on a fresh slot',async t=>{
  const s=await interrupted(t);
  const snapshot=()=>['base','candidate','remaining'].flatMap(n=>['samples','metrics'].map(f=>s.read(n+'/'+f+'.json')));
  const prior=snapshot();
  const r=await s.refine();
  assert.equal(r.failure,null);
  assert.equal(r.completed,1);
  assert.deepEqual(r.excluded.map(c=>c.slot),[44,46]);
  assert.deepEqual(r.cases.map(c=>[c.slot,c.role]),[[47,'xu-ning']]);
  assert.deepEqual(s.slots,[41,42,43,44,45,46,47]);
  assert.deepEqual(s.texts.slice(15),s.texts.slice(3,6));
  assert.deepEqual(r.meter_delta,{model:3,moderation:6});
  assert.deepEqual(s.remaining,{model:19,moderation:41});
  const key=JSON.parse(s.read('refine/pairs/key.json'));
  assert.deepEqual(key.map(c=>c.role),['xu-ning']);
  for(const v of ['review','reverse']){
    const raw=s.read('refine/pairs/'+v+'.txt');
    assert.doesNotMatch(raw,/周叙|苏禾|slot|candidate|remaining|base/i);
    assert.ok(raw.includes('甲正式')&&raw.includes('乙正式'));
    assert.equal(raw.indexOf('乙正式')<raw.indexOf('甲正式'),key[0][v]==='A');
  }
  await assert.rejects(s.refine(),/EEXIST/);
  assert.deepEqual(snapshot(),prior);
  assert.equal(s.texts.length,18);
});
test('refine fails closed if any previous evidence is absent or inconsistent',async t=>{
  const s=await interrupted(t);
  for(const [name,alter] of [
    ['base/metrics',m=>m.protocol='changed'],
    ['candidate/metrics',m=>m.failure.slot=45],
    ['remaining/metrics',m=>m.protocol='changed'],
    ['remaining/metrics',m=>m.cases[0].completed=false],
    ['remaining/metrics',m=>m.cases[0].checks.pop()],
    ['remaining/metrics',m=>m.cases[1].steps[1].ok=true],
    ['remaining/metrics',m=>m.meter_delta.model=4],
    ['remaining/metrics',m=>m.failure.step='trial1'],
    ['remaining/samples',m=>m[0].replies[0]='改写']
  ]){
    const path=join(s.root,'dialogue-'+name+'.json');
    const raw=readFileSync(path,'utf8'),data=JSON.parse(raw);
    alter(data);writeFileSync(path,JSON.stringify(data));
    await assert.rejects(s.refine(),/PRIOR_EVIDENCE/);
    writeFileSync(path,raw);
  }
  assert.equal(s.texts.length,15);
  assert.equal(s.slots.length,6);
});
test('refine enforces both reserves and stops on the first block without replay',async t=>{
  for(const low of [{model:17},{moderation:37}]){
    const s=await interrupted(t);Object.assign(s.remaining,low);
    assert.equal((await s.refine()).failure.code,'BUDGET_SHORTFALL');
    assert.equal(s.slots.length,6);
  }
  const s=await interrupted(t,{block47:true}),r=await s.refine();
  assert.equal(r.completed,0);
  assert.equal(r.failure.slot,47);
  assert.equal(s.texts.length,16);
  assert.equal(existsSync(join(s.root,'dialogue-refine','pairs')),false);
  await assert.rejects(s.refine(),/EEXIST/);
});
test('preserve blocked evidence, execute only two fresh roles, compare them once in both orders',async t=>{
  const s=await fixture(t);
  const snapshot=()=>['base/metrics','base/samples','candidate/metrics','candidate/samples'].map(f=>s.read(f+'.json'));
  const saved=snapshot();
  const result=await s.run();
  assert.equal(result.failure,null,JSON.stringify(result.failure));
  assert.equal(result.completed,2);
  assert.equal(result.excluded[0].slot,44);
  assert.equal(result.excluded[0].delivered,false);
  assert.deepEqual(result.meter_delta,{model:6,moderation:12});
  assert.deepEqual(s.slots,[41,42,43,44,45,46]);
  assert.equal(s.texts.length,16);
  assert.deepEqual(s.texts.slice(10),s.texts.slice(3,9));
  assert.deepEqual(s.remaining,{model:21,moderation:45});
  for(const item of result.cases){
    assert.ok(item.checks.some(x=>x.key==='carry_prefix'&&x.ok));
    assert.ok(item.checks.some(x=>x.key==='formal_saved'&&x.ok));
    assert.equal(item.steps.length,3);
    assert.ok(item.steps.every(x=>x.ok&&Number.isInteger(x.ms)));
  }
  const key=JSON.parse(s.read('remaining/pairs/key.json'));
  assert.deepEqual(key.map(k=>k.role).sort(),['su-he','xu-ning']);
  for(const name of ['review','reverse']){
    const file=s.read('remaining/pairs/'+name+'.txt');
    assert.doesNotMatch(file,/周叙|candidate|baseline|base|slot|acct_dev_alice|[0-9a-f]{32,}/i);
    assert.equal(file.match(/甲正式/g).length,2);
    assert.equal(file.match(/乙正式/g).length,2);
    for(const row of key){
      const section=file.split('样本 '+row.id+'\n')[1].split('样本 ')[0];
      assert.equal(section.indexOf('乙正式')<section.indexOf('甲正式'),row[name]==='A');
      assert.notEqual(row.review,row.reverse);
    }
  }
  await assert.rejects(s.run(),/EEXIST/);
  assert.deepEqual(snapshot(),saved);
  assert.equal(s.texts.length,16);
});
test('reject changed baseline, changed disposition, contaminated future slot, changed hash before session',async t=>{
  const s=await fixture(t);
  for(const [name,alter] of [
    ['base/metrics',m=>m.protocol='changed'],
    ['base/samples',m=>m[1].replies[0]='改写'],
    ['candidate/metrics',m=>m.protocol='changed'],
    ['candidate/metrics',m=>m.failure.code='UNKNOWN'],
    ['candidate/metrics',m=>m.cases[1].checks.push({key:'opening',ok:true})],
    ['candidate/metrics',m=>m.cases[2].steps.push({name:'trial1',ok:true})],
    ['candidate/samples',m=>m[0].replies.push('改写')]
  ]){
    const path=join(s.root,'dialogue-'+name+'.json');
    const raw=readFileSync(path,'utf8'),data=JSON.parse(raw);
    alter(data);writeFileSync(path,JSON.stringify(data));
    await assert.rejects(s.run(),/PRIOR_EVIDENCE/);
    writeFileSync(path,raw);
  }
  assert.equal(s.texts.length,10);
  assert.equal(existsSync(join(s.root,'dialogue-remaining')),false);
});
test('reserve both lanes upfront even with an otherwise valid interruption',async t=>{
  for(const low of [{model:20},{moderation:43}]){
    const s=await fixture(t);Object.assign(s.remaining,low);
    assert.equal((await s.run()).failure.code,'BUDGET_SHORTFALL');
    assert.equal(s.slots.length,4);
  }
});
test('a second block, failed delivery, leaked field or extra charge stops without replay or pairs',async t=>{
  for(const options of [{block45:true},{unknown:true},{leak:true},{extra:true}]){
    const s=await fixture(t,options),result=await s.run();
    assert.equal(result.failure.slot,45);
    if(options.block45)assert.equal(result.failure.code,'OP_BLOCKED_POLICY_BLOCKED');
    assert.equal(result.completed,0);
    assert.equal(s.texts.length,11);
    assert.equal(existsSync(join(s.root,'dialogue-remaining','pairs')),false);
    assert.doesNotMatch(s.read('remaining/metrics.json')+s.read('remaining/samples.json'),/example.invalid|private detail/);
    await assert.rejects(s.run(),/EEXIST/);
  }
});
