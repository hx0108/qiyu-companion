'use strict';
// Isolated synthetic browser acceptance: no environment provider factories or real microphone.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const {createApp}=require('../src/app');
const {DevelopmentStore}=require('../src/domain/store');
const {MediaEntitlementService}=require('../src/domain/media-entitlement-service');
const {launchIsolatedBrowser}=require('./isolated-browser');
function wav(seconds=1){const b=Buffer.alloc(44+32000*seconds);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(16000,24);b.writeUInt32LE(32000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(b.length-44,40);for(let i=0;i<(b.length-44)/2;i++)b.writeInt16LE(Math.round(Math.sin(i*2*Math.PI*440/16000)*2000),44+i*2);return b;}
async function main(){
 const memberCount=process.argv.includes('--three')?3:2;
 for(const key of ['QIYU_ROOMS','QIYU_ROOM_CALLS','QIYU_THREE_CHARACTERS','QIYU_CHARACTER_LIFECYCLE','QIYU_ACTIVITIES'])process.env[key]='enabled';
 process.env.QIYU_THREE_CHARACTER_ACCOUNTS='acct_dev_alice';
 const output=path.resolve(__dirname,'../../../output/playwright');fs.mkdirSync(output,{recursive:true});
 const mic=path.join(output,'room-voice-synthetic-mic.wav');fs.writeFileSync(mic,wav(2));
 const store=new DevelopmentStore(),subscription={subscription_id:'room-browser-fixture',account_id:'acct_dev_alice',state:'ACTIVE',period_end:new Date(Date.now()+86400000).toISOString()};store.subscriptions.set(subscription.subscription_id,subscription);
 new MediaEntitlementService({store}).grantSubscriptionCycle({subscription,product:{image_quota:1,tts_minutes:10,asr_minutes:10},sourceEventId:'room-browser-grant'});
 let asrCalls=0;const generated=[];
 const server=createApp({store,roomVoiceResolver:({characterId})=>({voice_id:`synthetic-${characterId}`,authorization_version:1,authorized:true,review_status:'APPROVED'}),roomMediaProviders:{asrTranscriber:async()=>{asrCalls++;return{text:'我们聊聊周末去公园的计划。',usage:{seconds:1}};},generator:async input=>{generated.push(input.speaker_id);return{text:`这是第${generated.length}位角色的合成语音回复。我们可以一起去公园。`,usage:{input_tokens:10}};},moderator:async()=>({allowed:true}),ttsGenerator:async()=>({asset:{bytes:wav(2),mime_type:'audio/wav'},duration_seconds:2})}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin=`http://127.0.0.1:${server.address().port}`;
 const api=async(p,body)=>{const r=await fetch(origin+'/api/v1'+p,{method:body?'POST':'GET',headers:{authorization:'Bearer dev-alice-token','content-type':'application/json','idempotency-key':randomUUID()},body:body?JSON.stringify(body):undefined});const data=await r.json();assert.equal(r.ok,true,JSON.stringify(data));return data;};
 let isolated,page;const errors=[],requests=[],checks=[];
 try{
  for(const n of (await api('/required-notices')).notices)await api(`/required-notices/${n.notice_id}/displayed`,{notice_version:n.notice_version});
  await api('/age/declarations',{date_of_birth:'1990-01-01',confirmed_18_plus:true});
  for(const name of ['林默','沈知遥','许星澄'].slice(0,memberCount))await api('/characters',{name});
  isolated=await launchIsolatedBrowser({channel:'msedge',headless:true,args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream',`--use-file-for-fake-audio-capture=${mic}`,'--autoplay-policy=no-user-gesture-required']});
  const context=await isolated.browser.newContext({viewport:{width:402,height:874},permissions:['microphone']});
  await context.addInitScript(()=>{window.__roomQa={tracks:[],ended:0};const original=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);navigator.mediaDevices.getUserMedia=async(...args)=>{const stream=await original(...args);window.__roomQa.tracks.push(...stream.getTracks());return stream;};const AudioOriginal=window.Audio;window.Audio=function(...args){const audio=new AudioOriginal(...args);audio.addEventListener('ended',()=>window.__roomQa.ended++);return audio;};window.Audio.prototype=AudioOriginal.prototype;});
  page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});page.on('response',r=>{if(r.url().includes('/api/v1/'))requests.push({path:new URL(r.url()).pathname,status:r.status()});});
  await page.route('**/*',route=>new URL(route.request().url()).origin===origin||route.request().url().startsWith('blob:')?route.continue():route.abort());
  await page.goto(origin,{waitUntil:'networkidle'});
  const click=action=>page.locator(`[data-action="${action}"]`).click();
  await page.getByRole('button',{name:'聊聊今天'}).click();await click('open-chat-menu');await click('room-list');await click('room-create-screen');
  for(let i=0;i<memberCount;i++)await page.locator('[data-action="room-select-member"]').nth(i).click();await click('room-create');
  await page.locator('input[aria-label="房间消息"]').fill('我现在想自杀');
  await page.locator('[aria-label="发送到房间"]').click();
  await page.getByText(/紧急/).first().waitFor({timeout:10000});
  assert.equal(store.companionRoomTurns.size,0);assert.equal([...store.companionRoomMessages.values()].length,0);
  console.log(JSON.stringify({crisisVisible:true,roomTurns:store.companionRoomTurns.size,messages:store.companionRoomMessages.size}));
  await page.reload({waitUntil:'networkidle'});
  await page.getByRole('button',{name:'聊聊今天'}).click();await click('open-chat-menu');await click('room-list');await click('room-detail');
  await page.locator('input[aria-label="房间消息"]').fill('今天天气不错');await page.locator('[aria-label="发送到房间"]').click();
  await page.getByText(/安全响应仍在进行中/).first().waitFor({timeout:10000});assert.equal(store.companionRoomTurns.size,0);assert.equal(store.companionRoomMessages.size,0);
  console.log(JSON.stringify({reloadSafetyVisible:true,roomTurns:store.companionRoomTurns.size,messages:store.companionRoomMessages.size}));
 }catch(error){if(page){await page.screenshot({path:path.join(output,`room-voice-${memberCount}-failure.png`),fullPage:true}).catch(()=>{});console.error((await page.locator('body').innerText()).slice(0,6000));}console.error(JSON.stringify({errors,requests}));throw error;}
 finally{if(isolated)await isolated.close();server.closeAllConnections();await new Promise(r=>server.close(r));}
}
if(require.main===module)main().catch(error=>{console.error(error);process.exitCode=1;});
module.exports={main};

