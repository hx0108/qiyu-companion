'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { runInNewContext } = require('node:vm');

const entry = readFileSync(resolve(__dirname, '../../../deploy/email-pilot/open-business.js'), 'utf8');
const good = {role_ready:true,migration_ready:true,tables_ready:true,policies_ready:true,
  functions_ready:true,triggers_ready:true,constraints_ready:true};
const rollout = { QIYU_MEMORY_V41_MODE:'rollout' };

// Run the actual domestic entrypoint with a closed module map. No real
// provider, URL, listener, database, environment or process exit is available.
async function boot(mode,rows=[good],overrides={}) {
  const actions=[];
  const client={
    async query(sql) {
      if (sql.includes('app.email_business_role_ready')) return {rows:[{ready:true}]};
      if (sql.includes('145_memory_v41.sql')) {
        actions.push('check');
        return {rows};
      }
      actions.push(sql);
      return {rows:[]};
    },
    release() { actions.push('release'); }
  };
  const modules={
    pg:{Pool:class { async connect() { return client; } }},
    './src/app':{createApp:()=>({listen:()=>actions.push('listen')})},
    './src/persistence/postgres-store':{PostgresStore:class {}},
    './src/production/email-session-reader':{createEmailSessionReader:async()=>({})},
    './src/providers/email-reply-providers':{emailReplyProviders:()=>({replyGenerator(){},streamingReplyGenerator(){}})},
    './src/role-creation/config':{emailRoleCreation:()=>({}),requireEmailRoleSchema:async()=>{}},
    './src/providers/tencent-moderation-adapter':{createTencentTextModeratorFromEnvironment:()=>()=>{}},
    './src/providers/volcengine-realtime-adapter':{createVolcengineRealtimeAdapterFromEnvironment:()=>({})},
    './src/domain/call-session':{}
  };
  function api(name) {
    if (name==='./src/production/email-memory-v41-readiness') return require('../src/production/email-memory-v41-readiness');
    if (name==='./src/domain/memory-v41-scope') return require('../src/domain/memory-v41-scope');
    assert.ok(Object.hasOwn(modules,name),name);
    return modules[name];
  }
  const env=new Proxy({NODE_ENV:'production',QIYU_MEMORY_V41_MODE:mode,QIYU_MEMORY_V41_STAGE:'internal',
    QIYU_MEMORY_V41_POLICY_VERSION:'policy-test',QIYU_MEMORY_V41_ACCOUNTS:'fixture',
    QIYU_MEMORY_V41_WRITE_CATEGORIES:'',QIYU_MEMORY_V41_FEATURES:'',...overrides},
    {get:(target,key)=>Object.hasOwn(target,key)?target[key]:'fixture'});
  await runInNewContext(entry,{
    URL:class {},
    require:name=>{
      if (name==='node:module') return {createRequire:()=>api};
      assert.equal(name,'./companion-policy');
      return {companionPolicy:()=>false};
    },
    console:{error:(_,code)=>actions.push(code)},
    process:{env,once(){},exit:code=>actions.push('exit-'+code)}
  });
  return actions;
}

test('email rollout cannot listen on a 144 database or a partially installed 145',async()=>{
  for(const rows of [[{...good,migration_ready:false}],[{...good,triggers_ready:false}],[]]){
    const events=await boot('rollout',rows);
    assert.equal(events.includes('listen'),false);
    assert.deepEqual(events.slice(0,5),['BEGIN READ ONLY','SET LOCAL ROLE qiyu_app','check','ROLLBACK','release']);
    assert.equal(events.at(-1),'exit-1');
  }
});

test('email production rejects isolated and misspelled modes while the unconfigured legacy server stays available',async()=>{
  for (const mode of ['isolated','rollot','ROLLOUT',' rollout ']){
    const events=await boot(mode);
    assert.ok(events.includes('MEMORY_V41_MODE_INVALID'));
    assert.equal(events.includes('listen'),false);
  }
  for (const mode of [undefined,'','off']){
    assert.deepEqual(await boot(mode),['BEGIN READ ONLY','SET LOCAL ROLE qiyu_app','ROLLBACK','release','listen']);
  }
});

test('email rollout checks the migration once as qiyu_app, releases the connection and only then listens',async()=>{
  assert.deepEqual(await boot('rollout'),['BEGIN READ ONLY','SET LOCAL ROLE qiyu_app','check','ROLLBACK','release','listen']);
});

test('invalid rollout policy stops email boot before provider and database setup',async()=>{
  for(const overrides of [{QIYU_MEMORY_V41_POLICY_VERSION:''},{QIYU_MEMORY_V41_STAGE:'all'},
    {QIYU_MEMORY_V41_ACCOUNTS:''},{QIYU_MEMORY_V41_WRITE_CATEGORIES:'Q8,Q8'},
    {QIYU_MEMORY_V41_FEATURES:'UNKNOWN'}]){
    assert.deepEqual(await boot('rollout',[good],overrides),['MEMORY_V41_POLICY_INVALID','exit-1']);
  }
});

test('every missing, false or ambiguous compatibility proof fails closed without logging database detail',async()=>{
  const {requireEmailMemoryV41}=require('../src/production/email-memory-v41-readiness');
  for(const field of Object.keys(good)){
    for(const value of [false,undefined,null,1,'true']){
      const client={query:async()=>({rows:[{...good,[field]:value}]})};
      await assert.rejects(requireEmailMemoryV41(client,rollout),{code:'MEMORY_V41_'+field.toUpperCase().replace('_READY','_UNAVAILABLE')});
    }
  }
  for(const rows of [null,[],[good,good]]) {
    await assert.rejects(requireEmailMemoryV41({query:async()=>({rows})},rollout),{code:'MEMORY_V41_SCHEMA_UNAVAILABLE'});
  }
  const fail={query:async()=>{throw Error('synthetic-sensitive-query-detail');}};
  await assert.rejects(requireEmailMemoryV41(fail,rollout),error=>
    error.code==='MEMORY_V41_SCHEMA_UNAVAILABLE' && !error.message.includes('synthetic-sensitive-query-detail'));
});
