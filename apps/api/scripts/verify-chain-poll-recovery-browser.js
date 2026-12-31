'use strict';
const assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {createApp}=require('../src/app'),{DevelopmentStore}=require('../src/domain/store'),{launchIsolatedBrowser}=require('./isolated-browser');
(async()=>{
 process.env.QIYU_ACTIVITIES='enabled';process.env.QIYU_THREE_CHARACTERS='enabled';process.env.QIYU_THREE_CHARACTER_ACCOUNTS='acct_dev_alice';
 const store=new DevelopmentStore();let release,entered,calls=0;const pending=new Promise(r=>release=r),started=new Promise(r=>entered=r);
 const server=createApp({store,interactionProviders:{chain:{generator:async()=>{calls++;entered();await pending;return {text:'合成接续'};},moderator:async()=>({allowed:true})}}});await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin=`http://127.0.0.1:${server.address().port}`;let browser;
 const api=async(p,body)=>{const r=await fetch(origin+'/api/v1'+p,{method:body?'POST':'GET',headers:{authorization:'Bearer dev-alice-token','content-type':'application/json','idempotency-key':randomUUID()},body:body?JSON.stringify(body):undefined});const v=await r.json();assert.ok(r.ok,JSON.stringify(v));return v;};
 try{
  for(const n of (await api('/required-notices')).notices)await api(`/required-notices/${n.notice_id}/displayed`,{notice_version:n.notice_version});await api('/age/declarations',{date_of_birth:'1990-01-01',confirmed_18_plus:true});await api('/characters',{name:'合成角色'});
  browser=await launchIsolatedBrowser({channel:'msedge',headless:true});const page=await browser.browser.newPage({viewport:{width:402,height:874}});let pollFailed=false,pollCount=0;await page.route('**/*',async r=>{const url=new URL(r.request().url());if(url.origin!==origin)return r.abort();if(url.pathname.startsWith('/api/v1/companion-jobs/')){pollCount++;if(!pollFailed){pollFailed=true;release();return r.abort('failed');}}return r.continue();});
  await page.goto(origin,{waitUntil:'networkidle'});await page.getByRole('button',{name:'聊聊今天'}).click();await page.locator('[data-action="open-chat-menu"]').click();await page.locator('[data-action="open-activities"]').click();await page.locator('[data-action="start-activity"][data-content-id="chain-dev-v1"]').click();await page.locator('[data-activity-action="START"]').click();const form=page.locator('[data-activity-form="USER_LINE"]');await form.locator('input').fill('合成一句');await form.locator('button').click();await started;
  await page.locator('[role="alert"]').waitFor();await page.getByRole('button',{name:'返回陪伴'}).click();const afterExit=pollCount;await page.waitForTimeout(1800);assert.equal(pollCount,afterExit);await page.locator('[data-action="open-chat-menu"]').click();await page.locator('[data-action="open-activities"]').click();
  await page.getByText('合成接续').waitFor({timeout:15000});assert.equal(pollFailed,true);assert.equal(calls,1);console.log('chain poll stopped on navigation and recovered after reopening');
 }finally{release();if(browser)await browser.close();server.closeAllConnections();await new Promise(r=>server.close(r));}
})().catch(e=>{console.error(e);process.exitCode=1;});
