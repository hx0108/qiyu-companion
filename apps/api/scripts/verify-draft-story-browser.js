'use strict';
const assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {createApp}=require('../src/app'),{DevelopmentStore}=require('../src/domain/store'),{launchIsolatedBrowser}=require('./isolated-browser');
(async()=>{
 process.env.QIYU_ACTIVITIES='enabled';process.env.QIYU_THREE_CHARACTERS='enabled';process.env.QIYU_THREE_CHARACTER_ACCOUNTS='acct_dev_alice';
 const store=new DevelopmentStore(),server=createApp({store});await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin=`http://127.0.0.1:${server.address().port}`;let browser;
 const api=async(p,body)=>{const r=await fetch(origin+'/api/v1'+p,{method:body?'POST':'GET',headers:{authorization:'Bearer dev-alice-token','content-type':'application/json','idempotency-key':randomUUID()},body:body?JSON.stringify(body):undefined});const v=await r.json();assert.ok(r.ok,JSON.stringify(v));return v;};
 try{
  for(const n of (await api('/required-notices')).notices)await api(`/required-notices/${n.notice_id}/displayed`,{notice_version:n.notice_version});
  await api('/age/declarations',{date_of_birth:'1990-01-01',confirmed_18_plus:true});await api('/characters',{name:'合成角色'});
  browser=await launchIsolatedBrowser({channel:'msedge',headless:true});const page=await browser.browser.newPage({viewport:{width:402,height:874}});await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  await page.goto(origin,{waitUntil:'networkidle'});await page.getByRole('button',{name:'聊聊今天'}).click();await page.locator('[data-action="open-chat-menu"]').click();await page.locator('[data-action="open-activities"]').click();await page.locator('[data-action="start-activity"][data-content-id="rain-bookstore"]').click();
  for(let i=0;i<4;i++){const a=page.locator('[data-activity-action="CHOOSE"]').first();await a.waitFor();const version=await page.locator('[data-activity-version]').getAttribute('data-activity-version');await a.click();await page.waitForFunction(v=>document.querySelector('[data-activity-version]')?.getAttribute('data-activity-version')!==v,version);}
  await page.getByText('本次活动已完成。').waitFor();const activity=[...store.companionActivities.values()][0];assert.equal(activity.state,'COMPLETED');assert.equal(activity.domain,'FICTION');assert.equal(activity.content.review_status,'DRAFT_REQUIRES_CONTENT_REVIEW');console.log('draft story browser: completed, draft and fiction preserved');
 }finally{if(browser)await browser.close();server.closeAllConnections();await new Promise(r=>server.close(r));}
})().catch(e=>{console.error(e);process.exitCode=1;});
