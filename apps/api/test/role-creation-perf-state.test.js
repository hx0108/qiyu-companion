'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { startEmailDatabase } = require('./helpers/email-database');
const { PostgresStore } = require('../src/persistence/postgres-store');
const { loadRoleCreation } = require('../src/persistence/postgres-role-creation');

const catalog = {mode:'session',read:'role-catalog',textAccess:true};
const match = {mode:'session',matchKey:'a'.repeat(64),textAccess:true};

test('catalog and matching load controls, text grant and state in one scoped statement even when access is denied', async () => {
  for (const scope of [catalog,match]) {
    const sql = [];
    const client = {query:async query => { sql.push(query.text ?? query); return {rows:[]}; }};
    await assert.rejects(loadRoleCreation(client,{},randomUUID(),scope),{code:'ACCOUNT_STATE_CHANGED'});
    assert.equal(sql.length,1);
    assert.match(sql[0],/companion_feature_access/);
    assert.match(sql[0],/role_creation_usage/);
    assert.match(sql[0],/role_creation_consent/);
    assert.doesNotMatch(sql[0],/role_drafts|role_rehearsal_turns|conversation_intro_items/);
  }
});

test('catalog and match plans reuse only SQL, bind fresh account and receipt keys and omit unrelated slot and rights joins',async()=>{
  const calls=[];
  const client={query:async (query,args)=>{
    calls.push(typeof query==='string'?{text:query,values:args}:query);
    return {rows:[]};
  }};
  const accounts=[randomUUID(),randomUUID()];
  const keys=['a'.repeat(64),'b'.repeat(64)];
  for(const [i,account] of accounts.entries()){
    for(const scope of [catalog,{...match,matchKey:keys[i]}]){
      await assert.rejects(loadRoleCreation(client,{},account,scope),{code:'ACCOUNT_STATE_CHANGED'});
    }
  }
  assert.equal(calls.length,4);
  for(const [i,q] of calls.entries()){
    const account=accounts[Math.floor(i/2)],key=keys[Math.floor(i/2)];
    assert.doesNotMatch(q.text,/\b(characters|content_rights_reviews|proposed_persona)\b/i);
    assert.equal(q.values[0],account);
    assert.ok(!q.text.includes(account)&&!q.text.includes(key));
    if(i%2){
      assert.match(q.text,/FROM oc_imports/);
      assert.match(q.text,/source_bytes/);
      assert.ok(q.values.includes(key));
    }else{
      assert.doesNotMatch(q.text,/oc_imports|source_bytes/);
      assert.deepEqual(q.values,[account]);
    }
    assert.ok(q.name);
    assert.equal(q.name,calls[i%2].name);
    assert.equal(q.text,calls[i%2].text);
  }
  assert.notEqual(calls[0].name,calls[1].name);
});

test('email hot projections preserve revocation, OC protection, unsettled usage and atomic receipts', {
  skip: !process.env.QIYU_ANALYTICS_PGLITE_MODULE && '需要本地隔离 PGlite 运行时',
  timeout: 90000
}, async t => {
  const pool = await startEmailDatabase(t);
  const db = new PostgresStore({pool});
  const alice = db.resolveAccountId('acct_dev_alice'), bob = db.resolveAccountId('acct_dev_bob');
  const access = (aid,scope,action) => db.withAccountTransaction(aid,action,{roleCreationScope:scope});
  const expiry = new Date(Date.now()+600000).toISOString();
  const oc = randomUUID();
  await access(alice,{mode:'session'},s => {
    s.roleCreation.operations.set('held',{account_id:alice,id:'held',phase:'UNKNOWN',usage_date:'original'});
    s.roleCreation.usage.set('original',{account_id:alice,id:'original',calls_reserved:1,expires_at:expiry});
  });
  await access(bob,{mode:'session'},()=>{});
  await pool.query(`INSERT INTO oc_imports(import_id,account_id,source_bytes,declaration_version,state,proposed_persona,retention_expires_at)
    VALUES ($1,$2,convert_to('隔离材料','UTF8'),'test','QUARANTINED','{}',$3)`,[oc,alice,expiry]);
  await pool.query(`INSERT INTO companion_feature_access(account_id,feature,notice_version,enabled)
    VALUES ($1,'text','bailian-kimi-tencent-v2',true)`,[alice]);
  const client = await pool.connect();
  const spy = t.mock.method(client,'query');
  client.release();
  const sql = () => spy.mock.calls.map(c => String(c.arguments[0]?.text || c.arguments[0]));
  await access(alice,catalog,s => {
    assert.equal(s.roleSessionTextAccess.enabled,true);
    assert.equal(s.roleSessionTextAccess.notice_version,'bailian-kimi-tencent-v2');
    assert.ok(s.roleSessionTextAccess.stamp);
    assert.equal(s.ocImports.size,0);
    assert.equal(s.roleCreation.usage.get('original').calls_reserved,1);
  });
  assert.equal(sql().filter(q=>/companion_feature_access|role_creation_usage|FROM accounts a JOIN account_interaction_controls/.test(q)).length,1);
  await access(bob,catalog,s=>{
    assert.equal(s.roleSessionTextAccess,null);
    assert.equal(s.roleCreation.usage.size,0);
  });
  const key = match.matchKey, matchId = randomUUID(), opId = randomUUID();
  function writePair(s,id,result) {
    s.roleCreation.matches.set(result,{account_id:alice,id:result,expires_at:expiry});
    s.roleCreation.operations.set(id,{account_id:alice,id,op_id:opId,route_ref:'/role-matches',method:'POST',
      phase:'SUCCEEDED',result_ref:'/role-matches/'+result,expires_at:expiry});
  }
  await access(alice,match,s=>{
    assert.equal(s.roleSessionTextAccess.enabled,true);
    assert.equal(s.ocImports.get(oc).source_text,'隔离材料');
    assert.equal(s.roleCreation.operations.get('held').phase,'UNKNOWN');
    assert.equal(s.roleCreation.usage.get('original').expires_at,undefined);
    writePair(s,key,matchId);
  });
  assert.equal(sql().filter(q=>/INSERT INTO role_(match_results|operations)/.test(q)).length,1);
  await access(alice,match,s=>assert.equal(s.roleCreation.matches.get(matchId).id,matchId));
  await access(bob,match,s=>assert.equal(s.roleCreation.matches.size+s.roleCreation.operations.size+s.ocImports.size,0));
  const other = {...match,matchKey:'b'.repeat(64)}, otherId = randomUUID();
  await assert.rejects(access(alice,other,s => writePair(s,other.matchKey,otherId)),{code:'23505'});
  await access(alice,{mode:'session'},s=>{
    assert.equal(s.roleCreation.matches.has(otherId),false);
    assert.equal(s.roleCreation.operations.has(other.matchKey),false);
    assert.equal(s.roleSessionTextAccess,undefined);
  });
  await pool.query("UPDATE companion_feature_access SET enabled=false,updated_at=clock_timestamp() WHERE account_id=$1 AND feature='text'",[alice]);
  await access(alice,catalog,s=>assert.equal(s.roleSessionTextAccess.enabled,false));
});
