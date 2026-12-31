'use strict';
// Local, isolated product entry. The CLI never constructs a paid provider.
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {mkdirSync} = require('node:fs');
const path = require('node:path');
const {createApp} = require('../src/app');
const {DevelopmentStore} = require('../src/domain/store');
const {launchIsolatedBrowser} = require('./isolated-browser');

async function seed(origin,{second=false,card}={}) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  async function api(endpoint, body) {
    const response = await fetch(origin + '/api/v1' + endpoint, {
      method: body ? 'POST' : 'GET', redirect: 'error',
      headers: {authorization: 'Bearer dev-alice-token', 'content-type': 'application/json', 'idempotency-key': randomUUID()},
      body: body ? JSON.stringify(body) : undefined
    });
    assert.ok(response.ok, endpoint + ' HTTP ' + response.status);
    return response.json();
  }
  for (const {notice_id,notice_version} of (await api('/required-notices')).notices)
    await api('/required-notices/' + notice_id + '/displayed', {notice_version});
  await api('/age/declarations', {date_of_birth:'1990-01-01',confirmed_18_plus:true});
  const firstRole={name:'林屿'};
  if(card){
    const {fields}=require('../src/role-creation/content/catalog-v3').find(c=>c.template_id===card);
    const {name,personality,expression_style,hard_boundaries}=fields;
    Object.assign(firstRole,{name,persona:{personality,expression_style,hard_boundaries}});
  }
  const first=(await api('/characters',firstRole)).character;
  if (second) await api('/characters',{name:'陆野'});
  return first;
}

const endings = [
  ['ticket','flip shop read sample send','写给昨天的信'],
  ['ticket','offer train listen blank keep','不存在的终点'],
  ['ticket','flip window skip sample send','那句迟到的话'],
  ['ticket','look split join blank keep','一人一半'],
  ['island','clock map trace verify','消失的展馆'],
  ['island','count sea watch leave','海的镜子'],
  ['island','count shade both verify','第三位值守员'],
  ['photo','platform write merge sign','我们的第一张说明牌'],
  ['photo','roof separate finish unsigned','两张无名纸条']
];

async function visit(origin, {shots=false,live=false,matrix=false,extended=false,closed=false,fixture}={}) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  const browser = await launchIsolatedBrowser({channel:'chrome',headless:true});
  try {
    const context = await browser.browser.newContext({viewport:{width:402,height:874},serviceWorkers:'block'});
    const page = await context.newPage();
    const errors = [], requests = [], storyAssets = new Set();
    page.setDefaultTimeout(live?30000:6500);
    page.on('pageerror', e => errors.push(e.name));
    if (!live) page.on('response',async response=>{
      if (!response.url().includes('/story-runs/')) return;
      const result=await response.json().catch(()=>null);
      if (result?.error_code || !response.ok()) console.log('Offline command status',response.status(),result?.error_code || result?.error?.code);
    });
    await page.route('**/*', route => {
      const req = route.request();
      if (new URL(req.url()).origin !== origin) return route.abort();
      if (/\/(?:story-ui\.js|story\.css|assets\/story-covers\.png)$/.test(new URL(req.url()).pathname)) storyAssets.add(new URL(req.url()).pathname);
      if (req.url().includes('/story-runs')) requests.push(req.postData() || '');
      return route.continue();
    });
    const shot = async key => {
      if (!shots || live) return;
      const folder = path.resolve(__dirname,'../../../output/playwright/story-product');
      mkdirSync(folder,{recursive:true});
      await page.screenshot({path:path.join(folder,key+'.png')});
    };
    const button = (action,value) => page.locator('[data-story="'+action+'"]'+(value?'[data-value="'+value+'"]':'')+':not([inert] *)');
    const click = (action,value) => button(action,value).first().click();
    const ready = () => page.locator('.story-root[data-busy="false"]').waitFor();
    const choose = async value => {
      await ready();
      if (await button('expand').count()) await click('expand');
      if (!await button('choose',value).count() && await button('group').count()) await click('group');
      await click('choose',value);
      await ready();
    };
    async function verifyRoutes() {
      const start=requests.length;
      let paths=0;
      for (const style of ['GUIDED','FREE']) for (const [book,options,ending] of endings) {
        await click('preview',book);
        await click('styles');
        await click('style',style);
        await click('start');
        await ready();
        assert.equal(await button('expand').count(),style==='FREE'?1:0);
        for (const choice of options.split(' ')) {
          await choose(choice);
          if (await button('confirm').count()) { await click('confirm'); await ready(); }
        }
        await button('ending').waitFor();
        assert.equal(await button('send').count(),0);
        await click('ending');
        await ready();
        assert.equal(await page.locator('.st-ending h2').innerText(),ending);
        await click('catalog');
        await ready();
        paths++;
        console.log('Local theatre path verified',style,book,ending);
      }
      const turns=requests.slice(start).filter(Boolean).map(s=>JSON.parse(s)).filter(b=>b.kind);
      assert.ok(turns.length>70 && turns.every(b=>b.generation_ceiling===0),'纯按钮路线不能要求生成');
      return paths;
    }
    await page.goto(origin,{waitUntil:'networkidle'});
    await shot('home');
    await page.getByRole('button',{name:'聊聊今天'}).click();
    assert.equal(storyAssets.size,0,'用户主动打开剧场前不加载剧场资源');
    assert.equal(requests.length,0,'打开剧场前不读取故事内容');
    if (closed) {
      assert.equal(await page.locator('[data-action="open-story"]').count(),0);
      assert.deepEqual(errors,[]);
      return {closed:true,storyAssets:storyAssets.size};
    }
    assert.equal(await page.locator('[data-action="open-story"]').count(),1);
    await page.locator('.bottom-nav [data-action="open-story"]').click();
    await button('preview','ticket').waitFor();
    await ready();
    assert.equal(await button('preview').count(),3);
    assert.equal(await page.locator('.story-root').getAttribute('data-live'),String(live));
    await shot('catalog');
    await page.waitForLoadState('networkidle');
    assert.equal(storyAssets.size,3);
    await click('preview','ticket');
    await click('styles');
    await click('style',live?'FREE':'GUIDED');
    await shot('preview');
    await click('start');
    await click('close');
    assert.equal(requests.filter(Boolean).length,0,'拒绝不开局');
    await click('start');
    await click('grant');
    await button('send').waitFor();
    await shot('stage');
    const field = page.locator('[data-story-text="line"]');
    await field.fill('云'.repeat(501));
    await click('send');
    await page.locator('.story-error').waitFor();
    assert.equal((await field.inputValue()).length,501);
    await field.fill('雨下得好大，能先陪我在这里听一会儿吗？');
    const start = Date.now();
    await click('send');
    await ready();
    assert.equal(await field.inputValue(),'','合成对白应已提交');
    await button('retry').waitFor();
    const firstReplyMs=Date.now()-start;
    if (live) {
      assert.equal(await button('expand').count(),1);
      assert.ok((await page.locator('.st-ta p').last().innerText()).trim());
      assert.deepEqual(errors,[]);
      return {firstReplyMs,live,interactions:1};
    }
    const pendingDraft = '窗外的树叶好像在跳舞。';
    let unblock;
    const barrier=new Promise(resolve=>{unblock=resolve;});
    await page.route('**/story-runs/*/turns',async route=>{
      await barrier;
      await route.continue();
    },{times:1});
    await field.fill(pendingDraft);
    const delayed=page.waitForResponse(r=>r.url().endsWith('/turns'));
    await click('send');
    await click('stop');
    await ready();
    unblock();
    assert.equal((await delayed).status(),409,'迟到提交不启动生成');
    assert.equal(await field.inputValue(),pendingDraft);
    assert.equal(await page.locator('.st-msg').getByText(pendingDraft,{exact:true}).count(),0,'未受理的文字只留在输入框');
    await field.fill('');
    await click('retry');
    await ready();
    await click('edit');
    const editor=page.locator('[data-story-text="editor"]');
    await editor.fill('听着风声，我都快睡着了。');
    await click('submit');
    await ready();
    await page.locator('.st-msg').getByText('听着风声，我都快睡着了。',{exact:true}).waitFor();
    if(extended){
      await field.fill('这局我们把车票叫作「雨签」。');
      await click('send');
      await ready();
      await click('clues');
      await click('named');
      await click('confirm');
      await ready();
      await click('clues');
      await page.getByText('雨签',{exact:true}).waitFor();
      await click('locate');
      assert.match(await page.locator('.st-msg:focus').innerText(),/把车票叫作/);
    }
    await click('clues');
    await click('alias');
    await editor.fill('星'.repeat(25));
    await click('submit');
    await page.locator('.story-error').waitFor();
    await editor.fill('星'.repeat(24));
    await click('submit');
    await click('confirm');
    await ready();
    await click('clues');
    await page.getByRole('dialog').getByText('星'.repeat(24),{exact:true}).waitFor();
    assert.equal(await page.locator('.st-me').getByText('星'.repeat(24),{exact:true}).count(),1);
    await page.getByRole('dialog').getByText('查看约定原句',{exact:true}).waitFor();
    await click('forget');
    await click('proceed');
    await ready();
    await click('mode');
    await click('style','FREE');
    await button('expand').waitFor();
    await choose('look');
    await choose('split');
    await shot('decision');
    await click('decline');
    await ready();
    await choose('split');
    if (fixture) {
      fixture.advanceMinutes(11);
      const expiry=page.waitForResponse(r=>r.url().endsWith('/actions') && r.status()===409);
      await click('confirm');
      const refusal=await (await expiry).json();
      assert.equal(refusal.error.code,'PROPOSAL_EXPIRED');
      await ready();
      assert.equal(await button('confirm').count(),0,'过期确认卡必须消失');
      await page.getByText('选择已过期，请重新核对。',{exact:true}).waitFor();
      await click('clues');
      await page.getByText('一张完整的车票',{exact:true}).waitFor();
      await click('close');
      await choose('split');
    }
    await click('confirm');
    await ready();
    await choose('join');
    await choose('blank');
    await choose('keep');
    await click('confirm');
    await button('ending').waitFor();
    assert.equal(await field.count(),0);
    await click('ending');
    await click('save');
    await ready();
    await page.getByText('纪念卡已保存',{exact:true}).waitFor();
    await shot('ending');
    await click('journals');
    await click('journal');
    await editor.fill('把那一夜的雨声记在这里。');
    await click('submit');
    await page.locator('.story-error').waitFor();
    await page.locator('input[data-source]').first().check();
    await click('submit');
    await ready();
    await page.getByText('把那一夜的雨声记在这里。',{exact:true}).waitFor();
    await click('journal');
    await editor.fill('雨声和半张车票。');
    await click('submit');
    await ready();
    await click('locate');
    assert.equal(await page.locator('.st-msg:focus').count(),1);
    await click('ending');
    await click('fork');
    await click('proceed');
    await ready();
    await click('pause');
    await page.locator('.bottom-nav [data-action="open-story"]').click();
    await click('read');
    await click('resume');
    await ready();
    await click('menu');
    await click('end');
    await click('proceed');
    await ready();
    await click('catalog');
    await page.setViewportSize({width:320,height:568});
    await click('preview','photo');
    await click('identity','布展者');
    await click('start');
    await choose('rain');
    await choose('separate');
    await click('work');
    await page.locator('[data-story-text="editor"]').fill('未递出纸条测试标记');
    await click('close');
    await click('discard');
    if(extended){
      await click('work');
      await editor.fill('墙边的雨像一小串铃声。');
      await click('improvise');
      await ready();
      await page.locator('.st-ta').getByText(/谢谢你给我看/).waitFor();
      assert.equal(await button('work').count(),0);
    }
    await choose('finish');
    await choose('unsigned');
    await click('confirm');
    await button('ending').waitFor();
    assert.ok(!requests.some(s=>s.includes('未递出纸条测试标记')));
    await click('catalog');
    await click('preview','island');
    await click('start');
    await choose('count');
    await shot('narrow');
    assert.equal(await page.locator('.story-root').evaluate(e=>e.scrollWidth>e.clientWidth),false);
    await choose('sea');
    await choose('both');
    await choose('verify');
    await click('confirm');
    await button('ending').waitFor();
    await click('catalog');
    await click('archive');
    await ready();
    assert.ok(await button('read').count()>=4);
    await shot('archive');
    await click('tab','cards');
    assert.equal(await button('read').count(),1);
    await click('tab','entries');
    assert.equal(await button('read').count(),1);
    await click('read');
    await page.getByText('雨声和半张车票。',{exact:true}).waitFor();
    await click('remove-entry');
    await click('proceed');
    await ready();
    assert.equal(await button('remove-entry').count(),0);
    await click('close');
    await click('catalog');
    await ready();
    await page.setViewportSize({width:402,height:874});
    const matrixPaths=matrix ? await verifyRoutes() : 0;
    if (extended) {
      await click('exit');
      const appAction=action=>page.locator('[data-action="'+action+'"]').first().click();
      const activity=action=>page.locator('[data-activity-action="'+action+'"]').first().click();
      await appAction('open-chat-menu');
      await appAction('open-activities');
      await page.getByRole('button',{name:/二选一/}).first().click();
      await activity('START');
      await activity('PAUSE');
      await page.locator('[data-activity-action="RESUME"]').waitFor();
      await appAction('open-chat');
      await page.locator('.bottom-nav [data-action="open-story"]').click();
      await click('preview','ticket');
      await click('start');
      await click('activity');
      await activity('RESUME');
      await activity('CANCEL');
      await page.locator('[data-action="activity-selection"]').waitFor();
      await appAction('open-chat');
      await page.locator('.bottom-nav [data-action="open-profile"]').click();
      await page.locator('[data-action="toggle-theme"]').click();
      await page.locator('.bottom-nav [data-action="open-home"]').click();
      await page.locator('[data-action="open-story"]').click();
      await ready();
      await shot('night');
      await click('roles');
      assert.equal(await button('switch').count(),2);
      await page.locator('[data-story="switch"][aria-pressed="false"]').click();
      await ready();
      await button('preview','ticket').waitFor();
      assert.equal(await button('read').count(),0,'换角不显示旧角色的存档');
      await click('preview','ticket');
      await click('start');
      await ready();
      await click('menu');
      await click('pause-chat');
      await appAction('open-chat-menu');
      await appAction('open-activities');
      await page.getByRole('button',{name:'回到栖语剧场'}).click();
      await click('read');
      await click('resume');
      await ready();
      await page.setViewportSize({width:320,height:670});
      await field.focus();
      await page.setViewportSize({width:320,height:350});
      await field.fill('我想先听听你的想法。');
      const beforeIme=requests.length;
      await field.dispatchEvent('keydown',{key:'Enter',isComposing:true});
      assert.equal(requests.length,beforeIme,'输入法组字确认不应发出请求');
      await shot('keyboard');
      for (const selector of ['send','pause']) {
        const box=await button(selector).boundingBox();
        assert.ok(box && box.y>=0 && box.y+box.height<=350 && box.x>=0 && box.x+box.width<=320,'短屏可操作 '+selector);
      }
      await page.setViewportSize({width:402,height:874});
      // Lose just the original HTTP response after the real local server accepted it.
      // The UI must look up this exact key, never issue another generation.
      let sends=0,lookups=0;
      page.on('request',req=>{if(req.url().endsWith('/turns'))sends++;if(req.url().endsWith('/lookup'))lookups++;});
      await page.route('**/story-runs/*/turns',async route=>{
        const response=await route.fetch({maxRetries:0,maxRedirects:0});
        assert.equal(response.status(),202);
        await route.abort();
      },{times:1});
      await field.press('Enter');
      await ready();
      await page.locator('.st-msg').getByText('我想先听听你的想法。',{exact:true}).waitFor();
      assert.deepEqual({sends,lookups},{sends:1,lookups:1});
      await click('kind');
      await field.fill('云'.repeat(500));
      await click('send');
      await ready();
      assert.equal(await field.inputValue(),'');
      assert.ok((await page.locator('.st-me').last().innerText()).includes('云'.repeat(500)));
      await click('advance');
      await ready();
      await click('menu');
      await click('restart');
      await click('close');
      assert.ok(await page.locator('.st-me').count()>0);
      await click('menu');
      await click('restart');
      await click('proceed');
      await ready();
      assert.equal(await page.locator('.st-me').count(),0);
      await choose('flip');
      await choose('shop');
      await choose('read');
      await click('work');
      await editor.fill('一束灯光，留给明天。');
      await click('submit');
      await ready();
      await choose('send');
      await page.locator('.st-decision').getByText(/一束灯光/).waitFor();
      await click('decline');
      await ready();
      await click('menu');
      await click('block');
      await click('proceed');
      await ready();
      assert.equal(await button('send').count(),0);
      await click('reuse');
      await click('proceed');
      await ready();
      await click('resume');
      await ready();
      await click('menu');
      await click('permissions');
      await click('revoke');
      await click('proceed');
      await ready();
      await click('read');
      await ready();
      assert.equal(await button('send').count(),0,'撤权后不能继续发送');
      await click('menu');
      await click('delete');
      await click('close');
      await click('menu');
      await click('delete');
      await click('proceed');
      await ready();
      await click('tab','archive');
      assert.equal(await button('read').count(),1,'仅保留已结束的一局');
      await click('nav','story');
      await ready();
      await click('exit');
      await page.locator('.bottom-nav [data-action="open-assets"]').click();
      await page.locator('[data-action="story-archive"]').click();
      await ready();
      await button('tab','entries').waitFor();
      if (fixture) {
        fixture.disableText();
        await click('nav','story');
        await ready();
        await click('preview','ticket');
        await page.getByText(/文字互动权限未开启/).waitFor();
        assert.equal(await button('start').count(),0,'缺文字权限只能浏览预览');
      }
    }
    assert.deepEqual(errors,[]);
    return {live,firstReplyMs,stories:3,matrixPaths,extended,errors};
  } catch (error) {
    // A subsequent browser cleanup failure must not hide the original local assertion.
    if (!live) console.error('Local theatre assertion',error.message);
    throw error;
  } finally {
    try {
      for (const context of browser.browser.contexts()) await context.close();
    } finally { await browser.close(); }
  }
}

async function runStoryBrowser({channel=null,shots=false,matrix=false,extended=false}={}) {
  process.env.QIYU_ACTIVITIES='enabled';
  process.env.QIYU_THREE_CHARACTERS='enabled';
  process.env.QIYU_THREE_CHARACTER_ACCOUNTS='acct_dev_alice';
  const store=new DevelopmentStore();
  let offset=0;
  const fixture=extended && !channel ? {
    advanceMinutes(minutes) { offset+=minutes*60000; },
    disableText() { store.storyTextDisabled=true; }
  } : null;
  const server=createApp({store,storyV2:{channel,clock:()=>Date.now()+offset}});
  if (extended && !channel) {
    const disabled=createApp({store:new DevelopmentStore()});
    await new Promise(r=>disabled.listen(0,'127.0.0.1',r));
    try {
      const origin='http://127.0.0.1:'+disabled.address().port;
      await seed(origin);
      console.log(await visit(origin,{closed:true}));
    } finally {
      disabled.closeAllConnections();
      await new Promise(r=>disabled.close(r));
    }
  }
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  try {
    const origin='http://127.0.0.1:'+server.address().port;
    await seed(origin,{second:extended && !channel});
    return await visit(origin,{live:!!channel?.live,shots,matrix,extended,fixture});
  } finally {
    server.closeAllConnections();
    await new Promise(r=>server.close(r));
  }
}
module.exports={runStoryBrowser,visit,seed};
if (require.main===module) runStoryBrowser({shots:process.argv.includes('--shots'),matrix:process.argv.includes('--matrix'),extended:process.argv.includes('--extended')}).then(console.log).catch(e=>{console.error(e);process.exitCode=1;});
