'use strict';
// Disposable synthetic backend; no external provider or production data.
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {createApp}=require('../src/app');
const {DevelopmentStore}=require('../src/domain/store');
const {launchIsolatedBrowser}=require('./isolated-browser');
async function main(){
 for(const key of ['QIYU_ROOMS','QIYU_THREE_CHARACTERS','QIYU_CHARACTER_LIFECYCLE','QIYU_ACTIVITIES'])process.env[key]='enabled';
 process.env.QIYU_THREE_CHARACTER_ACCOUNTS='acct_dev_alice';
 let release,started;const blocked=new Promise(r=>{release=r;}),ready=new Promise(r=>{started=r;});
 const store=new DevelopmentStore();
 const server=createApp({store,interactionProviders:{room:{generator:async()=>({text:'unused'}),moderator:async()=>({allowed:true}),streamingGenerator:async(input,push)=>{assert.ok(JSON.stringify(input).includes('合成共享来源'));await push('浏览器合成片段');started();await blocked;return{text:'浏览器合成片段'};}}}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin=`http://127.0.0.1:${server.address().port}`;
 const api=async(p,body)=>{const r=await fetch(origin+'/api/v1'+p,{method:body?'POST':'GET',headers:{authorization:'Bearer dev-alice-token','content-type':'application/json','idempotency-key':randomUUID()},body:body?JSON.stringify(body):undefined});const data=await r.json();assert.ok(r.ok,JSON.stringify(data));return data;};
 let isolated;try{
  for(const n of (await api('/required-notices')).notices)await api(`/required-notices/${n.notice_id}/displayed`,{notice_version:n.notice_version});
  await api('/age/declarations',{date_of_birth:'1990-01-01',confirmed_18_plus:true});
  for(const name of ['林默','沈知遥'])await api('/characters',{name});
  isolated=await launchIsolatedBrowser({channel:'msedge',headless:true});const context=await isolated.browser.newContext({viewport:{width:402,height:874}});const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
  let disconnect=false;
  await page.route('**/*',route=>{const url=new URL(route.request().url());return url.origin!==origin||(disconnect&&url.pathname.endsWith('/events'))?route.abort():route.continue();});await page.goto(origin,{waitUntil:'networkidle'});
  const click=action=>page.locator(`[data-action="${action}"]`).click();await page.getByRole('button',{name:'聊聊今天'}).click();await click('open-chat-menu');await click('room-list');await click('room-create-screen');await page.locator('[data-action="room-select-member"]').nth(0).click();await page.locator('[data-action="room-select-member"]').nth(1).click();await click('room-create');
  await page.getByRole('textbox',{name:'房间消息'}).waitFor();const room=[...store.companionRooms.values()][0];assert.ok(room);
  store.conversations.set('synthetic-origin',{conversation_id:'synthetic-origin',account_id:'acct_dev_alice',character_id:room.participant_ids[0]});
  store.messages.set('synthetic-source',{message_id:'synthetic-source',conversation_id:'synthetic-origin',actor:'USER',text:'合成共享来源',version:1});
  const grant=(await api('/share-grants',{source_type:'MESSAGE',source_id:'synthetic-source',expected_source_version:1,target_room_id:room.room_id})).grant;
  await page.getByRole('textbox',{name:'房间消息'}).fill('你好');await page.getByLabel('发送到房间').click();let timer;try{await Promise.race([ready,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(`stream did not start: ${JSON.stringify([...store.companionRoomTurns.values()])}`)),8000);})]);}finally{clearTimeout(timer);}await page.locator('.room-preview').getByText('浏览器合成片段').waitFor({timeout:8000});
  disconnect=true;await page.locator('.room-preview').waitFor({state:'detached',timeout:8000});
  disconnect=false;await page.locator('.room-preview').getByText('浏览器合成片段').waitFor({timeout:8000});
  await api(`/share-grants/${grant.grant_id}/revoke`,{expected_version:1});await page.locator('.room-preview').waitFor({state:'detached',timeout:8000});
  assert.equal([...store.companionRoomMessages.values()].filter(m=>m.actor==='CHARACTER').length,0);release();await server.interactionRuntime.drain();
  assert.equal([...store.companionRoomMessages.values()].filter(m=>m.actor==='CHARACTER').length,0);assert.deepEqual(errors,[]);console.log('PASS: simulated disconnect and recovery; shared-source revocation clears preview; late result not committed; no page errors');
 }finally{release();await server.interactionRuntime.drain();if(isolated)await isolated.close();server.closeAllConnections();await new Promise(r=>server.close(r));}
}
if(require.main===module)main().catch(error=>{console.error(error);process.exitCode=1;});
