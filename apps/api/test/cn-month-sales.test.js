'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {startEmailDatabase}=require('./helpers/email-database');
const {createApp}=require('../src/app');
const {PostgresStore}=require('../src/persistence/postgres-store');
const {configure}=require('../src/production/cn-membership-http');
const a=randomUUID(),b=randomUUID();
const config={QIYU_CN_MEMBERSHIP_ENABLED:'true',QIYU_CN_SALES_PAUSED:'false',QIYU_CN_OPERATOR:'本地样本',
  QIYU_CN_SUPPORT_EMAIL:'support@example.test',QIYU_CN_SALE_ACCOUNTS:a,QIYU_CN_DAILY_FEN:'1990'};
const policy=overrides=>configure({...config,...overrides});
const plan={sku:'CN_MONTH_30',mobile:true,disclosure_version:'cn-month-v1'};

test('暂停需显式解除，缺主体、邮箱、名单、合法限额均不接受新购，改主体后必须重新确认',()=>{
  assert.equal(policy().salesPaused,false);
  assert.equal(policy().accounts.has(a),true);
  assert.notEqual(policy().terms.revision,policy({QIYU_CN_OPERATOR:'另一主体'}).terms.revision);
  for(const change of [{QIYU_CN_SALES_PAUSED:undefined},{QIYU_CN_SALES_PAUSED:'FALSE'},
    {QIYU_CN_OPERATOR:''},{QIYU_CN_SUPPORT_EMAIL:'bad@x\nxx'},{QIYU_CN_SALE_ACCOUNTS:''},
    {QIYU_CN_SALE_ACCOUNTS:a+',*'},{QIYU_CN_SALE_ACCOUNTS:a+',user@example.test'},
    {QIYU_CN_DAILY_FEN:'100001'},{QIYU_CN_DAILY_FEN:'1e4'},{QIYU_CN_SINGLE_FEN:'5001'},
    {QIYU_CN_SINGLE_FEN:'1989'}]) assert.equal(policy(change).salesPaused,true);
});
test('日界按北京时间，可能跨日支付时同时预留两天，最后一笔不能超额',()=>{
  const {businessDays,withinLimit}=require('../src/domain/cn-month-sales');
  assert.deepEqual(businessDays(new Date('2031-01-01T15:44:59Z')),['2031-01-01']);
  assert.deepEqual(businessDays(new Date('2031-01-01T15:45:00Z')),['2031-01-01','2031-01-02']);
  assert.deepEqual(businessDays(new Date('2031-01-01T16:00:00Z')),['2031-01-02']);
  const normal=policy({QIYU_CN_DAILY_FEN:undefined});
  assert.ok(withinLimit(normal,49*1990));
  assert.ok(!withinLimit(normal,50*1990));
});
test('指定账号 + 协议同意 + 限额在真实 HTTP 下同时生效，停售不影响本人历史、查单和补发',{timeout:120000},async t=>{
  const pool=await startEmailDatabase(t,{baseline:'current'});
  for(const id of [a,b]){
    await pool.query("INSERT INTO accounts(account_id,age_status) VALUES ($1,'AGE_PASS')",[id]);
    await pool.query("INSERT INTO account_interaction_controls(account_id) VALUES ($1)",[id]);
    await pool.query("INSERT INTO required_notices(account_id,type,notice_version,state,displayed_at) VALUES ($1,'AI_IDENTITY','ai_identity_m1.0','DISPLAYED',now())",[id]);
    await pool.query("INSERT INTO subscriptions(account_id,sku,channel,state,disclosure_version,period_start,period_end) VALUES ($1,'fixture','DEVELOPMENT_TRIAL','EXPIRED','test',now()-interval '8 days',now()-interval '1 day')",[id]);
  }
  const store=new PostgresStore({pool,cnMembershipEnabled:true});
  let signatures=0;
  const provider={checkoutUrl:()=>{signatures++;return 'https://example.invalid/test';},
    queryOrder:async({orderId})=>({orderId,tradeNo:'fixture',notifyId:'fixture',status:'TRADE_SUCCESS',amountFen:1990,refundFen:0,paidAt:new Date().toISOString()})};
  const cfg={...policy(),provider};
  const server=createApp({store,publicProfile:'email-companion',publicRequestPolicy:()=>false,cnMembership:cfg,
    emailSessionReader:{resolveSession:async id=>[a,b].includes(id)?{account_id:id}:null}});
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
  t.after(()=>{server.closeAllConnections();return new Promise(done=>server.close(done));});
  async function call(id,suffix='',body,status=200,key=randomUUID()){
    const r=await fetch('http://127.0.0.1:'+server.address().port+'/api/v1/cn-membership'+suffix,{
      method:body?'POST':'GET',body:JSON.stringify(body),headers:{authorization:'Bearer '+id,'idempotency-key':key,'content-type':'application/json'}});
    const json=await r.json();
    assert.equal(r.status,status,suffix+' '+r.status+' '+json.error?.code);
    if(status===200)assert.equal(r.headers.get('cache-control'),'no-store');
    return json;
  }
  const first=await call(a);
  assert.ok(first.can_purchase);
  assert.equal((await call(b)).can_purchase,false);
  assert.ok(!JSON.stringify(first).includes(b));
  const input={...plan,accepted_terms:first.terms.revision};
  await call(b,'/checkout',input,403);
  await call(a,'/checkout',plan,400);
  await call(a,'/checkout',{...plan,accepted_terms:'0'.repeat(64)},400);
  await call(a,'/checkout',{...input,account_id:b},400);
  assert.equal(signatures,0);
  assert.deepEqual((await call(a,'/orders')).orders,[]);
  const signer=provider.checkoutUrl;
  provider.checkoutUrl=()=>{throw new Error('synthetic signer failure');};
  await call(a,'/checkout',input,500);
  provider.checkoutUrl=signer;
  for(const table of ['cn_month_daily','cn_month_acceptances','cn_month_attempts','subscription_orders']){
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM '+table)).rows[0].n,0);
  }
  const key=randomUUID();
  const {order}=await call(a,'/checkout',input,200,key);
  assert.equal((await call(a,'/checkout',input,200,key)).order.order_id,order.order_id);
  assert.equal((await call(a,'/checkout',{...input,mobile:false})).order.order_id,order.order_id);
  const receipt=await pool.query('SELECT * FROM cn_month_acceptances');
  assert.equal(receipt.rowCount,1);
  assert.deepEqual(receipt.rows[0].terms,first.terms);
  assert.ok(receipt.rows[0].accepted_at);
  cfg.terms=policy({QIYU_CN_OPERATOR:'另一主体'}).terms;
  assert.equal((await call(a)).can_purchase,false);
  await call(a,'/checkout',input,400);
  await call(a,'/checkout',{...input,accepted_terms:cfg.terms.revision},409);
  cfg.terms=first.terms;
  cfg.accounts.add(b);
  assert.equal((await call(b)).can_purchase,false);
  assert.equal((await call(b)).sale_limit_reached,true);
  assert.equal((await call(b,'/checkout',input,409)).error.code,'CN_SALE_LIMIT');
  assert.equal(signatures,3);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM subscription_orders')).rows[0].n,1);
  cfg.accounts.delete(a);
  await call(a,'/checkout',input,403);
  cfg.salesPaused=true;
  await call(b,'/checkout',input,503);
  assert.equal((await call(a,'/refresh',{order_id:order.order_id})).tier,'MEMBER');
  assert.deepEqual((await call(b,'/orders')).orders,[]);
  await call('missing','/orders',undefined,401);
  await call(a,'/orders?page=-1',undefined,400);
  const history=await call(a,'/orders');
  assert.equal(history.orders[0].state,'PAID');
  assert.equal(history.orders[0].order_id,order.order_id);
  assert.equal(history.orders[0].amount_fen,1990);
  assert.deepEqual(history.orders[0].terms,first.terms);
  assert.doesNotMatch(JSON.stringify(history),/key_hash|account_id|trade_no|transaction_ref|checkout_url|seller_id/);
  assert.equal(history.more,false);
  await store.withAccountTransaction(b,async scoped=>{
    assert.equal((await scoped.client.query('SELECT order_id FROM cn_month_acceptances')).rowCount,0);
  });
  // Keep pre-upgrade orders visible without fabricating their consent.
  for(let i=1;i<=10;i++){
    const sub=randomUUID();
    await pool.query("INSERT INTO subscriptions(subscription_id,account_id,sku,channel,state,disclosure_version) VALUES ($1,$2,'CN_MONTH_30','ALIPAY_H5','PENDING','cn-month-v1')",[sub,a]);
    await pool.query("INSERT INTO subscription_orders(order_id,account_id,subscription_id,sku,amount_fen,currency,state,channel,auto_renew,disclosure_version,created_at) VALUES ($1,$2,$3,'CN_MONTH_30',1990,'CNY','CLOSED','ALIPAY_H5',false,'cn-month-v1',now()-$4::int*interval '1 day')",[randomUUID(),a,sub,i]);
  }
  const start=await call(a,'/orders?page=0'),end=await call(a,'/orders?page=1');
  assert.equal(start.orders.length,10);assert.equal(start.more,true);
  assert.equal(end.orders.length,1);assert.equal(end.more,false);
  assert.equal(end.orders[0].terms,null);assert.equal(end.orders[0].accepted_at,null);
  assert.equal(new Set([...start.orders,...end.orders].map(o=>o.order_id)).size,11);
  assert.deepEqual((await call(b,'/orders')).orders,[]);
});
