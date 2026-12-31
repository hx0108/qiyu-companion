'use strict';
// Run with QIYU_ESBUILD_MODULE pointing at the locally installed email builder.
// No network listeners. The candidate UI uses a fresh Chrome profile and its
// requests are intercepted by the in-memory DevelopmentStore session.
const { test,before,after }=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const { chromium }=require('playwright-core');
const { session }=require('./support/memory-v41-session');

const root=path.resolve(__dirname,'../../..');
const roots=['development/.email-release/candidate/apps/web','apps/web'].map(file=>path.join(root,file));
const origin='http://localhost:47326';
const prefix='/api/email-pilot/app/';
const base=origin+prefix;
let browser,bundle;
before(async()=>{
  const esbuild=require(process.env.QIYU_ESBUILD_MODULE || 'esbuild');
  const build=await esbuild.build({entryPoints:[path.join(roots[0],'app.js')],format:'esm',bundle:true,minify:true,write:false,
    plugins:[{name:'email-overlay',setup(b){
      b.onResolve({filter:/^\.\//},args=>{
        for (const folder of roots) {
          const file=path.resolve(folder,args.path.split('?')[0]);
          if (file.startsWith(folder+path.sep) && fs.existsSync(file)) return {path:file};
        }
        throw Error('Email module missing '+args.path);
      });
    }}]});
  bundle=Buffer.from(build.outputFiles[0].contents);
  browser=await chromium.launch({channel:'chrome',headless:true,
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']});
});
after(async()=>browser?.close());

async function site(t,s,roles=[s.role]) {
  const page=await browser.newPage({viewport:{width:390,height:844},serviceWorkers:'block'});
  page.setDefaultTimeout(5000);
  const calls=[], errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('dialog',dialog=>dialog.accept());
  await page.addInitScript(()=>{
    const value={access_token:'synthetic-v41',refresh_token:'synthetic-v41',expires_at:Date.now()+1200000};
    if(!localStorage.getItem('qiyu.email.session.v1'))localStorage.setItem('qiyu.email.session.v1',JSON.stringify({v:2,encoding:'base64',data:btoa(JSON.stringify(value))}));
  });
  // The synthetic account has no production mailbox. Assemble just the login
  // envelope from actual scoped reads and simulate the existing companion flags.
  async function home(id) {
    const character=roles.find(r=>r.character_id===id) || roles[0];
    const role=character.character_id;
    const c=(await s.api('conversations')).conversations.filter(c=>c.character_id===role && c.status==='OPEN').at(-1);
    const memory_preference=await s.api('privacy/automatic-memory'+(c?'?conversation_id='+c.conversation_id:''));
    const messages=c?(await s.api('conversations/'+c.conversation_id+'/messages?limit=50')).messages:[];
    const assets=(await s.api('relationship-assets?character_id='+role)).assets;
    return {character,characters:roles,conversation:c?{...c,memory_mode:memory_preference.memory_mode}:null,
      character_management:{active_capacity:3,available_slots:3-roles.length,archive_enabled:true,archived_characters:[]},
      notices:[{notice_id:'fixture',state:'DISPLAYED'}],age:{status:'AGE_PASS'},features:{text:true},
      access:{authentication:'email-otp',enabled:true,public_profile:'email-companion'},
      messages,assets,memory_preference,notifications:[]};
  }
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin){errors.push('Blocked external request');return route.abort();}
    if(url.pathname.startsWith(prefix+'api/v1/')){
      const resource=url.pathname.slice((prefix+'api/v1/').length);
      const name=resource.split('/').map(p=>p.length>30?'[id]':p).join('/');
      const method=req.method();
      calls.push(method+' '+name);
      try {
        if(resource==='home-bootstrap')return await route.fulfill({json:await home(url.searchParams.get('character_id'))});
        if(resource==='privacy/trial-behavior')return await route.fulfill({json:{enabled:false}});
        if(resource==='rooms/catalog')return await route.fulfill({json:{enabled:false,items:[]}});
        if (method==='POST' && /^conversations\/[^/]+\/messages$/.test(resource)) {
          assert.equal(req.headers()['x-memory-scope'],'v4.1');
        }
        const {status,data}=await s.request(resource+url.search,req.postDataJSON(),method,req.headers()['idempotency-key']);
        if(status>=400)errors.push(method+' '+name+' '+status+' '+data?.error?.code);
        if(typeof data==='string')return await route.fulfill({status,body:data,contentType:'text/event-stream'});
        return await route.fulfill({status,json:data});
      } catch(e) {errors.push(name+' '+e.message.slice(0,120));return route.abort();}
    }
    const file=url.pathname.slice(prefix.length)||'index.html';
    if(file==='app.js')return route.fulfill({body:bundle,contentType:'text/javascript'});
    if(url.pathname.startsWith(prefix) && /^(?:[\w-]+\.css|index\.html)$/.test(file)) {
      for (const folder of roots) {
        const candidate=path.join(folder,file);
        if(fs.existsSync(candidate))return route.fulfill({path:candidate});
      }
    }
    return route.fulfill({status:404});
  });
  t.after(async()=>{
    if (!t.passed) t.diagnostic('Observed '+calls.join(', ')+'; errors '+errors.join(', '));
    await page.close();
    assert.deepEqual(errors,[]);
  });
  const select=async character=>{
    await page.goto(base+'?character_id='+encodeURIComponent(character.character_id));
    await page.locator('#app[data-route="chat"] #message-form').waitFor();
  };
  const act=async name=>page.locator('[data-action="'+name+'"]:visible').first().click();
  const idle=async()=>page.locator('#app[aria-busy="true"]').waitFor({state:'hidden'});
  await select(roles[0]);
  return {page,select,act,idle,calls};
}

test('Chrome: reference correction stays with an earlier reply, switch back, clear this role and release its pause',async t=>{
  const s=await session(t);
  await s.enroll();
  await s.send('我喜欢喝咖啡');
  const coffee=await s.send('我喜欢喝什么？');
  await s.send('我喜欢游泳');
  const other=(await s.api('characters',{name:'小池'})).character;
  await s.send('我喜欢喝茶',await s.open(other.character_id));
  const {page,select,act,idle}=await site(t,s,[s.role,other]);
  const assets=async role=>(await s.api('relationship-assets?character_id='+role.character_id)).assets;
  const original=page.locator('[data-message-id="'+coffee.assistant_message.message_id+'"] .album-reply');
  await original.click();
  await act('open-memory-refs');
  await page.locator('.m41 [data-action=close-memory-refs]:focus').waitFor();
  await page.keyboard.press('Escape');
  assert.ok(await original.evaluate(el=>el===document.activeElement));
  await original.click();
  await act('open-memory-refs');
  await page.getByRole('button',{name:'记错了',exact:true}).click();
  await idle();
  const restricted=await assets(s.role);
  assert.ok(restricted.some(a=>a.display_text.includes('咖啡')&&a.usage_state==='SUPPRESSED'));
  assert.ok(restricted.some(a=>a.display_text.includes('游泳')&&a.usage_state==='ACTIVE'));
  await select(other);await act('open-assets');
  await page.locator('.m41-record').first().waitFor();
  assert.doesNotMatch(await page.locator('.m41-page').innerText(),/咖啡/);
  await select(s.role);await act('open-assets');
  await page.locator('.m41-record summary').filter({hasText:'咖啡'}).click();
  await page.locator('[data-op="RESTORE"]').click();await idle();
  assert.ok((await assets(s.role)).every(a=>a.usage_state==='ACTIVE'));
  await act('open-data');
  await page.locator('.m41 summary').filter({hasText:'清除记忆'}).click();
  await page.locator('[data-op="CHARACTER"]').click();await idle();
  assert.equal((await assets(s.role)).length,0);
  assert.equal((await assets(other)).length,1);
  await act('m41-controls');await idle();
  await page.getByText('角色已暂停',{exact:true}).waitFor();
  await act('m41-release');await idle();
  assert.equal((await s.api('memory-controls?character_id='+s.role.character_id)).controls.length,0);
  await s.send('我喜欢喝牛奶');
  assert.equal((await assets(s.role)).length,1);
});

test('Chrome: scoped grant, temporary chat, resume and a single visible SSE presentation acknowledgement',async t=>{
  const s=await session(t);
  const {page,act,idle,select,calls}=await site(t,s);
  await act('open-chat-menu');await act('open-data');
  await page.locator('.m41 summary').filter({hasText:'选择记忆范围'}).click();
  await page.locator('[data-m41-category][value="Q7"]').check();
  await act('m41-grant');await idle();
  assert.deepEqual((await s.preference()).allowed_categories,['Q7']);
  await act('m41-mode');await idle();
  await select(s.role);
  await page.locator('.memory-banner.m41').filter({hasText:'临时聊天'}).waitFor();
  await act('m41-mode');await idle();
  await s.send('下次继续改简历第二段');
  await s.open();
  await select(s.role);
  const presentation=page.waitForResponse(res=>res.url().endsWith('/memory-presentation'));
  await page.locator('#message-form textarea').fill('我回来了');
  await page.locator('#message-form').evaluate(form=>form.requestSubmit());
  assert.equal((await presentation).status(),200);
  await idle();
  assert.equal(calls.filter(path=>path.endsWith('/memory-presentation')).length,1);
  assert.equal((await s.api('relationship-assets')).assets[0].opportunity_state,'PRESENTED');
  await select(s.role);
  assert.equal(calls.filter(path=>path.endsWith('/memory-presentation')).length,1);
  await act('open-assets');
  await page.locator('.m41-record summary').click();
  const later=new Date(Date.now()+86400000);
  later.setSeconds(0,0);
  const parts=await page.evaluate(t=>{
    const date=new Date(t);
    return new Date(t-date.getTimezoneOffset()*60000).toISOString().slice(0,16);
  },later.valueOf());
  await page.locator('[data-m41-date]').fill(parts);
  await page.locator('[data-op=RESCHEDULE]').click();await idle();
  await page.locator('.m41-record summary').click();
  await page.getByText(/接续时间　/).waitFor();
  assert.equal((await s.api('relationship-assets')).assets[0].value.scheduled_at,later.toISOString());
  await page.locator('[data-op=COMPLETE]').click();await idle();
  await page.locator('.m41-record summary').filter({hasText:'已完成'}).waitFor();
  assert.equal((await s.api('relationship-assets')).assets[0].task_state,'DONE');
});
