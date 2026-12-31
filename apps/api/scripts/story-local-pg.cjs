'use strict';
// Disposable, loopback PGlite only. Do not accept a DB URL or load an env file.
const {resolve}=require('node:path');
const assert=require('node:assert/strict');
const {randomUUID:uuid}=require('node:crypto');
const {startEmailDatabase}=require('../test/helpers/email-database');
const {PostgresStore}=require('../src/persistence/postgres-store');
const {createApp}=require('../src/app');

async function run(){
  const cleanup=[];
  process.env.QIYU_ANALYTICS_PGLITE_MODULE=resolve(__dirname,'../../../output/memory-v31-release-6cf69a0e/test-runtime/node_modules/@electric-sql/pglite');
  try{
    const pool=await startEmailDatabase({after:fn=>cleanup.unshift(fn)},{baseline:'all'});
    const store=new PostgresStore({pool});
    const app=createApp({store,storyV2:{}});
    const {emailInteractionPolicy}=require('../src/production/email-interaction-server');
    assert.equal(emailInteractionPolicy({method:'POST',pathname:'/api/v1/story-runs'}),false);
    const aid=store.resolveAccountId('acct_dev_alice');
    const email=createApp({store,publicRequestPolicy:input=>emailInteractionPolicy(input)||
        (input.pathname.startsWith('/api/v1/story-runs')&&['GET','POST'].includes(input.method)),
      emailSessionReader:{resolveSession:token=>token==='dev-alice-token'?{account_id:aid}:null},storyV2:{localEmailFixture:true}});
    await new Promise(r=>email.listen(0,'127.0.0.1',r));
    cleanup.unshift(async()=>{await email.storyRuntime.drain();await new Promise(r=>email.close(r))});
    await new Promise(r=>app.listen(0,'127.0.0.1',r));
    cleanup.unshift(async()=>{await app.storyRuntime.drain();await new Promise(r=>app.close(r))});
    const req=async(path,body,as='alice',expected,via=app)=>{
      const res=await fetch('http://127.0.0.1:'+via.address().port+'/api/v1'+path,{method:body?'POST':'GET',
        headers:{authorization:'Bearer dev-'+as+'-token','idempotency-key':body?.client_action_id||uuid(),'content-type':'application/json'},body:body?JSON.stringify(body):undefined});
      const data=await res.json();
      assert(expected?res.status===expected:res.ok,path+' '+res.status+' '+data.error?.code);
      return data;
    };
    for(const as of ['alice','bob']){
      const [n]=(await req('/required-notices',null,as)).notices;
      await req('/required-notices/'+n.notice_id+'/displayed',{notice_version:n.notice_version},as);
      await req('/age/declarations',{date_of_birth:'1990-01-01',confirmed_18_plus:true},as);
    }
    const {character}=await req('/characters',{name:'合成角色'});
    const char=character.character_id,base='/story-runs';
    const cat=await req(base+'/catalog?character_id='+char);
    const consent=await req(base+'/grants',{notice_version:cat.notice_version,expected_revision:0,decision:'ACCEPT'});
    let r=await req(base,{character_id:char,content_id:'ticket',content_version:1,player_role:'读者',play_mode:'GUIDED',grant_revision:consent.revision});
    const url=base+'/'+r.run_id;
    await req(url,null,'bob',404);
    r=await req(url+'/turns',{expected_version:r.version,client_action_id:uuid(),kind:'CHOOSE',option_ref:'look',generation_ceiling:0});
    const c=await req(url+'/turns',{expected_version:r.version,client_action_id:uuid(),kind:'SAY',text:'今天的天气真好',generation_ceiling:1});
    await app.storyRuntime.drain();
    assert.equal((await req(url+'/commands/'+c.command_id)).status,'SUCCEEDED');
    r=await req(url);
    assert.equal(r.stage,2);assert(r.editable_turn);
    r=await req(url+'/journal',{expected_version:r.version,source_ids:[r.lines[0].message_id],text:'读到这里，想起小时候逛书店。'});
    assert.equal((await req(url)).journals.length,1);
    r=await req(url+'/actions',{expected_version:r.version,client_action_id:uuid(),action:'PAUSE'});
    assert.equal((await req(url)).state,'PAUSED');
    const preview=await req(url+'/deletion-impact');
    await req(url+'/deletion',{confirm:true,impact_version:preview.impact_version});
    await req(url,null,'alice',404);
    assert.equal(Number((await pool.query('SELECT count(*) n FROM story_runs')).rows[0].n),0);
    const payload={character_id:char,content_id:'island',content_version:1,player_role:'临时值守员',play_mode:'FREE',grant_revision:consent.revision};
    await req(base,payload,'bob',401,email);
    await req(base,payload,'alice',403,email);
    await pool.query("INSERT INTO companion_feature_access VALUES($1,'text','bailian-tencent-v1',true,now())",[aid]);
    const next=await req(base,payload,'alice',201,email);
    await pool.query("UPDATE companion_feature_access SET enabled=false WHERE account_id=$1 AND feature='text'",[aid]);
    await req(base+'/'+next.run_id+'/turns',{kind:'ADVANCE',expected_version:next.version,client_action_id:uuid(),generation_ceiling:0},'alice',403,email);
    console.log('PASS synthetic email fixture, text entitlement grant/revocation, production policy closed');
    console.log('PASS PGlite 001-146, account isolation, async reply, readback, manual journal, pause, erasure');
  }finally{for(const fn of cleanup)await fn()}
}
run().catch(e=>{console.error(e.code,e.message?.slice(0,200),e.stack?.split('\n').slice(1,4));process.exitCode=1});
