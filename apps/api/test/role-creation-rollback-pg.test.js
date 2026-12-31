'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFileSync, readdirSync } = require('node:fs');
const { createRequire } = require('node:module');
const { join, resolve } = require('node:path');
const vm = require('node:vm');
const { startEmailDatabase } = require('./helpers/email-database');
const { PostgresStore } = require('../src/persistence/postgres-store');
const { createApp } = require('../src/app');
const { emailRoleCreation, requireEmailRoleSchema } = require('../src/role-creation/config');
const { emailReplyProviders } = require('../src/providers/email-reply-providers');

const version='bailian-kimi-tencent-v2';
const startup=resolve(__dirname,'../../../deploy/email-pilot/open-business.js');
const servers = { module:{exports:{}},require(name){
  assert.equal(name,'node:module');
  return {createRequire:()=>createRequire(resolve(__dirname,'../package.json'))};
}};
vm.runInNewContext(readFileSync(join(startup,'../companion-policy.js'),'utf8'),servers);

test('missing PG projection or an unknown stored model cannot be treated as legacy',async()=>{
  const {chatPolicy}=require('../src/role-creation/chat-policy');
  const state={client:{query:async()=>assert.fail('no external dependency expected')}};
  const dispatch=()=>chatPolicy(state,{account_id:'test'},{character_id:'m'},0,{readExisting:true});
  await assert.rejects(dispatch(),{code:'DEPENDENCY_UNAVAILABLE'});
  state.roleCreation={presentations:new Map()};
  assert.deepEqual(await dispatch(),{strict:false,kimi:false});
  state.roleCreation.presentations.set('m',{account_id:'test',origin:'official',dialogue_model:'invalid'});
  await assert.rejects(dispatch(),{code:'DEPENDENCY_UNAVAILABLE'});
});

test('email boot checks role configuration against the restricted database before listening',async()=>{
  const client=present=>({query:async()=>({rows:[{bindings:present,drafts:present}]})});
  const disabled=emailRoleCreation({},null);
  const fallback=emailRoleCreation({QIYU_ROLE_CREATION_READ_EXISTING:'enabled'},null);
  const active={enabled:true,readExisting:true};
  assert.equal(disabled,null);
  await requireEmailRoleSchema(client(false),disabled);
  for (const config of [fallback,active]){
    await assert.rejects(requireEmailRoleSchema(client(false),config),{code:'ROLE_SCHEMA_REQUIRED'});
    await requireEmailRoleSchema(client(true),config);
  }
  await assert.rejects(requireEmailRoleSchema(client(true),disabled),{code:'ROLE_READ_EXISTING_REQUIRED'});
  await assert.rejects(requireEmailRoleSchema(client(true),{}),{code:'ROLE_READ_EXISTING_REQUIRED'});
  for (const row of [{bindings:true,drafts:false},{bindings:false,drafts:true},{}]) {
    await assert.rejects(requireEmailRoleSchema({query:async()=>({rows:[row]})},disabled),{code:'ROLE_SCHEMA_INCOMPLETE'});
  }
  const source=readFileSync(startup,'utf8');
  assert.match(source,/SET LOCAL ROLE qiyu_app[\s\S]*await requireEmailRoleSchema\(client,roleCreation\)[\s\S]*ROLLBACK[\s\S]*server\.listen/);
});

test('actual email entry denies an unsafe launch before listen and always releases its readiness connection',async()=>{
  const source=readFileSync(startup,'utf8');
  for(const [installed,readExisting,expected] of [
    [false,false,'listening'],[true,false,'ROLE_READ_EXISTING_REQUIRED'],
    [false,true,'ROLE_SCHEMA_REQUIRED'],[true,true,'listening']
  ]){
    const events=[];
    const fixture={async query(sql){
      if(sql.includes('email_business_role_ready'))return {rows:[{ready:true}]};
      if(sql.includes('pg_catalog.to_regclass')){
        events.push('schema');
        return {rows:[{bindings:installed,drafts:installed}]};
      }
      events.push(sql);
    },release(){events.push('release');}};
    const modules={
      pg:{Pool:class {async connect(){return fixture;}}},
      './src/app':{createApp:()=>({listen(){events.push('listening');}})},
      './src/production/email-session-reader':{createEmailSessionReader:async()=>({})},
      './src/providers/tencent-moderation-adapter':{createTencentTextModeratorFromEnvironment:()=>assert.fail},
      './src/providers/volcengine-realtime-adapter':{createVolcengineRealtimeAdapterFromEnvironment:()=>({})},
      './src/providers/email-reply-providers':{emailReplyProviders:()=>({replyGenerator:assert.fail,streamingReplyGenerator:{}})}
    };
    const env={QIYU_BUSINESS_DATABASE_URL:'postgres://localhost/fixture',QIYU_EMAIL_READER_DATABASE_URL:'postgres://localhost/fixture',
      QWEN_API_KEY:'test',VOLCENGINE_REALTIME_API_KEY:'test',TENCENT_SECRET_ID:'test',TENCENT_SECRET_KEY:'test',
      TENCENT_TEXT_MODERATION_BIZ_TYPE:'test',QIYU_ROLE_CREATION_READ_EXISTING:readExisting?'enabled':'disabled'};
    const local=createRequire(resolve(__dirname,'../package.json'));
    let exit;
    await vm.runInNewContext(source,{URL,process:{env,once(){},exit(code){exit=code;}},
      console:{error(_message,code){events.push(code);}},
      require(key){
        if(key==='./companion-policy')return servers.module.exports;
        assert.equal(key,'node:module');
        return {createRequire:()=>name=>modules[name]||local(name)};
      }});
    assert.equal(exit,expected==='listening'?undefined:1);
    assert.deepEqual(events,['BEGIN READ ONLY','SET LOCAL ROLE qiyu_app','schema','ROLLBACK','release',expected]);
  }
});

test('143 to 144: old service and restarted email servers never dispatch a Kimi character to Qwen',{
  skip:!process.env.QIYU_ANALYTICS_PGLITE_MODULE&&'Requires isolated PGlite runtime',timeout:150000
},async t=>{
  const pool=await startEmailDatabase(t,{baseline:'079-analytics'});
  const dir=resolve(__dirname,'../../../infra/postgres/migrations');
  const migrations=readdirSync(dir).filter(n=>n.endsWith('.sql')).sort();
  const migrate=n=>pool.query(readFileSync(join(dir,n),'utf8'));
  for (const file of migrations){
    const n=Number(file.slice(0,3));
    if(n>=80&&n<=111||n>=129&&n<=143)await migrate(file);
  }
  assert.equal((await pool.query('SELECT 1 FROM schema_migrations')).rowCount,143);
  const sent=[];
  const clients=[];
  const post=async(_url,request)=>{
    sent.push(JSON.parse(request.body).model);
    return new Response('',{status:503});
  };
  const moderator=async()=>({decision:'PASS'});
  async function start(roleCreation){
    const store=new PostgresStore({pool});
    const reader={resolveSession:token=>({account_id:store.resolveAccountId('acct_dev_'+token),has_trial_access:false})};
    const providers=emailReplyProviders({QWEN_API_KEY:'synthetic'},roleCreation,{fetchImpl:post});
    const server=createApp({store,roleCreation,...providers,summaryEnabled:false,textModerator:moderator,
      emailSessionReader:reader,publicProfile:'email-companion',publicRequestPolicy:servers.module.exports.companionPolicy,mediaStore:{},imageStore:{}});
    await new Promise(done=>server.listen(0,'127.0.0.1',done));
    clients.push(server);
    const base='http://127.0.0.1:'+server.address().port;
    return async(path,body,status=200,as='alice',method=body===undefined?'GET':'POST')=>{
      const stream=path.startsWith('/api/v1/conversation-streams/');
      const res=await fetch(base+(stream?'':'/api/v1')+path,{method,headers:{'content-type':'application/json',
        authorization:'Bearer '+as,'idempotency-key':randomUUID()},body:JSON.stringify(body)});
      if(stream&&res.status===200)return res.text();
      const data=await res.json();
      if(status!==undefined&&status!==null)assert.equal(res.status,status,path+' '+res.status+' '+(data.error?.code||''));
      return {...data,http:res.status};
    };
  }
  t.after(async()=>{for(const server of clients)await new Promise(done=>server.close(done));});
  async function onboard(api,name){
    const notice=(await api('/home-bootstrap',undefined,200,name)).notices[0];
    await api('/required-notices/'+notice.notice_id+'/displayed',{notice_version:notice.notice_version},200,name);
    await api('/age/declarations',{adult:true},200,name);
  }
  const off=emailRoleCreation({},null);
  const fallback=emailRoleCreation({QIYU_ROLE_CREATION_READ_EXISTING:'enabled'},null);
  const active={enabled:true,readExisting:true,dialogueModel:'kimi-k3',demo:true,ocImport:false};
  async function boot(config){
    const c=await pool.connect();
    try{
      await c.query('BEGIN READ ONLY');
      await c.query('SET LOCAL ROLE qiyu_app');
      await requireEmailRoleSchema(c,config);
    }finally{await c.query('ROLLBACK');c.release();}
  }
  const old=await start(off);
  const probes=[];
  const query=pool.query.bind(pool);
  t.mock.method(pool,'query',function(sql,...args){
    if(typeof sql!=='string'||!sql.includes('pg_catalog.to_regclass'))return query(sql,...args);
    const start=performance.now();
    return query(sql,...args).then(res=>{probes.push(performance.now()-start);return res;});
  });
  await onboard(old,'bob');
  await old('/privacy/companion-features',{feature:'text',version:'bailian-tencent-v1',enabled:true},200,'bob');
  const {character}=await old('/characters',{name:'合成旧角色'},201,'bob');
  const {conversation}=await old('/conversations',{character_id:character.character_id},201,'bob');
  const oldChat='/conversations/'+conversation.conversation_id+'/messages';
  const text={content:{text:'合成角色，早。'}};
  async function expectOldQwen(api){
    sent.length=0;
    await api(oldChat,text,null,'bob');
    assert.ok(sent.length>0&&sent.every(model=>model==='qwen3.8-flash'));
    sent.length=0;
  }
  await expectOldQwen(old);
  await t.test('143 checks metadata only on affected requests, including a fresh check of each negative',async sub=>{
    const start=probes.length;
    await old('/age/status',undefined,200,'bob');
    assert.equal(probes.length,start);
    for(let i=0;i<7;i++)await old('/home-bootstrap',undefined,200,'bob');
    const ms=probes.slice(start).sort((a,b)=>a-b);
    assert.equal(ms.length,7);
    sub.diagnostic('local 143 probe ms median='+ms[3].toFixed(2)+' max='+ms.at(-1).toFixed(2));
  });
  await t.test('143 allows disabled startup and rejects enabled and read-only before migration',async()=>{
    await boot(off);
    await assert.rejects(boot(active),{code:'ROLE_SCHEMA_REQUIRED'});
    await assert.rejects(boot(fallback),{code:'ROLE_SCHEMA_REQUIRED'});
  });
  await migrate('144_role_creation.sql');
  await t.test('144 rejects startup with both switches off',async()=>{
    await boot(active);
    await boot(fallback);
    await assert.rejects(boot(off),{code:'ROLE_READ_EXISTING_REQUIRED'});
  });
  const api=await start(active);
  await onboard(api,'alice');
  await api('/privacy/companion-features',{feature:'text',version,enabled:true});
  const {template_id,revision}=(await api('/role-catalog')).items[0];
  const spec={origin:'official',template_ref:{template_id,revision}};
  const draft=await api('/role-drafts',spec,201);
  const created=await api('/role-drafts/'+draft.draft_id+'/commit',{
    expected_rev:draft.rev,opening_ref:draft.opening_ref,mode:'direct',declarations:[]
  },201);
  const prefix='/conversations/'+created.conversation_id;
  const path=prefix+'/messages';
  const beforeFirstRead=probes.length;
  await old('/home-bootstrap',undefined,200,'bob');
  await old('/home-bootstrap',undefined,200,'bob');
  assert.equal(probes.length,beforeFirstRead+1,'one positive metadata check per pool');
  assert.equal((await api('/home-bootstrap')).role_presentation.dialogue_model,'kimi-k3');
  await t.test('a Kimi 503 may not retry on the legacy provider',async()=>{
    await api(path,text,null);
    assert.deepEqual(sent,['kimi-k3']);
    sent.length=0;
  });
  for(const [name,client] of [['before migration',old],['both off',await start(off)],['read only',await start(fallback)],
    ['Kimi disabled',await start({...active,dialogueModel:undefined})]]){
    await t.test(name+': sync, stream admission, and previously admitted SSE refuse wrong-provider traffic',async()=>{
      sent.length=0;
      const pending=await api(path,{...text,stream:true},202);
      assert.equal(pending.stream.mode,'live');
      const event=await client(pending.stream.stream_url,undefined,null);
      const sync=await client(path,text,null);
      const stream=await client(path,{...text,stream:true},null);
      assert.deepEqual(sent,[],'wrong provider received a dispatch');
      assert.match(event,/message\.failed/);
      for(const denied of [sync,stream]){
        assert.equal(denied.http,503);
        assert.equal(denied.error.code,'DEPENDENCY_UNAVAILABLE');
      }
      assert.equal((await client('/home-bootstrap')).role_presentation.dialogue_model,'kimi-k3');
      assert.ok((await client(prefix+'/intro')).items.length>0);
      await client('/characters/imports',{source_text:'合成示例'},503);
      await client('/characters',{name:'测试角色',import_id:randomUUID()},503);
      await expectOldQwen(client);
    });
  }
  await t.test('read-only default permits revocation and deletion while creation stays closed',async()=>{
    const read=await start(fallback);
    await old('/role-drafts',spec,503);
    await read('/role-drafts',spec,503);
    const grant=await read('/privacy/companion-features',{feature:'text',version,enabled:false});
    assert.equal(grant.text,false);
    await old(path,text,403);
    const {items}=await old(prefix+'/intro');
    await read(prefix+'/intro/'+items[0].id,{},200,'alice','DELETE');
    assert.equal((await old(prefix+'/intro')).items.length,0);
  });
});
