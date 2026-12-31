'use strict';

// Run against a LOCAL domestic candidate after verifying its package manifest.
// No production DSN, merchant configuration, network gateway, model or SMS/SES.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {existsSync, mkdirSync, mkdtempSync} = require('node:fs');
const {join, resolve} = require('node:path');
const {isolatedChrome}=require('./helpers/cn-browser.cjs');
const {fixture,prepare,api,dir}=require('./helpers/cn-month-browser.cjs');

const root=resolve(__dirname,'../../..');
const product='https://cn.example.test';
const base='/api/email-pilot/app/';
const apiPrefix=base+'api/v1/';
const pay='https://openapi.alipay.com/gateway.do';
const random=crypto.randomUUID;
// Simulated payment platform. Both the merchant request and platform response
// are verified with unrelated ephemeral keys.
function gateway() {
  const {createCnAlipay}=api('./src/providers/cn-alipay');
  const pair=()=>crypto.generateKeyPairSync('rsa',{modulusLength:2048});
  const app=pair(), platform=pair();
  const appId='2026000000000001', seller='2088000000000001';
  const canonical=db=>Object.keys(db).sort().map(k=>k+'='+db[k]).join('&');
  const signature=value=>crypto.sign('RSA-SHA256',Buffer.from(value),platform.privateKey).toString('base64');
  function readRequest(url,body) {
    assert.equal(url.origin+url.pathname,pay);
    const fields=Object.fromEntries(url.searchParams);
    if(body) fields.biz_content=body.get('biz_content');
    const {sign,...params}=fields;
    assert.equal(params.app_id,appId);
    assert.equal(params.sign_type,'RSA2');
    assert.ok(crypto.verify('RSA-SHA256',Buffer.from(canonical(params)),app.publicKey,Buffer.from(sign,'base64')));
    return {...params,biz:JSON.parse(params.biz_content)};
  }
  const records=new Map();
  function checkout(url,mobile) {
    const {method,return_url,notify_url,biz}=readRequest(url);
    assert.equal(method,mobile?'alipay.trade.wap.pay':'alipay.trade.page.pay');
    assert.equal(return_url,product+apiPrefix+'cn-membership/return');
    assert.equal(notify_url,product+apiPrefix+'callbacks/payments/cn-alipay');
    assert.equal(biz.total_amount,'19.90');
    assert.equal(biz.product_code,mobile?'QUICK_WAP_WAY':'FAST_INSTANT_TRADE_PAY');
    assert.ok(!records.has(biz.out_trade_no));
    const trade={out_trade_no:biz.out_trade_no,trade_no:String(100000+records.size),
      trade_status:'WAIT_BUYER_PAY',total_amount:biz.total_amount};
    const order={trade,queries:0,return_url};
    records.set(trade.out_trade_no,order);
    return order;
  }
  function paid({trade}) {
    trade.trade_status='TRADE_SUCCESS';
    trade.send_pay_date=new Date(Date.now()+28800000).toISOString().slice(0,19).replace('T',' ');
  }
  async function query(url,init) {
    assert.equal(init.method,'POST');
    const {method,biz}=readRequest(new URL(url),init.body);
    assert.equal(method,'alipay.trade.query');
    const order=records.get(biz.out_trade_no);
    assert.ok(order);
    order.queries++;
    const result={code:'10000',...order.trade};
    return Response.json({alipay_trade_query_response:result,sign:signature(JSON.stringify(result))});
  }
  function notification({trade},refund=false) {
    const {send_pay_date,...baseTrade}=trade;
    const fields={...baseTrade,notify_type:'trade_status_sync',notify_id:random(),
      seller_id:seller,app_id:appId,gmt_payment:send_pay_date,
      ...(refund ? {trade_status:'TRADE_CLOSED',refund_fee:trade.total_amount} : {})};
    return new URLSearchParams({...fields,sign_type:'RSA2',sign:signature(canonical(fields))});
  }
  const provider=createCnAlipay({QIYU_CN_ALIPAY_ENABLED:'true',QIYU_CN_ALIPAY_APP_ID:appId,
    QIYU_CN_ALIPAY_SELLER_ID:seller,QIYU_CN_ALIPAY_ORIGIN:product,
    QIYU_CN_ALIPAY_PRIVATE_KEY:app.privateKey.export({type:'pkcs8',format:'pem'}),
    QIYU_CN_ALIPAY_PUBLIC_KEY:platform.publicKey.export({type:'spki',format:'pem'})
  },query);
  return {provider,checkout,paid,notification};
}

// Only the test server and static candidate are reachable. A real navigation
// to the signed gateway URL is satisfied by an inert local payment page.
async function browserFlow(t,browser,session,env,mobile,shots) {
  const page=await browser.newPage({
    isMobile:mobile,hasTouch:mobile,serviceWorkers:'block',
    viewport:mobile?{width:390,height:844}:{width:1280,height:900},
    userAgent:mobile?'Mozilla/5.0 (Linux; Android 12; Mobile) Chrome/132.0':'Mozilla/5.0 (Windows NT 10.0) Chrome/132.0'
  });
  const errors=[], counts={checkout:0,returned:0};
  let order;
  page.setDefaultTimeout(12000);
  page.on('pageerror',err=>errors.push(err.name));
  await page.addInitScript(({origin,tokens})=>{
    if(location.origin!==origin || localStorage.getItem('qiyu.email.session.v1'))return;
    const data=btoa(JSON.stringify({...tokens,expires_at:Date.now()+tokens.expires_in*1000}));
    localStorage.setItem('qiyu.email.session.v1',JSON.stringify({v:2,encoding:'base64',data}));
  },{origin:product,tokens:session.tokens});
  await page.route('**/*',async route=>{
    const req=route.request(), url=new URL(req.url());
    try {
      if(url.origin+url.pathname===pay) {
        assert.ok(!req.headers().authorization && !req.headers().cookie);
        order=env.provider.checkout(url,mobile);
        return await route.fulfill({contentType:'text/html; charset=utf-8',
          body:'<a href="'+order.return_url+'?trade_status=TRADE_SUCCESS">返回商户</a>'});
      }
      assert.equal(url.origin,product);
      if(url.pathname.startsWith(apiPrefix)) {
        const key=url.pathname.slice(apiPrefix.length);
        const headers={};
        for (const h of ['content-type','accept','authorization','idempotency-key','x-memory-scope']) {
          if(req.headers()[h]) headers[h]=req.headers()[h];
        }
        if(key==='cn-membership/checkout') {
          counts.checkout++;
          assert.ok(headers['idempotency-key']);
          assert.deepEqual(req.postDataJSON(),{mobile,sku:'CN_MONTH_30',disclosure_version:'cn-month-v1',
            accepted_terms:require('./helpers/cn-sale-policy.cjs').fixtureSales().terms.revision});
        }
        const result=await fetch(env.host+url.pathname.slice(base.length-1)+url.search,{
          method:req.method(),headers,body:req.postDataBuffer()??undefined,redirect:'manual'
        });
        const replyHeaders={};
        for(const key of ['content-type','location','cache-control','referrer-policy']){
          if(result.headers.has(key))replyHeaders[key]=result.headers.get(key);
        }
        if(key==='cn-membership/return') {
          assert.equal(result.status,303);
          assert.equal(replyHeaders.location,base+'#cn-membership');
          counts.returned++;
        }else if(!result.ok) errors.push(key.split('/')[0]+' '+result.status);
        return await route.fulfill({status:result.status,headers:replyHeaders,body:Buffer.from(await result.arrayBuffer())});
      }
      const file=url.pathname.startsWith(base)?url.pathname.slice(base.length)||'index.html':url.pathname.slice(1);
      if(/^[a-zA-Z0-9_./-]+$/.test(file) && !file.includes('..')) {
        for(const folder of [join(dir,'web'),join(root,'apps/web')]) {
          if(existsSync(join(folder,file)))return await route.fulfill({path:join(folder,file)});
        }
      }
      return await route.fulfill({status:404});
    } catch(err) {
      errors.push('route '+err.name+' '+(err.code||''));
      await route.abort().catch(()=>{});
    }
  });
  const click=action=>page.locator('[data-action="'+action+'"]:visible').first().click();
  const see=text=>page.getByText(text,{exact:true}).first().waitFor();
  const shot=async status=>{
    assert.ok(await page.locator('.settings-content').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await page.screenshot({path:join(shots,(mobile?'phone':'desktop')+'-'+status+'.png')});
  };
  try {
    await page.goto(product+base);
    await page.locator('#app[data-route=home]').waitFor();
    await click('open-profile');
    await click('open-subscription');
    await click('start-trial');
    await see('现有权益已保留');
    assert.equal((await session.call('cn-membership')).tier,'TRIAL');
    assert.equal(await page.locator('[data-action=membership-review]').count(),0);
    // Advance only this synthetic account's trial, then exercise the actual
    // final free round and 21st-turn admission before and after purchase.
    await env.pool.query("UPDATE subscriptions SET period_start=now()-interval '8 days',period_end=now()-interval '1 day' WHERE account_id=$1 AND state='TRIAL'",[session.id]);
    const day=api('./src/domain/daily-chat-usage').usageDate(new Date());
    await env.pool.query('INSERT INTO daily_chat_usage(account_id,usage_date,chat_rounds) VALUES($1,$2,19) ON CONFLICT(account_id,usage_date) DO UPDATE SET chat_rounds=19',[session.id,day]);
    await session.chat(201);
    assert.equal((await session.chat(429)).error.code,'DAILY_CHAT_LIMIT_REACHED');
    await click('back-chat');
    await click('open-subscription');
    await see('20 / 20');
    await page.getByText('7 天完整体验已开始；不会自动扣费。',{exact:true}).waitFor({state:'hidden'});
    await shot('free');
    await click('membership-review');
    await click('membership-cancel');
    assert.equal(counts.checkout,0);
    await click('membership-review');
    await see('确认购买');
    await see('支付确认后生效，不自动续费。');
    await shot('confirmation');
    assert.ok(await page.locator('[data-action=membership-pay]').isDisabled());
    await page.locator('#cm-agree').check();
    await click('membership-pay');
    await see('返回商户');
    assert.equal(counts.checkout,1);
    assert.equal((await session.call('cn-membership')).order.order_id,order.trade.out_trade_no);
    await page.getByText('返回商户').click();
    await see('刷新支付结果');
    assert.equal(page.url(),product+base);
    assert.equal(counts.returned,1);
    assert.equal(order.queries,1);
    assert.equal((await session.call('cn-membership')).tier,'FREE');
    await shot('pending');
    env.provider.paid(order);
    const valid=env.provider.notification(order);
    const tampered=new URLSearchParams(valid);
    tampered.set('total_amount','0.01');
    await env.notify(tampered,400);
    assert.equal((await session.call('cn-membership')).tier,'FREE');
    if(mobile) {
      await env.notify(valid);
      assert.equal((await session.call('cn-membership')).tier,'MEMBER');
      assert.equal(order.queries,1);
    }
    // Desktop deliberately misses its initial notification. Only a signed
    // query response should be able to grant the purchased cycle.
    await click('membership-refresh');
    await see('20 / 100');
    await see('0 / 20 分钟');
    await click('membership-info');
    await see('0 / 1200');
    await click('membership-close');
    assert.equal(order.queries,2);
    assert.equal(await page.locator('[data-action=membership-review]').count(),0);
    const active=await session.call('cn-membership');
    assert.equal(active.tier,'MEMBER');
    assert.equal(active.order.state,'PAID');
    const cycles=await env.pool.query(
      "SELECT period_start,period_end FROM subscriptions WHERE account_id=$1 AND channel='ALIPAY_H5' AND state='ACTIVE'",[session.id]);
    assert.equal(cycles.rowCount,1);
    const [{period_start,period_end}]=cycles.rows;
    assert.equal(period_end-period_start,30*86400000);
    assert.equal(period_end.toISOString(),active.period_end);
    assert.equal((await session.call('characters')).character_management.active_capacity,3);
    await env.notify(valid);
    assert.equal((await session.call('cn-membership')).period_end,active.period_end);
    await session.chat(201);
    await click('membership-refresh');
    await see('21 / 100');
    await shot('member');
    await click('membership-orders');
    const dialog=page.getByRole('dialog');
    await dialog.getByText('已支付',{exact:true}).waitFor();
    assert.ok((await dialog.textContent()).includes(order.trade.out_trade_no));
    await dialog.getByText('购买时的协议').click();
    await dialog.getByText('退款与售后').waitFor();
    assert.ok(await dialog.locator('.cm-panel').evaluate(el=>{
      const close=document.querySelector('[data-action=membership-close]').getBoundingClientRect();
      return el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().bottom<=close.top &&
        close.bottom<=innerHeight;
    }));
    await shot('orders');
    await click('membership-close');
    await click('membership-help');
    assert.equal(await dialog.locator('a').getAttribute('href'),'mailto:support@example.test');
    await click('membership-close');
    const refund=env.provider.notification(order,true);
    await env.notify(refund);
    await env.notify(refund);
    await env.notify(valid);
    await click('membership-refresh');
    await see('已退款');
    await see('开通会员');
    await see('21 / 20');
    await shot('refunded');
    await click('membership-orders');
    await dialog.getByText('已退款',{exact:true}).waitFor();
    await click('membership-close');
    assert.equal((await session.call('characters')).character_management.active_capacity,1);
    assert.equal((await session.chat(429)).error.code,'DAILY_CHAT_LIMIT_REACHED');
    const {rows}=await env.pool.query(
      'SELECT event_type,count(*)::int AS n FROM payment_events WHERE account_id=$1 GROUP BY event_type ORDER BY event_type',[session.id]);
    assert.deepEqual(rows,[{event_type:'PURCHASE_SUCCEEDED',n:1},{event_type:'REFUND_FULL',n:1}]);
    await click('membership-help');
    await click('membership-complaint');
    await page.locator('#complaint-form').waitFor();
    assert.equal(await page.locator('[name=complaint_kind]').inputValue(),'SERVICE_COMPLAINT');
    assert.equal(await page.locator('[name=complaint_description]').inputValue(),'');
    assert.equal(counts.checkout,1);
    assert.deepEqual(errors,[]);
  } finally {
    if(errors.length)t.diagnostic(errors.join(', '));
    await page.close();
  }
}

test('CNMonth packaged email UI, HTTP, signed payments and PGlite', {timeout:180000}, async t=>{
  const flags=['QIYU_EMAIL_CHARACTER_ARCHIVE','QIYU_THREE_CHARACTERS','QIYU_THREE_CHARACTER_EMAIL_ROLLOUT'];
  for(const key of flags){
    const before=process.env[key];
    process.env[key]='enabled';
    t.after(()=>{if(before===undefined)delete process.env[key];else process.env[key]=before;});
  }
  const output=join(root,'output/cn-membership');
  mkdirSync(output,{recursive:true});
  const shots=mkdtempSync(join(output,'full-flow-'));
  t.diagnostic('Offline evidence '+shots);
  const {browser,close}=await isolatedChrome({channel:'chrome',headless:true,
    args:['--disable-background-networking','--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND']});
  try {
    for(const mobile of [true,false]) {
      await t.test(mobile?'Mobile signed notification, duplicate and refund':'Desktop missing notification, signed query and refund',async t=>{
        // PGlite keeps prepared statements across a reconnect after an idle timeout.
        // An interrupted mobile run must not pollute the desktop checkout.
        const env=await fixture(t,gateway());
        const session=await prepare(env,(mobile?'mobile':'desktop')+'@example.test');
        await browserFlow(t,browser,session,env,mobile,shots);
      });
    }
  } finally {await close();}
});
