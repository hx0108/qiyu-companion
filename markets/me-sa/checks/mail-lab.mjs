// Operator demo of the independent inbox. Keep all simulated letters in two ephemeral Chrome contexts.
import {chromium} from 'playwright-core'
import {withPG} from './isolated-pg.mjs'
import {startLab} from '../src/lab.mjs'
import {startMailbox} from './mail-relay.mjs'
import assert from 'node:assert/strict'
import {pathToFileURL} from 'node:url'

const empty='<html lang="en"><meta charset="UTF-8"><title>Test inbox</title><body style="font:20px system-ui;padding:2rem;color:#12483f;background:#fff7e9"><p dir="rtl">صندوق الاختبار فارغ</p><p>Test inbox · No messages</p></body></html>'
export async function exercise(stores,{check=false,visit,maintenance,smtp=false}={}){
  const relay=smtp?await (await import('./smtp-inbox.mjs')).startSMTPInbox():await startMailbox()
  let browser,lab,timer,closed=false,interval,active
  try{
    browser=await chromium.launch({channel:'chrome',headless:check})
    const inbox=await browser.newPage({viewport:{width:390,height:844},serviceWorkers:'block'})
    await inbox.route('**/*',r=>r.abort())
    await inbox.setContent(empty)
    const stop=Promise.withResolvers()
    async function receive(envelope,signal){
      const receipt=await relay.send(envelope,signal)
      if(smtp&&receipt.state!=='ACCEPTED')return receipt
      const letter=relay.take(receipt.id)
      if(signal.aborted||closed||!letter||inbox.isClosed())throw Error('NO_INBOX')
      const {message}=letter
      // Only the exact template validated by the isolated relay can be rendered here.
      const html=message.html.replace('<body>','<head><meta charset="utf-8"><title>Test inbox</title>'+
        '<style>body{font:18px/1.5 system-ui;margin:0;background:#fff8ed;color:#13463c;padding:24px}h1{font-size:22px}small{font-size:14px}bdi{display:block;font:32px monospace;letter-spacing:4px;text-align:center;padding:18px 0;border:1px solid #c4d9d0;border-radius:15px;background:#fff}</style></head>'+
        '<body><small dir="ltr">Qiyu · Test inbox · '+letter.to+'</small><h1>'+message.subject+'</h1>')
      await inbox.setContent(html,{timeout:1700})
      clearTimeout(timer)
      timer=setTimeout(()=>{
        if(!closed&&!inbox.isClosed())inbox.setContent(empty).catch(()=>stop.reject(Error('INBOX_CLEAR_FAILED')))
      },Math.max(1,letter.created+600000-Date.now()))
      return receipt
    }
    lab=await startLab(stores,{mailbox:receive})
    if(maintenance){
      await maintenance()
      interval=setInterval(()=>{
        if(closed||active)return
        active=maintenance().catch(()=>stop.reject(Error('RETURN_MAINTENANCE'))).finally(()=>{active=null})
      },60000)
    }
    const app=await browser.newPage({viewport:{width:390,height:844},serviceWorkers:'block'})
    await app.route('**/*',r=>new URL(r.request().url()).origin===lab.origin?r.continue():r.abort())
    await app.goto(lab.origin)
    const by=key=>app.locator('[data-do="'+key+'"]').first()
    await by('start').waitFor()
    if(visit&&check){
      await Promise.race([visit({app,inbox,by,origin:lab.origin,smtpStats:smtp?relay.stats:undefined}),stop.promise])
    }else if(check){
      for(const [locale,user] of [['ar-SA','3'],['en','4']]){
        if(locale==='en')await by('locale').click()
        await by('start').click()
        await app.locator('input[type=email]').fill('guest'+user+'@example.invalid')
        await by('request').click()
        await app.locator('.code').waitFor()
        const code=await inbox.locator('bdi').innerText()
        assert.ok(/^\d{6}$/.test(code))
        assert.equal(await inbox.locator('html').getAttribute('lang'),locale)
        assert.equal(await inbox.locator('bdi').getAttribute('dir'),'ltr')
        assert.equal(await by('fill').count(),0)
        assert.ok(!(await app.locator('body').innerText()).includes(code))
        await app.locator('.code').fill(code)
        await by('verify').click()
        await by('adult').waitFor()
        await by('exit').click()
        await by('start').waitFor()
        console.log('PASS',locale,'independent inbox, correctly directed digits, login and logout')
      }
      if(smtp){
        assert.deepEqual(relay.stats(),{auth:2,rcpt:2,data:2,decoded:2,errors:0})
        console.log('PASS two TLS sessions, two SMTP submissions and two decoded messages')
      }
    }else{
      console.log('Synthetic addresses only. Use the separate Chrome test inbox to read your code. Close either window to exit.')
      const done=()=>stop.resolve()
      for(const page of [app,inbox])page.once('close',done)
      browser.once('disconnected',done)
      process.once('SIGINT',done)
      process.once('SIGTERM',done)
      try{await stop.promise}finally{
        process.off('SIGINT',done)
        process.off('SIGTERM',done)
      }
    }
  }finally{
    closed=true
    clearTimeout(timer)
    clearInterval(interval)
    try{await lab?.close()}finally{
      try{await browser?.close()}finally{
        await relay.close()
        await active
        if(maintenance&&interval)await maintenance()
      }
    }
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const mode=process.argv[2]
  if(!['--check','--interactive','--smtp-check','--smtp'].includes(mode))throw Error('MODE_REQUIRED')
  await withPG(stores=>exercise(stores,{check:mode.endsWith('-check'),smtp:mode.startsWith('--smtp')}))
}
