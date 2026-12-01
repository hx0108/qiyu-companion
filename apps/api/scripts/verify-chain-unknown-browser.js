'use strict';
const assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {createApp}=require('../src/app'),{DevelopmentStore}=require('../src/domain/store'),{launchIsolatedBrowser}=require('./isolated-browser');
(async()=>{
 process.env.QIYU_ACTIVITIES='enabled';process.env.QIYU_THREE_CHARACTERS='enabled';process.env.QIYU_THREE_CHARACTER_ACCOUNTS='acct_dev_alice';
 const store=new DevelopmentStore();let release,entered,calls=0;const pending=new Promise(r=>release=r),started=new Promise(r=>entered=r);
 const server=createApp({store,interactionProviders:{chain:{generator:async()=>{calls++;entered();await pending;return {text:'合成迟到文本'};},moderator:async()=>({allowed:true})}}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin=`http://127.0.0.1:${server.address().port}`;let browser;
 const api=async(p,body)=>{const r=await fetch(origin+'/api/v1'+p,{method:body?'POST':'GET',headers:{authorization:'Bearer dev-alice-token','content-type':'application/json','idempotency-key':randomUUID()},body:body?JSON.stringify(body):undefined});const v=await r.json();assert.ok(r.ok,JSON.stringify(v));return v;};
 try{
  for(const n of (await api('/required-notices')).notices)await api(`/required-notices/${n.notice_id}/displayed`,{notice_version:n.notice_version});await api('/age/declarations',{date_of_birth:'1990-01-01',confirmed_18_plus:true});await api('/characters',{name:'合成角色'});
  browser=await launchIsolatedBrowser({channel:'msedge',headless:true});const page=await browser.browser.newPage({viewport:{width:402,height:874}}),errors=[];let polls=0;page.on('pageerror',e=>errors.push(e.message));await page.route('**/*',r=>{const url=new URL(r.request().url());if(url.origin!==origin)return r.abort();if(url.pathname.startsWith('/api/v1/companion-jobs/'))polls++;return r.continue();});
  await page.goto(origin,{waitUntil:'networkidle'});await page.getByRole('button',{name:'聊聊今天'}).click();await page.locator('[data-action="open-chat-menu"]').click();await page.locator('[data-action="open-activities"]').click();await page.locator('[data-action="start-activity"][data-content-id="chain-dev-v1"]').click();await page.locator('[data-activity-action="START"]').click();const form=page.locator('[data-activity-form="USER_LINE"]');await form.locator('input').fill('合成一句');await form.locator('button').click();await started;
  await page.locator('[data-activity-action="PAUSE"]').click();await page.getByText('已暂停，进度已保留。').waitFor();await page.locator('[data-activity-action="RESUME"]').click();await page.getByText('角色接续结果未知，请退出本次活动。').waitFor();assert.equal(calls,1);await page.locator('[data-activity-action="CANCEL"]').click();await page.getByText('已退出本次活动。').waitFor();const afterCancel=polls;release();await page.waitForTimeout(1800);assert.equal(polls,afterCancel);assert.equal(calls,1);assert.deepEqual(errors,[]);console.log('chain unknown: shown, exit works, polling stops and no second call');
 }finally{release();if(browser)await browser.close();server.closeAllConnections();await new Promise(r=>server.close(r));}
})().catch(e=>{console.error(e);process.exitCode=1;});
