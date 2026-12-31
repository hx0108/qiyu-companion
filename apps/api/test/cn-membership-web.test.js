'use strict';
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');

let ui;
before(async () => {
  const web = resolve(__dirname, '../../../development/.email-release/candidate/apps/web');
  const source = readFileSync(resolve(web, 'cn-membership.js'));
  ui = await import('data:text/javascript;base64,' + source.toString('base64'));
});
const plan = { sku:'CN_MONTH_30', currency:'CNY', price_fen:1990, days:30, auto_renew:false, disclosure_version:'cn-month-v1' };
const terms=require('./helpers/cn-sale-policy.cjs').fixtureSales().terms;
const free = { tier:'FREE', trial_eligible:false, period_end:null, plan, order:null,terms,
  can_purchase:true, payment_enabled:true, usage:{text:{used:6,limit:20}} };
const pending = {order_id:'test001', state:'PENDING_PAYMENT'};
const view = (extra={}, options={}) => ui.membershipView({...free,...extra}, options);

test('未同意、未配置或协议异常不能下单，售后和订单查询独立于销售资格',async()=>{
  const review=view({},{confirming:true});
  assert.match(review,/type="checkbox"/);
  assert.doesNotMatch(review,/type="checkbox"[^>]*checked/);
  assert.match(review,/membership-pay" disabled/);
  assert.match(review,/会员协议与退款规则/);
  assert.match(view({payment_enabled:false,can_purchase:false}),/购买记录.*联系客服/s);
  for(const value of [null,{}, {...terms,revision:'bad'}, {...terms,version:'unknown'}]){
    assert.doesNotMatch(view({terms:value}),/membership-review/);
  }
  let sent=false;
  await assert.rejects(ui.membershipCheckout(async()=>{sent=true;},free,{ua:'Desktop',confirming:true}));
  assert.equal(sent,false);
});

test('C card uses actual daily and cycle values, including seconds, and Beijing expiry',()=>{
  const usage={text:{used:37,limit:100},image:{used:3,limit:5},reading:{used:1,limit:20},
    room:{used:13,limit:90},story:{used:2,limit:20},voice_seconds:{used:125,limit:1200}};
  const html=view({tier:'MEMBER',usage,period_end:'2030-12-31T17:08:09Z'});
  const text=html.replace(/<[^>]*>/g,'');
  for(const snippet of ['生效中','2031.01.01','01:08:09','今日用量','37 / 100','3 / 5','1 / 20','本期用量',
    '13 / 90','2 / 20','2 分 5 秒 / 20 分钟','125 / 1200'])assert.ok(text.includes(snippet),snippet);
  assert.doesNotMatch(html,/membership-(pay|review)/);
  assert.match(view({}, {confirming:true}),/19\.90/);
});

test('C card never invents balances, zero limits, dates or a payment action on missing member data',()=>{
  const html=view({tier:'MEMBER',period_end:null,usage:{text:{used:5,limit:0},image:{used:-1,limit:5}}});
  assert.match(html,/暂不可用/);
  assert.doesNotMatch(html,/NaN|Invalid Date|Infinity|5 \/ 0|-1 \/ 5|2027|membership-(review|pay)/);
  assert.match(view({tier:'MEMBER',usage:{voice_seconds:{used:0,limit:1200}}}).replace(/<[^>]*>/g,''),/0 \/ 20 分钟/);
});

test('eligible free account sees current usage and a separate confirmation step, never guessed balances', () => {
  const html = view();
  assert.match(html,/19\.9/);
  assert.match(html,/30 天/);
  assert.match(html,/不自动续费/);
  assert.match(html,/6 \/ 20/);
  assert.match(html,/membership-review/);
  assert.doesNotMatch(html,/membership-pay/);
  const review = view({}, {confirming:true});
  assert.match(review,/支付宝/);
  assert.match(review,/32 万.*token/i);
  assert.match(review,/单次最多 15 分钟/);
  assert.match(review,/membership-pay/);
  assert.match(review,/membership-cancel/);
  assert.doesNotMatch(view({usage:null}),/6 \/ 20/);
});
test('a retained trial, unclaimed trial, active month, disabled checkout, Android WebView and ArkWeb cannot purchase', () => {
  for (const tier of ['CLOSED_TRIAL','TRIAL','MEMBER']) {
    const html = view({tier, period_end:'2031-01-31T10:00:00Z'});
    assert.doesNotMatch(html,/membership-(review|pay)/);
    if (tier!=='CLOSED_TRIAL') assert.match(html,/2031/);
  }
  assert.match(view({trial_eligible:true} ),/start-trial/);
  for (const overrides of [{trial_eligible:true},{can_purchase:false},{payment_enabled:false},
    {plan:{...plan, price_fen:3900}},{plan:{...plan, auto_renew:true}},{plan:null}]) {
    assert.doesNotMatch(view(overrides,{confirming:true}),/membership-(review|pay)/);
  }
  for (const ua of ['Mozilla/5.0 (Phone; OpenHarmony 6.0) ArkWeb/4.1','Mozilla/5.0 (Android; wv)']) {
    assert.doesNotMatch(view({}, {ua, confirming:true}),/membership-(review|pay)/);
  }
});
test('pending, refunded and expired orders do not claim activation; users can check status manually', () => {
  const awaiting = view({order:pending});
  assert.match(awaiting,/membership-refresh/);
  assert.match(awaiting,/待确认/);
  for (const state of ['EXPIRED','CLOSED','REFUNDED']) {
    const html=view({order:{...pending,state}});
    assert.doesNotMatch(html,/会员已生效/);
    assert.match(html, /已过期|已关闭|已退款/);
    if (state==='EXPIRED') assert.doesNotMatch(html,/membership-review/);
  }
});
test('Android-compatible Huawei Browser can confirm H5 while embedded Harmony and messaging clients stay blocked', async()=>{
  const ua='Mozilla/5.0 (Linux; Android 12; HarmonyOS) Mobile HuaweiBrowser/15.0';
  assert.match(view({}, {ua,confirming:true}),/membership-pay/);
  for(const embedded of [ua+' ArkWeb/4.1',ua+' MicroMessenger/8.0',ua.replace('HarmonyOS)','HarmonyOS; wv)'),
    'Mozilla/5.0 (Phone; OpenHarmony) HuaweiBrowser/15.0']) {
    assert.doesNotMatch(view({}, {ua:embedded,confirming:true}),/membership-(review|pay)/);
  }
  const url=checkoutLink(true);
  assert.equal(await ui.membershipCheckout(async(path,options)=>{
    assert.equal(options.body.mobile,true);
    return {order:pending,checkout_url:url};
  },free,{ua,key:'mobile-order',confirming:true,agreed:true}),url);
});
test('Huawei mobile system browser with both OpenHarmony and ArkWeb can pay, embedded variants remain blocked',async()=>{
  const ua='Mozilla/5.0 (Linux; Android 12; Phone; OpenHarmony 5.0) Chrome/132.0 Mobile Safari/537.36 ArkWeb/4.1 HuaweiBrowser/15.0';
  assert.match(view({}, {ua}),/membership-review/);
  assert.match(view({}, {ua,confirming:true}),/membership-pay/);
  const url=checkoutLink(true);
  assert.equal(await ui.membershipCheckout(async(path,options)=>{
    assert.equal(options.body.mobile,true);
    return {order:pending,checkout_url:url};
  },free,{ua,key:'phone',confirming:true,agreed:true}),url);
  for(const other of [ua.replace('HuaweiBrowser/15.0',''),ua.replace('Mobile',''),ua+'; wv',
      ua+' WebView',ua+' MicroMessenger/8',ua.replace('Android','unknown')]){
    assert.doesNotMatch(view({}, {ua:other,confirming:true}),/membership-(review|pay)/);
  }
});
function checkoutLink(mobile, fields={}) {
  const biz={out_trade_no:pending.order_id,subject:'栖语会员 30 天',total_amount:'19.90',
    product_code:mobile?'QUICK_WAP_WAY':'FAST_INSTANT_TRADE_PAY',...fields};
  return 'https://openapi.alipay.com/gateway.do?method=alipay.trade.'+(mobile?'wap':'page')+
    '.pay&sign_type=RSA2&sign=test&biz_content='+encodeURIComponent(JSON.stringify(biz));
}
test('checkout rejects inconsistent signed payload fields and duplicate URL parameters before leaving the site', async ()=>{
  for(const mobile of [true,false]){
    const pay=url=>ui.membershipCheckout(async()=>({order:pending,checkout_url:url}),free,
      {ua:mobile?'Android Mobile':'Desktop',key:'order-test',confirming:true,agreed:true});
    const url=checkoutLink(mobile);
    assert.equal(await pay(url),url);
    for(const change of [{out_trade_no:'unrelated'},{total_amount:'39.00'},{subject:'其他商品'},
      {product_code:mobile?'FAST_INSTANT_TRADE_PAY':'QUICK_WAP_WAY'}]) {
      await assert.rejects(pay(checkoutLink(mobile,change)));
    }
    for(const wrong of [url+'&method=other',url+'&biz_content=other',url+'#other',url.split('&biz_content=')[0]]) {
      await assert.rejects(pay(wrong));
    }
  }
});
test('cancelled disclosure, invalid URLs and mismatched orders never lead to the payment site', async () => {
  const goodUrl=checkoutLink(false);
  const snapshot = {...free,order:pending};
  const good = {order:pending, checkout_url:goodUrl};
  const options = {confirming:true,ua:'Desktop',key:'sample-key',agreed:true};
  const fake = result => async(path, payload) => {
    assert.equal(path,'/cn-membership/checkout');
    assert.equal(payload.method,'POST');
    assert.equal(payload.idempotent,options.key);
    assert.deepEqual(payload.body,{sku:plan.sku,disclosure_version:plan.disclosure_version,mobile:false,accepted_terms:terms.revision});
    return result;
  };
  assert.equal(await ui.membershipCheckout(fake(good),snapshot,options),goodUrl);
  await assert.rejects(ui.membershipCheckout(fake(good),snapshot,{...options,confirming:false}));
  await assert.rejects(ui.membershipCheckout(fake({...good,order:{...pending,order_id:'other'}}),snapshot,options));
  for (const url of ['javascript:alert(0)','https://openapi.alipay.com@evil.example/gateway.do',
    'http://openapi.alipay.com/gateway.do','https://openapi.alipay.com/other-path']) {
    await assert.rejects(ui.membershipCheckout(fake({...good,checkout_url:url}),snapshot,options));
  }
});
