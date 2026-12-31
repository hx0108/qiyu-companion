'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { resolve } = require('node:path');
const { createRequire } = require('node:module');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const { createApp } = require('../src/app');
const { PostgresStore } = require('../src/persistence/postgres-store');
const { startEmailDatabase } = require('./helpers/email-database');

// Same allowlist shipped in the email container, with the package root mapped to this checkout.
function policy() {
  const filename = resolve(__dirname, '../../../deploy/email-pilot/companion-policy.js');
  const target = { exports:{} };
  vm.runInNewContext(readFileSync(filename, 'utf8'), {
    module:target, require(name) {
      assert.equal(name, 'node:module');
      return {createRequire(root) {
        assert.equal(root, '/app/apps/api/package.json');
        return createRequire(resolve(__dirname, '../package.json'));
      }};
    }
  }, { filename });
  return target.exports.companionPolicy;
}

function flags(t) {
  const keys = ['QIYU_EMAIL_CHARACTER_ARCHIVE','QIYU_THREE_CHARACTERS','QIYU_THREE_CHARACTER_EMAIL_ROLLOUT','QIYU_CHARACTER_LIFECYCLE'];
  const previous = keys.map(key=>process.env[key]);
  t.after(()=>keys.forEach((key,i)=>{
    if (previous[i] === undefined) delete process.env[key];
    else process.env[key]=previous[i];
  }));
  delete process.env.QIYU_EMAIL_CHARACTER_ARCHIVE;
  process.env.QIYU_THREE_CHARACTERS='enabled';
  process.env.QIYU_THREE_CHARACTER_EMAIL_ROLLOUT='enabled';
  delete process.env.QIYU_CHARACTER_LIFECYCLE;
}

test('邮箱归档仅按独立开关暴露确认路径，不允许角色删除或改变旧站开关', t=>{
  flags(t);
  const allow=policy(), id=randomUUID();
  const action=(name,method='POST')=>allow({method,pathname:'/api/v1/characters/'+id+'/'+name});
  process.env.QIYU_CHARACTER_LIFECYCLE='enabled';
  for (const name of ['archive','restore','deletion']) assert.equal(action(name),false);
  delete process.env.QIYU_CHARACTER_LIFECYCLE;
  process.env.QIYU_EMAIL_CHARACTER_ARCHIVE='enabled';
  for (const name of ['archive','restore']) {
    assert.equal(action(name),true);
    for(const method of ['PATCH','GET','DELETE'])assert.equal(action(name,method),false);
  }
  for (const name of ['deletion','restore/extra','archive/']) assert.equal(action(name),false);
});

test('归档不打断通话、未拉取的流式消息或角色调整', async ()=>{
  const { transition }=require('../src/production/email-character-archive');
  const id=randomUUID(), cid=randomUUID(), owner=randomUUID();
  const role={character_id:id,account_id:owner,status:'ACTIVE',version:5,active_slot:1};
  const store={
    characters:new Map([[id,role],['other',{...role,character_id:'other',active_slot:2}]]),
    conversations:new Map([[cid,{character_id:id,account_id:owner}]]),
    roleInFlightCharacters:new Set(),callSessions:new Map()
  };
  const sessions=new Map(), streams=new Map();
  const context={store,realtimeRegistry:{sessions},url:{pathname:'/api/v1/characters/'+id+'/archive'},
    body:{confirm:true,expected_version:5}};
  const attempt=()=>transition(context,owner,3,streams,(status,code)=>Object.assign(new Error(code),{status,code}));
  for (const [registry,entry] of [
    [store.callSessions,{account_id:owner,character_id:id,state:'ACTIVE'}],
    [sessions,{accountId:owner,conversationId:cid,closed:false}],
    [streams,{accountId:owner,mode:'live',conversationId:cid,expiresAt:Date.now()+30000}]
  ]) {
    registry.set('busy',entry);
    await assert.rejects(attempt,{code:'CHARACTER_BUSY',status:409});
    assert.equal(registry.get('busy'),entry);
    registry.clear();
  }
  store.roleCreationAccounts=new Map([[owner,{operations:new Map([['task',{target_ref:id,phase:'RUNNING'}]])}]]);
  await assert.rejects(attempt,{code:'CHARACTER_BUSY',status:409});
  assert.equal(role.version,5);
  assert.equal(role.status,'ACTIVE');
});

test('邮箱归档和恢复在隔离库使用真实路由、账号边界和持久化', {
  skip:!process.env.QIYU_ANALYTICS_PGLITE_MODULE && '需要本机 PGlite',
  timeout:150000
}, async t=>{
  flags(t);
  const pool=await startEmailDatabase(t);
  const store=new PostgresStore({pool});
  const alice=store.resolveAccountId('acct_dev_alice');
  const reader={resolveSession:token=> ['alice','bob'].includes(token)
    ? {account_id:store.resolveAccountId('acct_dev_'+token),has_trial_access:false} : null};
  let generated=0;
  const server=createApp({
    store,publicProfile:'email-companion',emailSessionReader:reader,publicRequestPolicy:policy(),
    roleCreation:{enabled:true,demo:true,maxExternalCalls:30},
    summaryEnabled:false,textModerator:async()=>({decision:'PASS'}),
    replyGenerator:async()=>{generated++;return {reply_text:'旧角色合成回复',ai_generated:true,
      provider:'synthetic',model_version:'fixture',usage:{input_tokens:5,output_tokens:6}};}
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>{server.closeAllConnections();return new Promise(done=>server.close(done));});
  const host='http://127.0.0.1:'+server.address().port+'/api/v1';
  async function call(path,body,{as='alice',key=randomUUID(),status=200,code}={}) {
    const res=await fetch(host+path,{method:body===undefined?'GET':'POST',body:JSON.stringify(body),
      headers:{authorization:'Bearer '+as,'content-type':'application/json','idempotency-key':key}});
    const result=await res.json();
    assert.equal(res.status,status,path+' '+res.status+' '+(result.error?.code||''));
    if(code)assert.equal(result.error.code,code);
    return result;
  }
  const home=()=>call('/home-bootstrap');
  for (const as of ['alice','bob']) {
    const notice=(await call('/home-bootstrap',undefined,{as})).notices[0];
    await call('/required-notices/'+notice.notice_id+'/displayed',{notice_version:notice.notice_version},{as});
    await call('/age/declarations',{adult:true},{as});
  }
  await call('/privacy/companion-features',{feature:'text',enabled:true,version:'bailian-tencent-v1'});
  const cards=(await call('/role-catalog')).items;
  async function add(ix) {
    const {template_id,revision}=cards[ix];
    const d=await call('/role-drafts',{origin:'official',template_ref:{template_id,revision}},{status:201});
    return call('/role-drafts/'+d.draft_id+'/commit',{mode:'direct',declarations:[],expected_rev:d.rev,opening_ref:d.opening_ref},{status:201});
  }
  const first=await add(0);
  const path='/characters/'+first.character_id;
  const chat='/conversations/'+first.conversation_id+'/messages';
  const send={content:{text:'归档前的合成消息'}};
  await call(chat,send,{status:201});
  const snapshot=await home();
  assert.equal(snapshot.character_management.archive_enabled,undefined);
  const original=snapshot.character;
  const request={confirm:true,expected_version:original.version};
  await call(path+'/archive',request,{status:404});
  process.env.QIYU_EMAIL_CHARACTER_ARCHIVE='enabled';
  await call(path+'/archive',request,{status:409,code:'LAST_ACTIVE_CHARACTER'});
  const second=await add(1);
  await add(2);
  const full=await home();
  assert.equal(full.character_management.archive_enabled,true);
  assert.equal(full.character_management.lifecycle_enabled,false);
  assert.equal(full.character_management.available_slots,0);
  assert.deepEqual(full.character_management.archived_characters,[]);
  assert.equal(full.characters.find(c=>c.character_id===first.character_id).version,original.version);
  await call(path+'/archive',request,{as:'anonymous',status:401});
  await call(path+'/archive',request,{as:'bob',status:404,code:'RESOURCE_NOT_FOUND'});
  await call(path+'/deletion',request,{status:404});
  for (const body of [{expected_version:original.version},{...request,confirm:false},{...request,status:'ARCHIVED'}])
    await call(path+'/archive',body,{status:400,code:'VALIDATION_ERROR'});
  await call(path+'/archive',{...request,expected_version:original.version+1},{status:409,code:'VERSION_CONFLICT'});
  await pool.query(`INSERT INTO memory_turn_dispatches(account_id,operation_hash,request_hash,usage_date,reserved_tokens)
    VALUES($1,repeat('a',64),repeat('b',64),CURRENT_DATE,1)`,[alice]);
  await call(path+'/archive',request,{status:409,code:'CHARACTER_BUSY'});
  await pool.query("UPDATE memory_turn_dispatches SET state='SETTLED',finished_at=clock_timestamp() WHERE account_id=$1 AND operation_hash=repeat('a',64)",[alice]);
  const key=randomUUID();
  const archived=await call(path+'/archive',request,{key});
  assert.deepEqual(await call(path+'/archive',request,{key}),archived);
  assert.equal(archived.character.active_slot,null);
  assert.equal(archived.character.status,'ARCHIVED');
  assert.equal(archived.character.version,original.version+1);
  assert.equal(archived.character.persona,undefined);
  const restore={confirm:true,expected_version:archived.character.version};
  await call(path+'/archive',restore,{key,status:409,code:'IDEMPOTENCY_CONFLICT'});
  const reduced=await home();
  assert.equal(reduced.characters.length,2);
  assert.equal(reduced.character_management.available_slots,1);
  assert.deepEqual(reduced.character_management.archived_characters,[{
    character_id:first.character_id,name:original.name,version:restore.expected_version,status:'ARCHIVED'
  }]);
  assert.deepEqual((await call('/characters')).character_management,reduced.character_management);
  await call('/home-bootstrap?character_id='+first.character_id,undefined,{status:404});
  await call(chat,send,{status:409,code:'CHARACTER_NOT_ACTIVE'});
  assert.equal(generated,1);
  await add(3);
  await call(path+'/restore',restore,{status:409,code:'CHARACTER_CAPACITY_REACHED'});
  await call(path+'/restore',restore,{as:'bob',status:404,code:'RESOURCE_NOT_FOUND'});
  const version=reduced.characters.find(c=>c.character_id===second.character_id).version;
  const backup=await call('/characters/'+second.character_id+'/archive',{expected_version:version,confirm:true});
  const restoreKey=randomUUID();
  const result=await call(path+'/restore',restore,{key:restoreKey});
  assert.deepEqual(await call(path+'/restore',restore,{key:restoreKey}),result);
  assert.equal(result.character.status,'ACTIVE');
  assert.equal(result.character.version,original.version+2);
  assert.equal(result.character.active_slot,2);
  const restored=await call('/home-bootstrap?character_id='+first.character_id);
  assert.equal(restored.conversation.conversation_id,first.conversation_id);
  assert.equal(restored.character.active_persona_version,original.active_persona_version);
  assert.deepEqual(snapshot.messages.map(m=>m.text),[send.content.text,'旧角色合成回复']);
  assert.deepEqual(restored.messages,snapshot.messages);
  assert.equal(restored.character_management.available_slots,0);
  assert.equal(restored.character_management.archived_characters[0].character_id,backup.character.character_id);
  await call(chat,send,{status:201});
  assert.equal(generated,2);
  // One connection simulates interleaving. Native PostgreSQL tests cover simultaneous row locks.
  const another=restored.characters.find(c=>c.character_id!==first.character_id);
  const spare=await call('/characters/'+another.character_id+'/archive',{expected_version:another.version,confirm:true});
  const outcomes=await Promise.all([spare,backup].map(async ({character:c})=>{
    const res=await fetch(host+'/characters/'+c.character_id+'/restore',{
      method:'POST',headers:{authorization:'Bearer alice','content-type':'application/json','idempotency-key':randomUUID()},
      body:JSON.stringify({confirm:true,expected_version:c.version})
    });
    return [res.status,(await res.json()).error?.code];
  }));
  assert.deepEqual(outcomes.sort(),[[200,undefined],[409,'CHARACTER_CAPACITY_REACHED']]);
  assert.equal((await home()).character_management.active_count,3);
  delete process.env.QIYU_EMAIL_CHARACTER_ARCHIVE;
  await call(path+'/restore',restore,{key:restoreKey,status:404});
  assert.equal((await home()).character_management.archive_enabled,undefined);
});
