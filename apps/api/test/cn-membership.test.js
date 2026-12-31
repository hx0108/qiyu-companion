'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { startEmailDatabase } = require('./helpers/email-database');
const { createApp } = require('../src/app');
const {saleEnv,fixtureSales}=require('./helpers/cn-sale-policy.cjs');
const { PostgresStore } = require('../src/persistence/postgres-store');
const { reserveDailyChatUsage, currentDailyChatUsage, releaseDailyChatUsage } = require('../src/domain/daily-chat-usage');

test('内部人工开通经数据库按权限、幂等键入账，双人审批后撤销且保留账本', {timeout:150000},async t=>{
  const pool=await startEmailDatabase(t,{baseline:'current'});
  const id=randomUUID(),other=randomUUID();
  await pool.query("INSERT INTO accounts(account_id,age_status) VALUES ($1,'AGE_PASS'),($2,'AGE_PASS')",[id,other]);
  await pool.query('INSERT INTO account_interaction_controls(account_id) VALUES ($1),($2)',[id,other]);
  await pool.query("INSERT INTO required_notices(account_id,type,notice_version,state,displayed_at) VALUES ($1,'AI_IDENTITY','ai_identity_m1.0','DISPLAYED',now())",[id]);
  await require('./helpers/cn-manual-cycle.cjs').checkManualCycle({pool,id,other,api:name=>require('../'+name.slice(2))});
});

test('历史人工发放与线下订单可读回，生效期间保护权益，到期或撤销立即退出且无支付宝事件', {timeout:150000},async t=>{
  const pool=await startEmailDatabase(t,{baseline:'current'});
  const store=new PostgresStore({pool,cnMembershipEnabled:true});
  const id=store.resolveAccountId('acct_dev_alice');
  const server=createApp({store,publicProfile:'email-companion',
    publicRequestPolicy:({pathname})=>['/api/v1/subscriptions/current','/api/v1/subscription-trials','/api/v1/home-bootstrap','/api/v1/age/declarations'].includes(pathname)||pathname.endsWith('/displayed'),
    emailSessionReader:{resolveSession:async()=>({account_id:id,has_trial_access:false})},
    cnMembership:{...fixtureSales(id),provider:{checkoutUrl(){throw Error('must not request payment');}}}});
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
  t.after(()=>{server.closeAllConnections();return new Promise(done=>server.close(done));});
  async function request(path,body,status=200){
    const reply=await fetch('http://127.0.0.1:'+server.address().port+path,{
      method:body?'POST':'GET',body:JSON.stringify(body),headers:{'content-type':'application/json','idempotency-key':randomUUID()}});
    const data=await reply.json();
    assert.equal(reply.status,status,path+' '+(data.error?.code||''));
    return data;
  }
  const base='/api/v1/', month=base+'cn-membership', current=base+'subscriptions/current';
  const notice=(await request(base+'home-bootstrap')).notices[0];
  await request(base+'required-notices/'+notice.notice_id+'/displayed',{notice_version:notice.notice_version});
  await request(base+'age/declarations',{adult:true});
  await request('/internal/subscriptions/manual-grant',{},404);
  const sub=randomUUID(),order=randomUUID(),sku='qiyu_public_monthly_v1';
  await store.withAccountTransaction(id,s=>{
    const common={subscription_id:sub,account_id:id,sku,channel:'MANUAL_OFFLINE_PAYMENT',auto_renew:false,disclosure_version:'manual-offline-v1'};
    s.subscriptions.set(sub,{...common,state:'ACTIVE',period_start:new Date(Date.now()-86400000).toISOString(),
      period_end:new Date(Date.now()+30*86400000).toISOString(),refund_status:'NONE'});
    s.subscriptionOrders.set(order,{...common,order_id:order,state:'PAID_OFFLINE',amount_fen:3900,currency:'CNY'});
  },{lockPayment:true});
  const active=await request(month);
  assert.equal(active.tier,'TRIAL');
  assert.equal(active.can_purchase,false);assert.equal(active.trial_eligible,false);assert.equal(active.order,null);
  assert.equal((await request(current)).subscription.subscription_id,sub);
  assert.equal((await request(current)).trial.eligible,false);
  await request(month+'/checkout',{sku:'CN_MONTH_30',mobile:true,disclosure_version:'cn-month-v1'},409);
  await request(month+'/refresh',{order_id:order},404);
  await request(base+'subscription-trials',{},409);
  await pool.query("UPDATE subscriptions SET period_start=now()-interval '32 days',period_end=now()-interval '1 day' WHERE subscription_id=$1",[sub]);
  assert.equal((await request(month)).tier,'FREE');
  assert.equal((await request(current)).subscription,null);
  await pool.query("UPDATE subscriptions SET period_end=now()+interval '1 day',state='REVOKED',refund_status='FULL' WHERE subscription_id=$1",[sub]);
  assert.equal((await request(month)).tier,'FREE');
  assert.equal((await request(current)).subscription,null);
  assert.equal((await pool.query('SELECT * FROM payment_events WHERE account_id=$1',[id])).rowCount,0);
  assert.deepEqual((await pool.query('SELECT state FROM subscription_orders WHERE account_id=$1',[id])).rows,[{state:'PAID_OFFLINE'}]);
});

test('免费第21轮被拦截，通话不扣文字，升级不清除今日用量',()=>{
  const accountId = randomUUID();
  const store = { dailyChatUsage:new Map(), cnMembership:{accountId,tier:'FREE'} };
  for (let i=0;i<20;i++) reserveDailyChatUsage(store,{accountId});
  assert.equal(currentDailyChatUsage(store,accountId).remaining_chat_rounds,0);
  assert.throws(()=>reserveDailyChatUsage(store,{accountId}), {code:'DAILY_CHAT_LIMIT_REACHED'});
  const voice = reserveDailyChatUsage(store,{accountId,countRound:false});
  assert.equal(releaseDailyChatUsage(store,voice).chat_rounds,20);
  store.cnMembership.tier='MEMBER';
  assert.equal(currentDailyChatUsage(store,accountId).remaining_chat_rounds,80);
});

test('邮箱真实 HTTP 与隔离数据库覆盖试用、支付、幂等、查单、退款、到期续购', {
  skip:!process.env.QIYU_ANALYTICS_PGLITE_MODULE && '本地 PGlite 未配置', timeout:150000
}, async t=>{
  const pool = await startEmailDatabase(t);
  await require('../src/domain/cn-membership').requireMonthSchema(pool,{QIYU_CN_MEMBERSHIP_ENABLED:'true'});
  const store = new PostgresStore({pool, cnMembershipEnabled:true});
  const alice=store.resolveAccountId('acct_dev_alice'), bob=store.resolveAccountId('acct_dev_bob');
  const reader={resolveSession:async token=>['alice','bob','invite'].includes(token)
    ? {account_id:token==='bob'?bob:alice,has_trial_access:token==='invite'}:null};
  let event, requests=0, missing=false, unavailable=false;
  const provider={
    checkoutUrl({orderId,amountFen}) {
      assert.equal(amountFen,1990);
      return 'https://openapi.alipay.com/gateway.do?out_trade_no='+orderId;
    },
    verifyNotification(raw) {
      if (String(raw)!=='verified=test') throw Error('unverified');
      return event;
    },
    async queryOrder({orderId}) {requests++;assert.equal(orderId,event.orderId);if(unavailable)throw Error();return missing?null:event;}
  };
  const serve=async config=>{
    const server=createApp({store,publicProfile:'email-companion',emailSessionReader:reader,
      publicRequestPolicy:({pathname})=>['/api/v1/home-bootstrap','/api/v1/age/declarations','/api/v1/subscription-trials','/api/v1/subscriptions/current'].includes(pathname)||pathname.endsWith('/displayed'),
      cnMembership:config});
    await new Promise(done=>server.listen(0,'127.0.0.1',done));
    t.after(()=>{server.closeAllConnections();return new Promise(done=>server.close(done));});
    return 'http://127.0.0.1:'+server.address().port+'/api/v1';
  };
  const policy=fixtureSales(alice);
  const base=await serve({provider,...policy});
  const prefix='/cn-membership';
  const checkout=prefix+'/checkout', refresh=prefix+'/refresh';
  async function call(path,body,{as='alice',key=randomUUID(),status=200,host=base}={}) {
    const resp=await fetch(host+path,{method:body===undefined?'GET':'POST',body:JSON.stringify(body),
      headers:{authorization:'Bearer '+as,'content-type':'application/json','idempotency-key':key}});
    const data=await resp.json();
    assert.equal(resp.status,status,path+' '+resp.status+' '+(data.error?.code||''));
    return data;
  }
  async function notify(status=200,body='verified=test'){
    const resp=await fetch(base+'/callbacks/payments/cn-alipay',{method:'POST',
      headers:{'content-type':'application/x-www-form-urlencoded'},body});
    assert.equal(resp.status,status);
    assert.equal(await resp.text(),status===200?'success':'failure');
  }
  await call(prefix,undefined,{as:'invalid',status:401});
  await call(prefix,undefined,{host:await serve(null),status:404});
  const off=await serve({provider:null});
  assert.equal((await call(prefix,undefined,{host:off})).payment_enabled,false);
  const home=await call('/home-bootstrap');
  assert.equal(home.access.cn_membership,true);
  const input={sku:'CN_MONTH_30',disclosure_version:'cn-month-v1',mobile:true,accepted_terms:policy.terms.revision};
  await call(checkout,input,{host:off,status:503});
  await call(checkout,input,{status:403});
  const notice=home.notices[0];
  await call('/required-notices/'+notice.notice_id+'/displayed',{notice_version:notice.notice_version});
  await call('/age/declarations',{adult:true});
  assert.equal((await call(prefix,undefined,{as:'invite'})).tier,'CLOSED_TRIAL');
  await call(checkout,input,{as:'invite',status:409});
  assert.equal((await call(prefix)).trial_eligible,true);
  await call(checkout,input,{status:409});
  await call('/subscription-trials',{},{status:201});
  assert.equal((await call(prefix)).tier,'TRIAL');
  await call(checkout,input,{status:409});
  await pool.query("UPDATE subscriptions SET period_start=now()-interval '8 days',period_end=now()-interval '1 day' WHERE account_id=$1",[alice]);
  assert.equal((await call(prefix)).usage.text.limit,20);
  const paused=await serve({provider,salesPaused:true});
  const pauseView=await call(prefix,undefined,{host:paused});
  assert.equal(pauseView.query_enabled,true);
  assert.equal(pauseView.can_purchase,false);
  await call(checkout,input,{status:503,host:paused});
  await call(checkout,{...input,price_fen:1},{status:400});
  const key=randomUUID();
  const first=await call(checkout,input,{key});
  const id=first.order.order_id;
  assert.equal(first.order.state,'PENDING_PAYMENT');
  assert.equal((await call(checkout,input,{key})).order.order_id,id);
  assert.equal((await call(checkout,input)).order.order_id,id);
  await call(checkout,{...input,mobile:false},{key,status:409});
  await call(refresh,{order_id:id},{as:'bob',status:404});
  assert.equal(requests,0);
  event={orderId:id,tradeNo:'100001',amountFen:1,notifyId:'1',status:'TRADE_SUCCESS',refundFen:0,paidAt:new Date().toISOString()};
  await notify(400,'unverified=1');
  await notify(409);
  assert.equal((await call(prefix)).tier,'FREE');
  event.amountFen=1990;
  await notify();
  const paid=await call(prefix);
  assert.equal(paid.tier,'MEMBER');
  assert.equal(paid.usage.text.limit,100);
  assert.equal(paid.order.state,'PAID');
  assert.equal(paid.can_purchase,false);
  const sub=(await call('/subscriptions/current')).subscription;
  assert.equal(Date.parse(sub.period_end)-Date.parse(sub.period_start),30*86400000);
  assert.equal(sub.auto_renew,false);
  await notify();
  event.notifyId='2';
  await notify();
  assert.equal((await call(prefix)).period_end,paid.period_end);
  await call(checkout,input,{status:409});
  event={...event,notifyId:'3',status:'TRADE_CLOSED',refundFen:1990};
  await notify();
  await notify();
  assert.equal((await call(prefix)).tier,'FREE');
  event={...event,notifyId:'4',status:'TRADE_SUCCESS',refundFen:0};
  await notify();
  assert.equal((await call(prefix)).order.state,'REFUNDED');
  const next=await call(checkout,input);
  event={...event,orderId:next.order.order_id,tradeNo:'100002',notifyId:'5',paidAt:new Date().toISOString()};
  const recovered=await call(refresh,{order_id:event.orderId});
  assert.equal(requests,1);
  assert.equal(recovered.tier,'MEMBER');
  await notify();
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM payment_events WHERE event_type='PURCHASE_SUCCEEDED'")).rows[0].n,2);
  await pool.query("UPDATE subscriptions SET period_start=now()-interval '31 days',period_end=now()-interval '1 day' WHERE account_id=$1 AND state='ACTIVE'",[alice]);
  assert.equal((await call(prefix)).can_purchase,true);
  assert.equal((await call('/subscriptions/current')).subscription,null);
  const renewal=await call(checkout,input);
  assert.notEqual(renewal.order.order_id,next.order.order_id);
  const ret=await fetch(base+prefix+'/return?mock=ok',{redirect:'manual'});
  assert.equal(ret.status,303);
  assert.equal(ret.headers.get('location'),'/api/email-pilot/app/#cn-membership');
  assert.equal((await call(prefix)).tier,'FREE');

  // Never let a shopper pay a second time on an unresolved expired order.
  const lateId=renewal.order.order_id;
  const past=Date.now()-20*60000;
  await pool.query("UPDATE subscription_orders SET created_at=created_at-interval '1 day' WHERE account_id=$1",[alice]);
  await pool.query('UPDATE subscription_orders SET created_at=$2 WHERE order_id=$1',[lateId,new Date(past)]);
  event={...event,orderId:lateId,tradeNo:'100003',notifyId:'6',paidAt:new Date(past+60000).toISOString()};
  assert.equal((await call(prefix)).order.state,'EXPIRED');
  await call(checkout,input,{status:409});
  unavailable=true;
  await call(refresh,{order_id:lateId},{status:502});
  unavailable=false;
  await call(checkout,input,{status:409});
  event.status='WAIT_BUYER_PAY';
  assert.equal((await call(refresh,{order_id:lateId})).order.state,'EXPIRED');
  await call(checkout,input,{status:409});
  missing=true;
  assert.equal((await call(refresh,{order_id:lateId})).order.state,'CLOSED');
  missing=false;
  const replacement=(await call(checkout,input)).order.order_id;
  event.status='TRADE_SUCCESS';
  await notify();
  const firstCycle=await call(prefix);
  assert.equal(firstCycle.tier,'MEMBER');
  const latePayment=event;
  event={...event,orderId:replacement,tradeNo:'100004',notifyId:'7',paidAt:new Date().toISOString()};
  await notify();
  event={...latePayment,notifyId:'8',status:'TRADE_CLOSED',refundFen:1990};
  await notify();
  const remaining=await call(prefix);
  assert.equal(remaining.tier,'MEMBER');
  assert.equal(remaining.can_purchase,false);
  assert.equal(remaining.order.order_id,replacement);
  const duration=Date.parse(remaining.period_end)-Date.now();
  assert.ok(duration<=30*86400000 && duration>30*86400000-60000);

  // Exercise the actual signed callback parser, not the fake gateway above.
  const {generateKeyPairSync,sign}=require('node:crypto');
  const app=generateKeyPairSync('rsa',{modulusLength:2048});
  const platform=generateKeyPairSync('rsa',{modulusLength:2048});
  const env={
    ...saleEnv(bob),
    QIYU_CN_MEMBERSHIP_ENABLED:'true',QIYU_CN_ALIPAY_ENABLED:'true',
    QIYU_CN_ALIPAY_ORIGIN:'https://cn.example.test',
    QIYU_CN_ALIPAY_APP_ID:'2026000000000001',QIYU_CN_ALIPAY_SELLER_ID:'2088000000000001',
    QIYU_CN_ALIPAY_PRIVATE_KEY:app.privateKey.export({type:'pkcs8',format:'pem'}),
    QIYU_CN_ALIPAY_PUBLIC_KEY:platform.publicKey.export({type:'spki',format:'pem'})
  };
  const signedHost=await serve(require('../src/production/cn-membership-http').configure(env));
  const opts={as:'bob',host:signedHost};
  const n=(await call('/home-bootstrap',undefined,opts)).notices[0];
  await call('/required-notices/'+n.notice_id+'/displayed',{notice_version:n.notice_version},opts);
  await call('/age/declarations',{adult:true},opts);
  await call('/subscription-trials',{},{...opts,status:201});
  await pool.query("UPDATE subscriptions SET period_start=now()-interval '9 days',period_end=now()-interval '2 days' WHERE account_id=$1",[bob]);
  const [one,two]=await Promise.all([call(checkout,input,opts),call(checkout,input,opts)]);
  assert.equal(one.order.order_id,two.order.order_id);
  const biz=JSON.parse(new URL(one.checkout_url).searchParams.get('biz_content'));
  assert.equal(biz.out_trade_no,one.order.order_id);
  assert.equal(biz.total_amount,'19.90');
  const notifySigned=async (trade_no,trade_status,notify_id,expected=200)=>{
    const fields={app_id:env.QIYU_CN_ALIPAY_APP_ID,seller_id:env.QIYU_CN_ALIPAY_SELLER_ID,
      out_trade_no:biz.out_trade_no,trade_status,trade_no,total_amount:biz.total_amount,notify_type:'trade_status_sync',
      notify_id,gmt_payment:new Date(Date.now()+28800000).toISOString().slice(0,19).replace('T',' '),
      ...(trade_status==='TRADE_CLOSED'?{refund_fee:'19.90'}:{})};
    const raw=Object.keys(fields).sort().map(k=>k+'='+fields[k]).join('&');
    const form=new URLSearchParams({...fields,sign_type:'RSA2',sign:sign('RSA-SHA256',Buffer.from(raw),platform.privateKey).toString('base64')});
    const response=await fetch(signedHost+'/callbacks/payments/cn-alipay',{method:'POST',body:form});
    assert.equal(response.status,expected);
    assert.equal(await response.text(),expected===200?'success':'failure');
  };
  await notifySigned('100004','TRADE_SUCCESS','other-account',409);
  assert.equal((await call(prefix,undefined,opts)).tier,'FREE');
  await notifySigned('100005','TRADE_CLOSED','refunded-before-grant');
  await notifySigned('100005','TRADE_SUCCESS','late-after-refund');
  assert.equal((await call(prefix,undefined,opts)).order.state,'REFUNDED');
  const newOrder=await call(checkout,input,opts);
  biz.out_trade_no=newOrder.order.order_id;
  await Promise.all([notifySigned('100006','TRADE_SUCCESS','signed-ok'),notifySigned('100006','TRADE_SUCCESS','signed-ok')]);
  assert.equal((await call(prefix,undefined,opts)).tier,'MEMBER');
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM payment_events WHERE account_id=$1 AND event_type='PURCHASE_SUCCEEDED'",[bob])).rows[0].n,1);

  await t.test('过期未决单收到矛盾的已签名查询结果时保留原单，只有确认不存在才可重购',async()=>{
    await pool.query("UPDATE subscriptions SET period_start=now()-interval '31 days',period_end=now()-interval '1 day' WHERE account_id=$1 AND state='ACTIVE'",[bob]);
    const id=(await call(checkout,input,opts)).order.order_id;
    await pool.query("UPDATE subscription_orders SET created_at=now()-interval '20 minutes' WHERE order_id=$1",[id]);
    let payload;
    const verifiedProvider=require('../src/providers/cn-alipay').createCnAlipay(env,async()=>{
      const signature=sign('RSA-SHA256',Buffer.from(JSON.stringify(payload)),platform.privateKey).toString('base64');
      return Response.json({alipay_trade_query_response:payload,sign:signature});
    });
    const queryOpts={as:'bob',host:await serve({provider:verifiedProvider,...fixtureSales(bob)})};
    const missing={code:'40004',sub_code:'ACQ.TRADE_NOT_EXIST'};
    for(const data of [{...missing,out_trade_no:randomUUID()},
      {code:'10000',out_trade_no:id,trade_status:'TRADE_CLOSED',trade_no:'100007',
       total_amount:'19.90',refund_fee:'0',send_pay_date:'2026-12-30 00:01:00'}]){
      payload=data;
      await call(refresh,{order_id:id},{...queryOpts,status:502});
      const snapshot=await call(prefix,undefined,queryOpts);
      assert.equal(snapshot.order.order_id,id);
      assert.equal(snapshot.order.state,'EXPIRED');
      assert.equal(snapshot.tier,'FREE');
      await call(checkout,input,{...queryOpts,status:409});
    }
    payload=missing;
    await call(refresh,{order_id:id},queryOpts);
    assert.notEqual((await call(checkout,input,queryOpts)).order.order_id,id);
  });
});
