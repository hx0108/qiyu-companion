'use strict';
const assert=require('node:assert/strict');
const {startInteractionPreview}=require('./start-interaction-preview');
const {launchIsolatedBrowser}=require('./isolated-browser');
(async()=>{
 const {server,origin}=await startInteractionPreview({port:0});let browser;
 try{
  browser=await launchIsolatedBrowser({channel:'msedge',headless:true});
  const context=await browser.browser.newContext({viewport:{width:402,height:874}}),page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  await page.goto(origin,{waitUntil:'networkidle'});
  await page.getByRole('button',{name:'聊聊今天'}).click();
  await page.locator('[data-action="open-chat-menu"]').click();
  await page.locator('[data-action="open-activities"]').click();
  for(const [id,action] of [['choice-dev-v1','ANSWER'],['clues-dev-v1','REVEAL'],['chain-dev-v1','USER_LINE']]){
   await page.locator(`[data-action="start-activity"][data-content-id="${id}"]`).click();
   await page.locator('[data-activity-action="START"]').click();
   await page.locator('[data-activity-action="PAUSE"]').click();
   await page.getByText('已暂停，进度已保留。').waitFor();
   await page.reload({waitUntil:'networkidle'});
   await page.getByRole('button',{name:'聊聊今天'}).click();
   await page.locator('[data-action="open-chat-menu"]').click();
   await page.locator('[data-action="open-activities"]').click();
   await page.getByText('已暂停，进度已保留。').waitFor();
   await page.locator('[data-activity-action="RESUME"]').click();
   await page.locator('[data-activity-action="PAUSE"]').waitFor();
   for(let round=0;round<(id==='clues-dev-v1'?2:5);round++){
    if(action==='USER_LINE'){
     const form=page.locator('[data-activity-form="USER_LINE"]');await form.waitFor();
     await form.locator('input').fill(`合成接龙 ${round}`);await form.locator('button').click();
    }else{const button=page.locator(`[data-activity-action="${action}"]`).first();await button.waitFor();await button.click();}
    await page.waitForFunction(({round})=>{const el=document.querySelector('[data-activity-id]');return el&&(Number(el.dataset.round)>round||el.textContent.includes('本次活动已完成。'));},{round},{timeout:15000});
   }
   await page.getByText('本次活动已完成。').waitFor();
   await page.locator('[data-action="activity-selection"]').click();
  }
  assert.deepEqual(errors,[]);console.log('three games browser: completed all flows');
 }finally{if(browser)await browser.close();server.closeAllConnections();await new Promise(r=>server.close(r));}
})().catch(e=>{console.error(e);process.exitCode=1;});
