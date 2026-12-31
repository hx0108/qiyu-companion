'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {readFileSync,mkdtempSync,rmSync}=require('node:fs');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const {createServer}=require('node:http');
const {createApp}=require('../../src/app');
const {DevelopmentStore}=require('../../src/domain/store');
const {runStage}=require('./stage');
const {score,render}=require('./stage-score');
const {runInNewContext}=require('node:vm');

// Exercise the actual offline form script without saving any reviewer votes.
async function exportRatings(html,tamper=()=>{}){
  const form={},articles=[...html.matchAll(/<article data-key="([^"]+)">([\s\S]+?)<\/article>/g)].map(([,key,body],i)=>{
    const selects=[...body.matchAll(/<select required name="([^"]+)"/g)].map(([,name],j)=>({name,value:String((i+j)%3)}));
    return {dataset:{key},querySelectorAll:()=>selects};
  });
  tamper(articles);
  let download,alerted=false;
  const document={querySelector:()=>form,querySelectorAll:()=>articles,createElement:()=>({click(){download=this.href;}})};
  runInNewContext(html.match(/<script>([\s\S]+?)<\/script>/)[1],
    {document,Blob,URL:{createObjectURL:blob=>blob},alert:()=>{alerted=true;},setTimeout:()=>{}});
  form.onsubmit({preventDefault(){}});
  return {articles,alerted,ratings:download&&JSON.parse(await download.text())};
}

test('export retains four votes for every anonymous sample and rejects duplicate or incomplete ballots',async()=>{
  const ids=Array.from({length:3},()=>randomUUID());
  const html=render(ids.map(id=>({id,profile:{name:'甲'},request:'仅编号属性允许 '+id})));
  assert.doesNotMatch(html,/仅编号属性允许 [a-f0-9]/);
  const {ratings,articles}=await exportRatings(html);
  assert.deepEqual(Object.keys(ratings).sort(),ids.slice().sort());
  articles.forEach(({dataset:{key},querySelectorAll},i)=>{
    assert.deepEqual(querySelectorAll().map(s=>s.name),[0,1,2,3].map(j=>key+'-'+j));
    assert.deepEqual(ratings[key],[0,1,2,3].map(j=>(i+j)%3));
  });
  for(const edit of [a=>a.pop(),a=>a[1].dataset.key=a[0].dataset.key,
    a=>a[0].dataset.key=randomUUID(),a=>a[0].querySelectorAll()[0].value='']){
    const broken=await exportRatings(html,edit);
    assert.equal(broken.alerted,true);
    assert.equal(broken.ratings,undefined);
  }
});
test('renderer rejects invalid or repeated identifiers before creating the HTML',()=>{
  const id=randomUUID();
  for(const bad of [id,'abc','"><img src=x>',id.slice(0,14)+'1'+id.slice(15),null]){
    assert.throws(()=>render([{id,profile:{}},{id:bad,profile:{}}]),/INVALID_REVIEW_ID/);
  }
});

function settings(t,extra={}){
  const dir=mkdtempSync(join(tmpdir(),'qiyu-stage-eval-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return {mode:'test',startSlot:89,outputDir:join(dir,'evidence'),limits:{model:25,moderation:60},...extra};
}
async function server(t,{leak,unknown}={}){
  const remaining={model:25,moderation:60},byToken=new Map(),slots=[];
  const patch=data=>({schema:'role-patch.v1',changes:Object.entries(data).map(([field,value])=>({field,value,op:'set'})),unresolved:[]});
  function fixture(slot){
    const store=new DevelopmentStore();
    const grants=new Map();
    store.client={async query(sql,[,feature,notice_version,enabled]=[]){
      if(sql.includes('companion_feature_access')){
        if(sql.startsWith('INSERT')) grants.set(feature,{feature,notice_version,enabled});
        const rows=[...grants.values()];
        return {rows,rowCount:rows.length};
      }
      if(sql.includes('reserve_role_call'))return {rows:[{accepted:true}]};
      if(sql.includes('role_creation_events'))return {rowCount:0};
      throw Error('Unexpected synthetic query');
    }};
    const generate=async({system,text})=>{
      remaining.model--;
      if(unknown)throw Error('synthetic delivery unknown');
      let data;
      if(system.includes('reply-preview.v1')) data={schema:'reply-preview.v1',lines:[leak?'霜羽相框':'先歇一会儿吧。']};
      else if(Object.keys(JSON.parse(text).fields).length) data=patch({opening:'好久不见。',personality:'幽默',expression_style:'语气自然'});
      else data=patch({name:'小舒',age_years:30,gender:'female',occupation:'旅行摄影师',relationship_to_user:'刚刚认识',opening:'今天拍到了夕阳。'});
      return {text:JSON.stringify(data)};
    };
    const moderate=async()=>{remaining.moderation--;return {decision:'PASS'}};
    return createApp({store,publicProfile:'email-companion',emailSessionReader:{resolveSession:()=>({account_id:'acct_dev_alice',has_trial_access:false})},
      publicRequestPolicy:()=>true,summaryEnabled:false,textModerator:moderate,
      roleCreation:{enabled:true,demo:true,hourlyLimit:100,dailyLimit:500,maxExternalCalls:100,generate,moderate},
      replyGenerator:async()=>{remaining.model--;return {provider:'synthetic',model_version:'offline',ai_generated:true,reply_text:'愿意继续听你说。'}}
    });
  }
  const server=createServer(async(req,res)=>{
    const end=data=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data))};
    const base='http://127.0.0.1:'+server.address().port;
    if(req.url==='/__stage/status')return end({mode:'test',remaining,available:true});
    if(req.url==='/__stage/session'){
      assert.equal(req.headers.origin,base);
      assert.equal(req.headers['x-qiyu-stage'],'web');
      let json='';for await(const part of req)json+=part;
      const {slot}=JSON.parse(json);slots.push(slot);
      const token=randomUUID();byToken.set('Bearer '+token,fixture(slot));
      return end({access_token:token,refresh_token:'must-not-appear',expires_at:Date.now()+60_000});
    }
    assert.ok(req.url.startsWith('/api/email-pilot/app/api/v1/'));
    req.url=req.url.slice('/api/email-pilot/app'.length);
    byToken.get(req.headers.authorization).emit('request',req,res);
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>server.close());
  return {baseUrl:'http://127.0.0.1:'+server.address().port,slots,remaining};
}
test('refuses non-loopback targets, invalid test slots, mode mismatch and insufficient budgets before login',async t=>{
  const s=await server(t);
  for(const extra of [{baseUrl:'https://qiyu.qualisense.top'},{startSlot:12},{startSlot:99},{startSlot:13},
    {mode:'live',startSlot:13},{mode:'live',startSlot:77},{limits:{model:2,moderation:5}},
    {paths:['official'],limits:{model:7,moderation:20}}]){
    await assert.rejects(runStage(settings(t,{baseUrl:s.baseUrl,...extra})));
  }
  assert.deepEqual(s.slots,[]);
});
test('three independent synthetic HTTP journeys store blind cards, no account data, no human verdict or automatic retries',async t=>{
  const s=await server(t),args=settings(t,{baseUrl:s.baseUrl});
  const report=await runStage(args);
  assert.equal(report.failure,null,JSON.stringify(report));
  assert.equal(report.completed,3);
  assert.deepEqual(s.slots,[89,90,91]);
  assert.equal(report.release_decision,null);
  const html=readFileSync(join(args.outputDir,'review.html'),'utf8');
  const evidence=readFileSync(join(args.outputDir,'metrics.json'),'utf8');
  const {ratings}=await exportRatings(html);
  assert.deepEqual(Object.keys(ratings).sort(),JSON.parse(evidence).cases.map(c=>c.id).sort());
  assert.doesNotMatch(html+evidence,/Bearer |must-not-appear|1990-01-01|acct_dev_|access_token|refresh_token/);
  assert.doesNotMatch(html,/offline|model_version|provider|http:\/\//);
  await assert.rejects(runStage(args));
  assert.deepEqual(s.slots,[89,90,91]);
});
test('one path and a separate slot are supported, unknown delivery or cross-sample output stops the batch',async t=>{
  for(const [fixture,expected] of [[{},1],[{leak:true},0],[{unknown:true},0]]){
    const s=await server(t,fixture);
    const r=await runStage(settings(t,{baseUrl:s.baseUrl,paths:['official'],startSlot:98}));
    assert.equal(r.completed,expected,JSON.stringify(r));
    assert.deepEqual(s.slots,[98]);
    if(!expected)assert.ok(r.failure);
    if(fixture.unknown)assert.equal(s.remaining.model,24);
  }
});
test('blind scoring never supplies a missing judgement, and disagreement requires arbitration',()=>{
  const meta={cases:[{id:'a',path:'official',completed:true}]};
  const votes=scores=>({a:scores});
  const yes=votes([2,2,2,1]),no=votes([1,2,2,2]);
  assert.equal(score(meta,yes,{}).missing,1);
  assert.equal(score(meta,yes,no).disputed,1);
  assert.equal(score(meta,yes,no,no).qualified,0);
  assert.equal(score(meta,yes,no,yes).qualified,1);
  assert.equal(score(meta,yes,yes).release_decision,null);
  assert.throws(()=>score(meta,votes([2,2,2,3]),yes));
});
