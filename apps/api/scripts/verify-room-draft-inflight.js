'use strict';
const assert=require('node:assert/strict'),{createApp}=require('../src/app'),{DevelopmentStore}=require('../src/domain/store'),{launchIsolatedBrowser}=require('./isolated-browser');
async function main(){
 for(const key of ['QIYU_ROOMS','QIYU_THREE_CHARACTERS','QIYU_CHARACTER_LIFECYCLE','QIYU_ACTIVITIES'])process.env[key]='enabled';process.env.QIYU_THREE_CHARACTER_ACCOUNTS='acct_dev_alice';
 const server=createApp({store:new DevelopmentStore()});await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin=`http://127.0.0.1:${server.address().port}`;
 const api=async(p,body)=>{const r=await fetch(origin+'/api/v1'+p,{method:body?'POST':'GET',headers:{authorization:'Bearer dev-alice-token','content-type':'application/json','idempotency-key':require('node:crypto').randomUUID()},body:body?JSON.stringify(body):undefined});const data=await r.json();assert.ok(r.ok,JSON.stringify(data));return data;};
 let isolated,release,started;const paused=new Promise(r=>release=r),ready=new Promise(r=>started=r);
 try{
  for(const n of (await api('/required-notices')).notices)await api(`/required-notices/${n.notice_id}/displayed`,{notice_version:n.notice_version});await api('/age/declarations',{date_of_birth:'1990-01-01',confirmed_18_plus:true});for(const name of ['林默','沈知遥'])await api('/characters',{name});
  isolated=await launchIsolatedBrowser({channel:'msedge',headless:true});const page=await isolated.browser.newPage({viewport:{width:402,height:874}});
  await page.route('**/api/v1/rooms/*/messages',async route=>{if(route.request().method()==='POST'){started();await paused;}await route.continue();});
  await page.goto(origin,{waitUntil:'networkidle'});const click=action=>page.locator(`[data-action="${action}"]`).click();await page.getByRole('button',{name:'聊聊今天'}).click();await click('open-chat-menu');await click('room-list');await click('room-create-screen');await page.locator('[data-action="room-select-member"]').nth(0).click();await page.locator('[data-action="room-select-member"]').nth(1).click();await click('room-create');
  const input=page.getByRole('textbox',{name:'房间消息'});await input.fill('第一条');await page.getByLabel('发送到房间').click();await ready;await input.fill('下一条草稿');release();await page.getByText('第一条',{exact:true}).waitFor();await page.waitForTimeout(100);assert.equal(await input.inputValue(),'下一条草稿');console.log('PASS: draft typed during send is preserved');
 }finally{release();if(isolated)await isolated.close();server.closeAllConnections();await new Promise(r=>server.close(r));}
}
if(require.main===module)main().catch(e=>{console.error(e);process.exitCode=1});
