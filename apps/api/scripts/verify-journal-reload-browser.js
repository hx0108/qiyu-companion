'use strict';
const assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {createApp}=require('../src/app'),{launchIsolatedBrowser}=require('./isolated-browser');
async function main(){
 for(const key of ['QIYU_ROOMS','QIYU_JOURNAL','QIYU_ACTIVITIES','QIYU_THREE_CHARACTERS'])process.env[key]='enabled';process.env.QIYU_THREE_CHARACTER_ACCOUNTS='acct_dev_alice';
 let release,called;const started=new Promise(r=>called=r),gate=new Promise(r=>release=r);let calls=0;
 const server=createApp({interactionProviders:{room:{generator:async()=>({text:'一起去公园。'}),moderator:async()=>({allowed:true})},journal:{generator:async input=>{calls++;called();await gate;return input.sources.map(s=>({kind:'FACT',text:s.text,source_keys:[`${s.source_type}:${s.source_id}`]}));},moderator:async()=>({allowed:true})}}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin=`http://127.0.0.1:${server.address().port}`;
 const api=async(p,body)=>{const r=await fetch(origin+'/api/v1'+p,{method:body?'POST':'GET',headers:{authorization:'Bearer dev-alice-token','content-type':'application/json','idempotency-key':randomUUID()},body:body?JSON.stringify(body):undefined});const v=await r.json();assert.ok(r.ok,JSON.stringify(v));return v;};
 let isolated;try{
  for(const n of (await api('/required-notices')).notices)await api(`/required-notices/${n.notice_id}/displayed`,{notice_version:n.notice_version});await api('/age/declarations',{date_of_birth:'1990-01-01',confirmed_18_plus:true});for(const name of ['林默','沈知遥'])await api('/characters',{name});
  isolated=await launchIsolatedBrowser({channel:'msedge',headless:true});const page=await isolated.browser.newPage({viewport:{width:402,height:874}});const errors=[];page.on('pageerror',e=>errors.push(e.message));await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());const click=a=>page.locator(`[data-action="${a}"]`).click();
  async function roomList(){await page.getByRole('button',{name:'聊聊今天'}).click();await click('open-chat-menu');await click('room-list');}
  await page.goto(origin,{waitUntil:'networkidle'});await roomList();await click('room-create-screen');await page.locator('[data-action="room-select-member"]').nth(0).click();await page.locator('[data-action="room-select-member"]').nth(1).click();await click('room-create');await page.locator('[name="room_message"]').fill('周末一起去公园散步。');await page.getByRole('button',{name:'发送到房间'}).click();await page.locator('.room-log .room-message').first().waitFor();await click('room-journal');await click('journal-sources');await page.locator('[data-journal-source]').first().check();await click('journal-generate');await started;await page.reload({waitUntil:'networkidle'});await roomList();await page.locator('[data-action="room-detail"]').first().click();await click('room-journal');await page.getByText('正在整理手记…').waitFor();release();await page.locator('[data-journal-paragraph]').first().waitFor({timeout:15000});assert.equal(calls,1);assert.deepEqual(errors,[]);console.log('PASS: journal active task recovered after reload and completed once');
 }finally{release?.();if(isolated)await isolated.close();await server.interactionRuntime.drain();server.closeAllConnections();await new Promise(r=>server.close(r));}
}
if(require.main===module)main().catch(e=>{console.error(e);process.exitCode=1;});
