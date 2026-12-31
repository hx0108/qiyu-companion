'use strict';
// Pass the email-media --frames output's web/ directory in QIYU_CN_WEB.
// Temporary, isolated Chrome; browser requests are intercepted before networking.
const {test,before,after} = require('node:test');
const assert = require('node:assert/strict');
const {isolatedChrome}=require('./helpers/cn-browser.cjs');
const {join, resolve} = require('node:path');
const {mkdirSync, mkdtempSync, existsSync} = require('node:fs');

const root = resolve(__dirname,'../../..');
const web = resolve(process.env.QIYU_CN_WEB);
const origin = 'http://localhost:47326';
const base = '/api/email-pilot/app/';
const plan = {sku:'CN_MONTH_30', currency:'CNY', price_fen:1990, days:30, auto_renew:false, disclosure_version:'cn-month-v1'};
const order = {order_id:'cn_example_1', state:'PENDING_PAYMENT'};
const terms=require('./helpers/cn-sale-policy.cjs').fixtureSales().terms;
const free = {plan, terms, tier:'FREE', trial_eligible:false, order:null, payment_enabled:true, can_purchase:true,
  usage:{text:{used:7,limit:20},image:{used:0,limit:1},story:{used:2,limit:3}}};
const profile = {character_id:'synthetic',name:'晴',status:'ACTIVE',version:1};
let browser, shots, close;
before(async()=>{
  assert.ok(existsSync(join(web,'index.html')));
  mkdirSync(join(root,'output/cn-membership'),{recursive:true});
  shots=mkdtempSync(join(root,'output/cn-membership/check-'));
  console.log('Offline snapshots',shots);
  ({browser,close}=await isolatedChrome({channel:'chrome',headless:true,
    args:['--disable-background-networking','--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND']}));
});
after(async()=>close?.());

async function site(t, {mobile=false,enabled=true,count=1,initial=free,ua,wrongAmount=false,viewport,art,story=false,failArt=false,queryOutage=false}={}) {
  const page=await browser.newPage({viewport:viewport??(mobile?{width:360,height:682}:{width:1280,height:800}),
    isMobile:mobile,hasTouch:mobile,serviceWorkers:'block',
    userAgent:ua??(mobile?'Mozilla/5.0 (Linux; Android 12; Mobile) Chrome/132.0':'Mozilla/5.0 (Windows NT 10.0) Chrome/132.0')});
  page.setDefaultTimeout(4500);
  const errors=[],requests=[];
  let state=initial, redirected=false;
  const characters=Array.from({length:count},(_,i)=>i?{...profile,character_id:'role'+i,name:'小明'+i}:profile);
  const roles=capacity=>({characters,character_management:{active_capacity:capacity,
    active_count:count,available_slots:Math.max(0,capacity-count),archive_enabled:true,
    archived_characters:[{character_id:'prior',name:'旧角色',version:1}]}});
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(local=>{
    if(location.origin!==local)return;
    const value={access_token:'synthetic',refresh_token:'synthetic',expires_at:Date.now()+1200000};
    localStorage.setItem('qiyu.email.session.v1',JSON.stringify({v:2, encoding:'base64', data:btoa(JSON.stringify(value))}));
  },origin);
  await page.route('**/*',async route=>{
    const req=route.request(), url=new URL(req.url());
    if(url.origin==='https://openapi.alipay.com' && url.pathname==='/gateway.do'){
      assert.ok(!req.headers().authorization);
      assert.ok(!redirected);
      redirected=true;
      return route.fulfill({contentType:'text/html',body:'<a href="'+origin+base+'#cn-membership">Return</a>'});
    }
    if(url.origin!==origin){errors.push('Blocked external request');return route.abort();}
    if(url.pathname.startsWith(base+'api/v1/')){
      const key=url.pathname.slice((base+'api/v1/').length);
      const body=req.postDataJSON();
      requests.push({key,body});
      if(key==='home-bootstrap'){
        const character=characters.find(c=>c.character_id===url.searchParams.get('character_id'))??profile;
        return route.fulfill({json:{
        access:{authentication:'email-otp',enabled:true,public_profile:'email-companion',cn_membership:enabled,story_v2:story},
        character,role_presentation:art?{art_id:character===profile?art:'male-02'}:null,
        ...roles(1),notices:[{state:'DISPLAYED'}],age:{status:'AGE_PASS'},features:{text:true},
        messages:[],assets:[],notifications:[] }});
      }
      if(key==='characters')return route.fulfill({json:roles(3)});
      if(key.startsWith('cn-membership'))assert.equal(req.headers().authorization,'Bearer synthetic');
      if(key==='cn-membership')return route.fulfill({json:state});
      if(key==='cn-membership/orders')return route.fulfill({json:{orders:[],more:false}});
      if(key==='cn-membership/checkout'){
        assert.ok(req.headers()['idempotency-key']);
        assert.deepEqual(body,{sku:plan.sku,disclosure_version:plan.disclosure_version,mobile,accepted_terms:terms.revision});
        state={...free,order};
        const biz={out_trade_no:order.order_id,total_amount:wrongAmount?'39.00':'19.90',subject:'栖语会员 30 天',
          product_code:mobile?'QUICK_WAP_WAY':'FAST_INSTANT_TRADE_PAY'};
        return route.fulfill({json:{order,checkout_url:'https://openapi.alipay.com/gateway.do?method=alipay.trade.'+
          (mobile?'wap':'page')+'.pay&sign_type=RSA2&sign=fixture&biz_content='+encodeURIComponent(JSON.stringify(biz))}});
      }
      if(key==='cn-membership/refresh'){
        assert.deepEqual(body,{order_id:order.order_id});
        if(queryOutage)return route.fulfill({status:502,json:{error:{code:'CN_QUERY_FAILED'}}});
        if(state.order?.state==='EXPIRED'){
          if(requests.filter(r=>r.key===key).length>1)state={...free, order:{...order,state:'CLOSED'}};
        }else if(requests.filter(r=>r.key===key).length>1){
          state={...free,tier:'MEMBER',period_end:'2031-01-31T10:00:00Z', order:{...order,state:'PAID'},can_purchase:false,
            usage:{text:{used:8,limit:100},voice_seconds:{used:125,limit:1200}}};
        }
        return route.fulfill({json:state});
      }
      if(key==='subscription/catalog')return route.fulfill({json:{catalog:{plans:[]}}});
      if(key==='subscriptions/current')return route.fulfill({json:{trial:{state:'CLOSED_TRIAL'}}});
      if(key==='entitlements')return route.fulfill({json:{entitlements:[]}});
      if(/checkout|payment/.test(key))errors.push('Unexpected payment request');
      return route.fulfill({json:{enabled:false,items:[]}});
    }
    const name=url.pathname.startsWith(base)?url.pathname.slice(base.length)||'index.html':url.pathname.slice(1);
    if(failArt && (name.startsWith('portrait-')||name.startsWith('assets/home-v1/')))return route.fulfill({status:404});
    if(/^[\w./-]+$/.test(name) && !name.includes('..')) {
      for(const dir of [web,join(root,'apps/web'),join(root,'output/qiyu-archive-live-20261226/official/web')]){
        const file=join(dir,name);
        if(existsSync(file))return route.fulfill({path:file});
      }
    }
    return route.fulfill({status:404});
  });
  t.after(async()=>{
    if(!t.passed)t.diagnostic(requests.map(r=>r.key).join(', '));
    await page.close();
    assert.deepEqual(errors,[]);
  });
  const click = action=>page.locator('[data-action="'+action+'"]:visible').first().click();
  await page.goto(origin+base);
  await page.locator('#app[data-route=home]').waitFor();
  await click('open-profile');
  return {page,click,requests};
}

const member={...free,tier:'MEMBER',can_purchase:false,period_end:'2027-01-29T06:31:33Z',
  usage:{text:{used:21,limit:100},image:{used:0,limit:5},reading:{used:0,limit:20},
    room:{used:0,limit:90},story:{used:0,limit:20},voice_seconds:{used:0,limit:1200}}};
const phone={width:390,height:844};
for(const active of [false,true])test('C '+(active?'member':'confirmation')+' renders the selected photo, day/night, all rows and actions at phone sizes',async t=>{
  const {page,click,requests}=await site(t,{mobile:true,viewport:phone,initial:active?member:free,art:'female-01'});
  for(const night of [false,true]){
    if(night)await click('toggle-theme');
    await click('open-subscription');
    if(!active)await click('membership-review');
    const img=page.locator('.cm-photo');
    await img.waitFor();
    assert.match(await img.getAttribute('src'),/portrait-female-01-/);
    await img.evaluate(el=>el.decode());
    const name=(night?'night-':'day-')+(active?'active':'buy');
    for(const [width,height] of [[390,844],[320,640],[360,740],[402,874],[430,932]]){
      await page.setViewportSize({width,height});
      const layout=await page.locator('.settings-content').evaluate(el=>{
        const footer=document.querySelector('.cm-actions')?.getBoundingClientRect().top??innerHeight;
        const end=()=>el.lastElementChild.getBoundingClientRect().bottom<=footer+1;
        const fit=end();
        el.scrollTop=el.scrollHeight;
        const reached=end();
        el.scrollTop=0;
        return {fit,reached,wide:el.scrollWidth>el.clientWidth+1,footer};
      });
      await page.screenshot({path:join(shots,name+'-'+width+'.png')});
      assert.ok(!layout.wide&&layout.reached&&layout.footer<=height&&(width<390||layout.fit),name+width+JSON.stringify(layout));
      if(active)assert.ok(await page.locator('.cm-dial').evaluate(dial=>{
        const r=dial.getBoundingClientRect(), text=dial.querySelector('span span').getBoundingClientRect();
        return Math.hypot(text.width/2, text.bottom-r.top-r.height/2)<r.width*0.42;
      }),'The quota label must stay inside the circle at '+width);
    }
    await page.setViewportSize(phone);
    await click('membership-info');
    await page.getByRole('dialog',{name:'权益说明'}).waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await page.getByRole('dialog').count(),0);
    assert.equal(await page.locator('[data-action=membership-info]').evaluate(el=>el===document.activeElement),true);
    await click('back-chat');
    await page.locator('#app[data-route=profile]').waitFor();
  }
  assert.ok(!requests.some(r=>r.key.endsWith('checkout')));
});

test('C uses the new character after selection and survives privacy cover and refresh',async t=>{
  const {page,click,requests}=await site(t,{mobile:true,viewport:phone,count:2,art:'female-01',story:true,initial:member});
  await click('open-subscription');
  const photo=page.locator('.cm-photo');
  await photo.waitFor();
  assert.match(await photo.getAttribute('src'),/portrait-female-01-/);
  await page.locator('[data-qy-cover=hide]:visible').click();
  await page.getByText('画面已隐藏').waitFor();
  assert.equal(await photo.isVisible(),false);
  await page.getByText('显示画面').click();
  await click('back-chat');
  await click('open-character-picker');
  await page.locator('[data-action=select-character][data-character-id=role1]').click();
  await page.locator('#app[data-portrait=male-02]').waitFor();
  await click('open-profile');
  await click('open-subscription');
  await photo.waitFor();
  assert.match(await photo.getAttribute('src'),/portrait-male-02-/);
  await click('membership-refresh');
  await photo.waitFor();
  assert.match(await photo.getAttribute('src'),/portrait-male-02-/);
  await photo.evaluate(el=>el.decode());
  assert.match(await photo.evaluate(el=>el.currentSrc),/portrait-male-02-/);
  await page.screenshot({path:join(shots,'changed-role.png'),animations:'disabled'});
  assert.ok(!requests.some(r=>r.key.endsWith('checkout')));
});
test('C respects the current role’s saved device preference across all seven catalog photos',async t=>{
  const {page,click,requests}=await site(t,{mobile:true,art:'female-02'});
  for(const id of ['original','male-01','male-02','male-03','female-01','female-02','female-03']){
    await page.evaluate(value=>localStorage.setItem('qiyu-portrait-v1:synthetic',value),id);
    await page.reload();
    await page.locator('#app[data-route=home]').waitFor();
    await click('open-profile');
    await click('open-subscription');
    await click('membership-review');
    const img=page.locator('.cm-photo');
    await img.waitFor();
    assert.ok((await img.getAttribute('src')).includes('/portrait-'+id+'-'));
    await img.evaluate(el=>el.decode());
  }
  assert.ok(!requests.some(r=>r.key.endsWith('checkout')));
});
test('C same-role preview replaces failed high resolution and small images',async t=>{
  const {page,click}=await site(t,{mobile:true,art:'female-03',failArt:true});
  await click('open-subscription');
  await click('membership-review');
  await page.locator('.cm-photo[src^="data:image/webp"]').waitFor();
  assert.ok(await page.locator('.cm-photo').evaluate(el=>el.src===getComputedStyle(document.documentElement)
    .getPropertyValue('--qy-preview-female-03').split('"')[1]));
});

for(const mobile of [true,false]){
  test((mobile?'Mobile':'Desktop')+' shows eligibility, confirms once, redirects, reloads server status and supports manual refresh',async t=>{
    const {page,click,requests}=await site(t,{mobile});
    const shot=async key=>{
      assert.equal(await page.locator('.settings-content').evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
      await page.screenshot({path:join(shots,(mobile?'phone-':'desktop-')+key+'.png')});
    };
    await page.getByRole('button',{name:'栖语会员'}).waitFor();
    if(!mobile)await click('toggle-theme');
    await click('open-subscription');
    await page.getByText('7 / 20').waitFor();
    await shot('free');
    await click('membership-review');
    await click('membership-cancel');
    assert.equal(requests.filter(r=>r.key.endsWith('checkout')).length,0);
    await click('membership-review');
    await shot('confirm');
    assert.ok(await page.locator('[data-action=membership-pay]').isDisabled());
    await click('membership-terms');
    await page.getByRole('dialog').getByText('退款与售后').waitFor();
    assert.ok(await page.locator('.cm-panel:visible').evaluate(el=>{
      const close=document.querySelector('[data-action=membership-close]').getBoundingClientRect();
      el.scrollTop=el.scrollHeight;
      const last=el.lastElementChild.getBoundingClientRect();
      return el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().bottom<=close.top &&
        last.bottom<=close.top && close.bottom<=innerHeight;
    }));
    await shot('terms');
    await click('membership-close');
    await page.locator('#cm-agree').check();
    await click('membership-pay');
    await page.getByText('Return').click();
    await page.getByText('刷新支付结果').waitFor();
    assert.equal(page.url(),origin+base);
    await shot('pending');
    await click('membership-refresh');
    await page.getByText('8 / 100').waitFor();
    await shot('active');
    assert.equal(requests.filter(r=>r.key==='characters').length,1);
    assert.equal(await page.locator('[data-action=membership-review]').count(),0);
    assert.equal(requests.filter(r=>r.key.endsWith('checkout')).length,1);
    assert.equal(requests.filter(r=>r.key.endsWith('refresh')).length,2);
    await click('back-chat');
    await page.locator('#app[data-route=profile]').waitFor();
    await click('back-chat');
    await click('open-character-picker');
    await page.getByText('创建新角色').waitFor();
    assert.equal(await page.locator('[data-action=email-restore]').isEnabled(),true);
  });
}
for (const count of [1,2,3]) test('expired account with '+count+' active role(s) can see previous roles; no silent archive or restore',async t=>{
  const {page,click,requests}=await site(t,{count});
  await click('back-chat');
  await click('open-character-picker');
  await page.getByText('切换角色',{exact:true}).waitFor();
  assert.equal(await page.locator('[data-action=select-character]').count(),count);
  assert.equal(await page.locator('[data-action=email-archive]:enabled').count(),count>1 ? count : 0);
  assert.equal(await page.locator('[data-action=email-restore]').isDisabled(),true);
  assert.equal(await page.locator('[data-action=add-character]').count(),0);
  if(count>1)await page.getByText(/已保留原有角色/).waitFor();
  assert.ok(!requests.some(r=>r.key.includes('archive')));
});
test('Huawei browser H5 with inconsistent amount stays on site, confirms the pending order and avoids a second checkout',async t=>{
  const {page,click,requests}=await site(t,{mobile:true,wrongAmount:true,
    ua:'Mozilla/5.0 (Linux; Android 12; HarmonyOS) Mobile HuaweiBrowser/15.0'});
  await click('open-subscription');
  await click('membership-review');
  await page.locator('#cm-agree').check();
  await click('membership-pay');
  await page.getByText('刷新支付结果').waitFor();
  assert.equal(new URL(page.url()).origin,origin);
  assert.equal(requests.filter(r=>r.key.endsWith('checkout')).length,1);
  assert.equal(requests.filter(r=>r.key.endsWith('refresh')).length,1);
  assert.equal(await page.locator('[data-action=membership-pay]').count(),0);
});
test('expired checkout requires a manual provider refresh before repurchase',async t=>{
  const {page,click,requests}=await site(t,{initial:{...free,order:{...order,state:'EXPIRED'}}});
  await click('open-subscription');
  await page.getByText('刷新支付结果').waitFor();
  assert.equal(await page.locator('[data-action=membership-review]').count(),0);
  await click('membership-refresh');
  await page.getByText('刷新支付结果').waitFor();
  assert.equal(await page.locator('[data-action=membership-review]').count(),0);
  await click('membership-refresh');
  await page.getByText('开通会员').waitFor();
  assert.equal(requests.filter(r=>r.key.endsWith('refresh')).length,2);
});
test('when sales pause, an already pending payment can still be checked',async t=>{
  const {page,click}=await site(t,{initial:{...free,order,payment_enabled:false,can_purchase:false,query_enabled:true}});
  await click('open-subscription');
  await page.getByText('刷新支付结果').waitFor();
  assert.equal(await page.locator('[data-action=membership-review]').count(),0);
  await click('membership-refresh');
  await page.getByText('8 / 100').waitFor();
});
test('pending query outage preserves order history and help without offering repayment',async t=>{
  const {page,click,requests}=await site(t,{mobile:true,initial:{...free,order,query_enabled:true},queryOutage:true});
  await click('open-subscription');
  await page.getByText(/暂时无法核实支付/).waitFor();
  await click('membership-orders');
  await page.getByText('暂无购买记录').waitFor();
  await click('membership-close');
  await click('membership-help');
  await page.getByRole('dialog').getByText('站内服务投诉').waitFor();
  await click('membership-close');
  assert.equal(await page.locator('[data-action=membership-review]').count(),0);
  assert.ok(!requests.some(r=>r.key.endsWith('checkout')));
});
test('daily capacity exhausted never offers a payment action',async t=>{
  const {page,click}=await site(t,{mobile:true,initial:{...free,can_purchase:false,sale_limit_reached:true}});
  await click('open-subscription');
  await page.getByText(/今日可售额度不足/).waitFor();
  assert.equal(await page.locator('[data-action=membership-review]').count(),0);
});
test('closed feature retains prior account screen and never calls payment endpoints',async t=>{
  const {page,click,requests}=await site(t,{enabled:false});
  await page.getByRole('button',{name:'试用与可用能力'}).waitFor();
  await click('open-subscription');
  await page.getByText('已自动开通').waitFor();
  assert.ok(!requests.some(r=>r.key.startsWith('cn-membership')));
});
