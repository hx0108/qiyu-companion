'use strict';

// Isolated HTTP requests against a fresh in-memory database. These cases use
// synthetic accounts, private object storage, moderation and model replies.
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID,createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const {createRequire}=require('node:module');
const {runInNewContext}=require('node:vm');
const {createApp}=require('../src/app');
const {PostgresStore}=require('../src/persistence/postgres-store');
const {startEmailDatabase}=require('./helpers/email-database');
const {consumeQuota,reserveQuota,settleQuota}=require('../src/domain/cn-membership-usage');
const {monthFor,MONTH}=require('../src/domain/cn-membership');
const {currentDailyChatUsage,reserveDailyChatUsage,commitDailyChatUsage}=require('../src/domain/daily-chat-usage');

const owner=randomUUID();
const other=randomUUID();
const before='2026-12-31T15:59:59.999Z';
const rollover='2026-12-31T16:00:00.000Z';
const anchor='2026-12-01T16:00:00.000Z';
const expired={channel:'DEVELOPMENT_TRIAL',state:'EXPIRED'};
const monthly={channel:'ALIPAY_H5',sku:'CN_MONTH_30',state:'ACTIVE',period_start:anchor,period_end:rollover};

// Reuse the deployed allowlist. The upload endpoint normally lives in the
// separate e-mail upload service, so mount only that exact route alongside it.
function privatePolicy() {
  const target={exports:{}};
  const file=resolve(__dirname,'../../../deploy/email-pilot/companion-policy.js');
  runInNewContext(readFileSync(file,'utf8'),{module:target,require(name){
    assert.equal(name,'node:module');
    return {createRequire:()=>createRequire(resolve(__dirname,'../package.json'))};
  }},{filename:file});
  return request=>target.exports.companionPolicy(request) ||
    (request.method==='POST' && /^\/api\/v1\/conversations\/[0-9a-f-]{36}\/context-images$/.test(request.pathname));
}

test('会员到期精确到毫秒，免费窗口和北京时间日界分开计算',()=>{
  const observe=(instant,cycles)=>monthFor(owner,new Date(anchor),cycles,false,new Date(instant));
  const live=observe(before,[expired,monthly]);
  assert.equal(live.tier,'MEMBER');
  const store={cnMembership:live.quota,dailyChatUsage:new Map()};
  for (let i=0;i<100;i++) {
    commitDailyChatUsage(store,reserveDailyChatUsage(store,{accountId:owner,now:new Date(before)}),{billedInputTokens:42});
  }
  assert.throws(()=>reserveDailyChatUsage(store,{accountId:owner,now:new Date(before)}),{code:'DAILY_CHAT_LIMIT_REACHED'});
  const free=observe(rollover,[expired,monthly]);
  assert.equal(free.tier,'FREE');
  assert.equal(free.quota.periodStart,rollover);
  assert.equal(Date.parse(free.quota.periodEnd)-Date.parse(free.quota.periodStart),MONTH);
  store.cnMembership=free.quota;
  const day=currentDailyChatUsage(store,owner,new Date(rollover));
  assert.equal(day.remaining_chat_rounds,20);
  assert.equal(day.billed_input_tokens,0);
  assert.equal(day.usage_date,'2027-01-01');
  const later={...monthly,period_start:'2026-12-31T16:00:00.432Z',period_end:'2027-01-30T16:00:00.432Z'};
  assert.equal(observe('2026-12-31T16:00:00.431Z',[expired,monthly,later]).tier,'FREE');
  const next=observe(later.period_start,[expired,monthly,later]);
  assert.equal(next.tier,'MEMBER');
  assert.equal(next.quota.periodStart,later.period_start);
});

function enableRoles(t) {
  for(const key of ['QIYU_THREE_CHARACTERS','QIYU_THREE_CHARACTER_EMAIL_ROLLOUT','QIYU_EMAIL_CHARACTER_ARCHIVE']) {
    const prior=process.env[key];
    t.after(()=>{if(prior===undefined)delete process.env[key];else process.env[key]=prior;});
    process.env[key]='enabled';
  }
}

test('国内邮箱 · 聊天、图片、活跃角色同账号跨档和持久化验证',{timeout:150000},async t=>{
  assert.ok(process.env.QIYU_ANALYTICS_PGLITE_MODULE,'Isolated PGlite is required');
  enableRoles(t);
  const pool=await startEmailDatabase(t);
  const store=new PostgresStore({pool,cnMembershipEnabled:true});
  const images=new Map();
  let moderated=false, generated=0;
  const imageStore={
    async putImage({assetId,bytes,mimeType}) {
      const objectKey='synthetic/'+assetId+'.png';
      images.set(objectKey,bytes);
      return {objectKey,checksum:createHash('sha256').update(bytes).digest('hex'),byteLength:bytes.length,mimeType};
    },
    async createModerationUrl(){return 'https://fixture.invalid/private';},
    async readImage(key){return images.get(key);},
    async deleteAsset(key){images.delete(key);}
  };
  const reader={resolveSession:async token=>['first','second'].includes(token)?
    {account_id:token==='first'?owner:other,has_trial_access:false}:null};
  const server=createApp({store,cnMembership:{provider:null},publicProfile:'email-companion',
    publicRequestPolicy:privatePolicy(),
    emailSessionReader:reader,roleCreation:{enabled:true,demo:true,maxExternalCalls:30},imageStore,
    imageModerator:async()=>({decision:'PASS',providerRequestId:randomUUID(),policyVersion:'test-1'}),
    textModerator:async({direction})=>({decision:moderated && direction==='OUTPUT'?'BLOCK':'PASS',
      providerRequestId:randomUUID(),policyVersion:'test-1'}),
    summaryEnabled:false,replyGenerator:async(text,context)=>{
      generated++;
      assert.ok(context.context_images?.length);
      return {ai_generated:true,reply_text:'看到了，我帮你一起看看这张图。',provider:'fixture',
        model_version:'synthetic',usage:{input_tokens:100,output_tokens:8}};
    }});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(done=>{server.closeAllConnections();server.close(done);}));
  const base='http://127.0.0.1:'+server.address().port+'/api/v1';
  async function request(path,body,{token='first',status=200,code,key=randomUUID()}={}) {
    const response=await fetch(base+path,{method:body?'POST':'GET',headers:{
      authorization:'Bearer '+token,'content-type':'application/json','idempotency-key':key},body:JSON.stringify(body)});
    const data=await response.json();
    assert.equal(response.status,status,path+' '+(data.error?.code||response.status));
    if(code)assert.equal(data.error.code,code);
    return data;
  }
  for(const id of [owner,other]){
    await pool.query("INSERT INTO accounts(account_id,age_status) VALUES($1,'AGE_PASS')",[id]);
    await pool.query('INSERT INTO account_interaction_controls(account_id) VALUES($1)',[id]);
    await pool.query("INSERT INTO required_notices(account_id,type,notice_version,state,displayed_at) VALUES($1,'AI_IDENTITY','ai_identity_m1.0','DISPLAYED',now())",[id]);
    await pool.query(`INSERT INTO subscriptions(account_id,sku,channel,state,disclosure_version,period_start,period_end)
      VALUES ($1,'synthetic','DEVELOPMENT_TRIAL','EXPIRED','trial',now()-interval '8 days',now()-interval '1 day')`,[id]);
    await request('/privacy/companion-features',{feature:'text',enabled:true,version:'bailian-tencent-v1'},{token:id===owner?'first':'second'});
  }
  const cards=(await request('/role-catalog')).items;
  const roleInput=i=>({origin:'official',template_ref:{template_id:cards[i].template_id,revision:cards[i].revision}});
  const add=async (i,token='first')=>{
    const draft=await request('/role-drafts',roleInput(i),{status:201,token});
    return request('/role-drafts/'+draft.draft_id+'/commit',{mode:'direct',declarations:[],
      expected_rev:draft.rev,opening_ref:draft.opening_ref},{token,status:201});
  };
  const slots=async()=> (await request('/characters')).character_management;
  const profile=async(token='first')=> request('/cn-membership',undefined,{token});
  const one=await add(0);
  const theirs=await add(0,'second');
  const conversation=role=>'/conversations/'+role.conversation_id;
  const message=(ids,role=one,options={})=>request(conversation(role)+'/messages',{
    content:{text:'图片里有什么？'},attachments:ids.map(asset_id=>({asset_id,purpose:'CONTEXT_IMAGE'}))
  },{status:201,...options});
  const upload=async()=>{
    const data=await request(conversation(one)+'/context-images',{mime_type:'image/png',user_confirms_upload_rights:true,
      image_base64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRzQAAAAASUVORK5CYII='},{status:201});
    assert.equal(data.media_asset.state,'AVAILABLE');
    return data.media_asset.asset_id;
  };
  const full={status:409,code:'CHARACTER_CAPACITY_REACHED'};
  const exhausted={status:409,code:'CN_MEMBERSHIP_QUOTA_EXCEEDED'};
  const enableMonth=(id=owner)=>pool.query(`INSERT INTO subscriptions(account_id,sku,channel,state,disclosure_version,period_start,period_end)
    VALUES ($1,'CN_MONTH_30','ALIPAY_H5','ACTIVE','cn-month-v1',now(),now()+interval '720 hours')`,[id]);

  await t.test('免费仅有一个名额，图片不可跨账号，输出审核拒绝不扣额度，同请求重放只算一次',async()=>{
    assert.equal((await slots()).active_capacity,1);
    await request('/role-drafts',roleInput(1),full);
    const m=[await upload(),await upload()];
    await message(m,theirs,{token:'second',status:403,code:'CONTEXT_IMAGE_REFERENCE_FORBIDDEN'});
    assert.equal((await profile('second')).usage.image.used,0);
    assert.equal(generated,0);
    moderated=true;
    const rejected=await message(m);
    assert.equal(rejected.moderation.code,'MODEL_OUTPUT_BLOCKED');
    moderated=false;
    const afterBlock=(await profile()).usage;
    assert.equal(afterBlock.image.used,0);
    assert.equal(afterBlock.text.used,0);
    const key=randomUUID();
    const success=await message(m,one,{key});
    assert.equal(success.user_message.attachments.length,2);
    const replay=await message(m,one,{key});
    assert.equal(replay.assistant_message.message_id,success.assistant_message.message_id);
    const used=(await profile()).usage;
    assert.deepEqual(used.image,{used:1,limit:1});
    assert.deepEqual(used.text,{used:1,limit:20});
    await message([await upload()],one,exhausted);
    assert.equal(generated,2);
  });

  await t.test('同日升级可再用四次图片，超过每日五次在模型前阻断，其他账号仍是免费档',async()=>{
    await enableMonth();
    const active=await profile();
    assert.equal(active.tier,'MEMBER');
    assert.deepEqual(active.usage.image,{used:1,limit:5});
    for(let i=0;i<4;i++)await message([await upload()]);
    const before=generated;
    await message([await upload()],one,exhausted);
    assert.equal(generated,before);
    assert.deepEqual((await profile()).usage.image,{used:5,limit:5});
    assert.deepEqual((await profile()).usage.text,{used:5,limit:100});
    assert.equal((await profile('second')).tier,'FREE');
  });

  await t.test('会员可拥有三个角色，会员到期后保留记录并自主归档，重新开通才能恢复额外名额',async()=>{
    assert.equal((await slots()).active_capacity,3);
    const two=await add(1), three=await add(2);
    await request('/role-drafts',roleInput(3),full);
    await pool.query(`UPDATE subscriptions SET period_start=now()-interval '31 days',period_end=now()-interval '1 day'
      WHERE account_id=$1 AND sku='CN_MONTH_30'`,[owner]);
    const free=await profile();
    assert.equal(free.tier,'FREE');
    assert.deepEqual(free.usage.text,{used:5,limit:20});
    assert.deepEqual(free.usage.image,{used:5,limit:1});
    await message([await upload()],one,exhausted);
    const before=await slots();
    assert.equal(before.active_capacity,1);
    assert.equal(before.active_count,3);
    assert.equal(before.available_slots,0);
    assert.equal(before.archive_enabled,true);
    const home=await request('/home-bootstrap');
    assert.equal(home.character_management.active_capacity,1);
    assert.equal(home.characters.length,3);
    const action=(entity,method,options={})=>request('/characters/'+entity.character_id+'/'+method,{
      confirm:true,expected_version:entity.version
    },options);
    const role=id=>home.characters.find(r=>r.character_id===id);
    const archived=(await action(role(two.character_id),'archive')).character;
    await action(role(three.character_id),'archive');
    await action(archived,'restore',full);
    await action(role(one.character_id),'archive',{status:409,code:'LAST_ACTIVE_CHARACTER'});
    assert.equal((await slots()).active_count,1);
    await enableMonth();
    assert.equal((await action(archived,'restore')).character.status,'ACTIVE');
    assert.equal((await slots()).available_slots,1);
    const history=await request(conversation(one)+'/messages');
    assert.ok(history.messages.some(m=>m.actor==='USER'&&m.attachments?.length===2));
  });

  const spend=(id,kind,count)=>store.withAccountTransaction(id,async scoped=>{
    for (let i=0;i<count;i++) await consumeQuota(scoped,kind);
  });
  const atLimit=kind=>({status:409,code:'CN_MEMBERSHIP_QUOTA_EXCEEDED',details:{kind}});
  await t.test('朗读预占超时后可再次使用，迟到的结算不能挤占最后一次额度',async()=>{
    await spend(owner,'READING',19);
    const held=await store.withAccountTransaction(owner,s=>reserveQuota(s,'READING'));
    await assert.rejects(spend(owner,'READING',1),atLimit('READING'));
    const expired=await pool.query(`UPDATE cn_membership_usage SET held_until=clock_timestamp()-interval '1 second'
      WHERE account_id=$1 AND receipt_id=$2 AND state='HELD'`,[owner,held.id]);
    assert.equal(expired.rowCount,1);
    await spend(owner,'READING',1);
    await assert.rejects(store.withAccountTransaction(owner,s=>settleQuota(s,held,1)),
      {code:'CN_MEMBERSHIP_RECEIPT_INVALID'});
    await store.withAccountTransaction(owner,s=>settleQuota(s,held,0));
    assert.deepEqual((await profile()).usage.reading,{used:20,limit:20});
    await assert.rejects(spend(owner,'READING',1),atLimit('READING'));
  });

  await t.test('免费与会员用尽朗读、客厅和剧场配额，升级继承日用量并另开会员周期',async()=>{
    for(const [tier,caps] of [['FREE',{READING:3,ROOM:10,STORY:3}],['MEMBER',{READING:20,ROOM:90,STORY:20}]]){
      if(tier==='MEMBER')await enableMonth(other);
      const prior=await profile('second');
      assert.equal(prior.tier,tier);
      for(const [kind,limit] of Object.entries(caps)){
        const used=tier==='MEMBER' && kind==='READING'?3:0;
        const field=kind.toLowerCase();
        assert.deepEqual(prior.usage[field],{used,limit});
        await spend(other,kind,limit-used);
        await assert.rejects(spend(other,kind,1),atLimit(kind));
        assert.deepEqual((await profile('second')).usage[field],{used:limit,limit});
      }
    }
    assert.equal((await profile()).usage.room.used,0);
    assert.equal((await profile()).usage.story.used,0);
  });
});
