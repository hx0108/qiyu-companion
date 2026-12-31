'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {readFileSync} = require('node:fs');
const {join,resolve} = require('node:path');
const {createRequire} = require('node:module');
const vm = require('node:vm');
const {startEmailDatabase} = require('./email-database');
const root=resolve(__dirname,'../../../..');
const random=crypto.randomUUID;
const candidate=process.env.QIYU_CN_CANDIDATE || 'candidate-a';
assert.match(candidate,/^[a-z0-9-]{1,48}$/);
const dir=join(root,'output/cn-membership',candidate);
const api=createRequire(join(dir,'apps/api/package.json'));
// Mirror the packaging directory used by the production route allowlist.
function publicPolicy() {
  const filename=join(dir,'apps/api/companion-policy.js');
  const module={exports:{}};
  vm.runInNewContext(readFileSync(filename,'utf8'),{
    module,require(name){
      assert.equal(name,'node:module');
      return {createRequire(path){
        assert.equal(path,'/app/apps/api/package.json');
        return api;
      }};
    }
  },{filename});
  return module.exports.companionPolicy;
}
async function fixture(t,provider) {
  assert.ok(process.env.QIYU_ANALYTICS_PGLITE_MODULE,'Set the local PGlite runtime path');
  const pool=await startEmailDatabase(t,{baseline:'current'});
  await pool.query(readFileSync(join(root,'infra/postgres/scripts/prepare-production-email-roles.sql'),'utf8'));
  await pool.query('CREATE ROLE fixture_cn_reader LOGIN; GRANT qiyu_email_session_reader TO fixture_cn_reader');
  const reader=await api('./src/production/email-session-reader').createEmailSessionReader({
    async query(...args) {
      const client=await pool.connect();
      try {
        await client.query('SET SESSION AUTHORIZATION fixture_cn_reader');
        return await client.query(...args);
      } finally {
        // PGlite reuses this single synthetic connection. RESET alone can leave
        // the reader active and block the next transaction's SET ROLE qiyu_app.
        try { await client.query('SET SESSION AUTHORIZATION postgres'); } finally { client.release(); }
      }
    }
  });
  const {EmailLogin}=api('./src/persistence/email-login');
  const policy=api('./src/domain/cn-month-sales').salesPolicy(require('./cn-sale-policy.cjs').saleEnv(random()));
  policy.accounts.clear();
  async function login(email) {
    let code;
    const service=new EmailLogin({pool,key:crypto.randomBytes(32).toString('hex'),
      delivery:async mail=>{code=mail.code;}});
    const {challenge_id}=await service.challenge({email},'offline');
    const session=await service.session({email,code,challenge_id});
    policy.accounts.add(session.account.account_id);
    return session;
  }
  const {PostgresStore}=api('./src/persistence/postgres-store');
  await api('./src/domain/cn-membership').requireMonthSchema(pool,{QIYU_CN_MEMBERSHIP_ENABLED:'true'});
  const store=new PostgresStore({pool,cnMembershipEnabled:true});
  const server=api('./src/app').createApp({
    store,publicProfile:'email-companion',publicRequestPolicy:publicPolicy(),emailSessionReader:reader,
    cnMembership:{...policy,provider:provider.provider},roleCreation:{enabled:true,demo:true,maxExternalCalls:0},
    summaryEnabled:false,textModerator:async()=>({decision:'PASS'}),
    replyGenerator:async()=>({reply_text:'合成回复。',provider:'fixture',model_version:'fixture',
      ai_generated:true,usage:{input_tokens:8,output_tokens:4}})
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const host='http://127.0.0.1:'+server.address().port;
  t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve));});
  async function notify(body,expected=200) {
    const res=await fetch(host+'/api/v1/callbacks/payments/cn-alipay',{method:'POST',body,redirect:'error'});
    assert.equal(res.status,expected);
    assert.equal(await res.text(),expected===200?'success':'failure');
  }
  return {provider,pool,host,login,notify};
}

async function prepare({host,login},email) {
  const {tokens,account}=await login(email);
  const call=async (path,body,status=200)=>{
    const response=await fetch(host+'/api/v1/'+path,{
      method:body?'POST':'GET',redirect:'error',body:JSON.stringify(body),
      headers:{'content-type':'application/json','idempotency-key':random(),authorization:'Bearer '+tokens.access_token}
    });
    const json=await response.json();
    assert.equal(response.status,status,path.split('/')[0]+' '+(json.error?.code || response.status));
    return json;
  };
  const notice=(await call('home-bootstrap')).notices[0];
  await call('required-notices/'+notice.notice_id+'/displayed',{notice_version:notice.notice_version});
  await call('age/declarations',{adult:true});
  await call('privacy/companion-features',{feature:'text',enabled:true,version:'bailian-tencent-v1'});
  const {template_id,revision}=(await call('role-catalog')).items[0];
  const draft=await call('role-drafts',{origin:'official',template_ref:{template_id,revision}},201);
  const first=await call('role-drafts/'+draft.draft_id+'/commit',
    {mode:'direct',declarations:[],expected_rev:draft.rev,opening_ref:draft.opening_ref},201);
  const chat=status=>call('conversations/'+first.conversation_id+'/messages',{content:{text:'分享今天的小事'}},status);
  return {tokens,id:account.account_id,call,chat};
}
module.exports={fixture,prepare,api,dir};
