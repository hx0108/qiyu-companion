'use strict';
// Two isolated in-memory PGlite instances. Snapshot the exact between-dispatch-and-reply state.
const {resolve}=require('node:path');
const {once}=require('node:events');
const {randomUUID}=require('node:crypto');
const assert=require('node:assert/strict');
const {startEmailDatabase,snapshotEmailDatabase}=require('../test/helpers/email-database');
const {PostgresStore}=require('../src/persistence/postgres-store');
const {createApp}=require('../src/app');
const {seed}=require('./story-product-browser');
const cleanup=[],hooks={after:fn=>cleanup.unshift(fn)};
let at=Date.now(),calls=0;
const start=Promise.withResolvers(),finish=Promise.withResolvers();
const channel={market:'cn',live:true,review:async()=>{},generate:async(_,request)=>{
  calls++;start.resolve();await finish.promise;return request.example;
}};
async function open(pool){
  const store=new PostgresStore({pool});
  const app=createApp({store,storyV2:{clock:()=>at,channel}});
  app.listen(0,'127.0.0.1');
  await once(app,'listening');
  const owner=store.resolveAccountId('acct_dev_alice'),origin='http://127.0.0.1:'+app.address().port;
  cleanup.unshift(async()=>{await new Promise(done=>app.close(done));await app.storyRuntime.drain()});
  async function api(path='',body,status=200){
    const response=await fetch(origin+'/api/v1/story-runs'+path,{method:body?'POST':'GET',
      headers:{authorization:'Bearer dev-alice-token','content-type':'application/json','idempotency-key':body?.client_action_id||randomUUID()},
      body:body?JSON.stringify(body):undefined});
    assert.equal(response.status,status,path);
    return response.json();
  }
  return {app,owner,origin,api};
}
async function run(){
  process.env.QIYU_ANALYTICS_PGLITE_MODULE=resolve(__dirname,'../../../output/memory-v31-release-6cf69a0e/test-runtime/node_modules/@electric-sql/pglite');
  const pool=await startEmailDatabase(hooks,{baseline:'all'});
  const first=await open(pool);
  const {character_id}=await seed(first.origin);
  const grant=await first.api('/grants');
  await first.api('/grants',{decision:'ACCEPT',notice_version:grant.notice_version,expected_revision:0});
  const r=await first.api('',{character_id,content_id:'ticket',player_role:'读者',play_mode:'FREE',content_version:1,grant_revision:1},201);
  const path='/'+r.run_id;
  const j=await first.api(path+'/journal',{expected_version:1,text:'恢复实验中保存的合成手记',source_ids:[r.lines[0].message_id]});
  const body={kind:'SAY',generation_ceiling:1,expected_version:j.version,client_action_id:randomUUID(),text:'这场雨还会再下一会儿吗？'};
  const c=await first.api(path+'/turns',body,202);
  await start.promise;
  const snap=await snapshotEmailDatabase(pool);
  const restored=await snap(hooks);
  const second=await open(restored);
  async function checkQuota(db,rounds,tokens){
    const rows=(await db.query('select chat_rounds,reserved_input_tokens from daily_chat_usage where account_id=$1',[first.owner])).rows;
    assert.equal(rows.length,1);assert.equal(Number(rows[0].chat_rounds),rounds);assert.equal(Number(rows[0].reserved_input_tokens),tokens);
  }
  await checkQuota(restored,1,3200);
  await second.app.storyRuntime.recover(second.owner);
  await second.app.storyRuntime.recover(second.owner);
  await checkQuota(restored,0,0);
  const receipt=await second.api(path+'/commands/'+c.command_id);
  assert.equal(receipt.status,'CANCELLED');assert.equal(receipt.billing,'UNKNOWN');
  assert.equal(receipt.error_code,'PROCESS_INTERRUPTED');
  assert.equal((await second.api(path+'/turns',body,202)).status,'CANCELLED');
  assert.equal((await second.api(path)).lines.length,r.lines.length);
  assert.equal(calls,1);
  const cmd=(await restored.query('select receipt from story_commands')).rows[0].receipt;
  assert(!JSON.stringify(cmd).includes(body.text));assert(!JSON.stringify(cmd).includes(body.client_action_id));
  console.log('PASS restore interrupted model call, no redispatch, 1 hold released once, supplier remains unknown');
  finish.resolve();await first.app.storyRuntime.drain();
  assert.equal((await first.api(path+'/commands/'+c.command_id)).status,'SUCCEEDED');
  assert.equal((await second.api(path+'/commands/'+c.command_id)).status,'CANCELLED');
  at+=91*86400000;
  await second.app.storyRuntime.sweep(second.owner);
  const counted=async sql=>Number((await restored.query('select count(*) as n from '+sql)).rows[0].n);
  assert.equal(await counted('story_runs'),0);
  assert.equal(await counted("companion_activity_messages where length(payload_json->>'text')>0"),0);
  assert.equal(await counted("companion_journal_entries where state<>'DELETED'"),0);
  assert.equal(await counted('companion_journal_sources'),0);
  await second.api(path+'/export',undefined,404);
  await second.api(path,undefined,404);
  assert.equal(calls,1);
  console.log('PASS isolated cleanup after expiry without page visit, no reply, note, source or export left');
}
run().catch(e=>{console.error(e.code||e.name,e.message.slice(0,140),e.stack?.split('\n').slice(1,3));process.exitCode=1})
  .finally(async()=>{finish.resolve();for(const close of cleanup)await close()});
