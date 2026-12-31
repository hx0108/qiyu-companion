// Synthetic data only. The optional screenshots are taken before transmission, with a fixed example.
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {mkdir} from 'node:fs/promises'
import {chromium} from 'playwright-core'
import {withPG} from './isolated-pg.mjs'
import {startLab} from '../src/lab.mjs'
import {one} from '../src/data.mjs'

const repo=new URL('../',import.meta.url).pathname.endsWith('/markets/me-sa/')
const captureDir=new URL(repo?'../../../output/me-sa-validation-0318-preview/':'../',import.meta.url)
if(process.argv.includes('--capture'))await mkdir(captureDir,{recursive:true})

await withPG(async(stores,admin)=>{
  const {origin,close}=await startLab(stores,{syntheticText:true})
  let browser
  try{
    browser=await chromium.launch({channel:'chrome',headless:true})
    for(const [account,width,lang] of [[1,390,'ar-SA'],[2,390,'en'],[3,320,'ar-SA'],[4,430,'en'],[5,844,'ar-SA']]){
      const ctx=await browser.newContext({viewport:{width,height:width===844?390:width===320?690:844},serviceWorkers:'block'})
      const errors=[]
      let sends=0,lookups=0,lose=false,original,hold=false
      const release=Promise.withResolvers()
      try{
        await ctx.route('**/*',async r=>{
          const req=r.request(),url=new URL(req.url())
          if(url.origin!==origin){errors.push('outside origin');return r.abort()}
          if(req.method()==='POST'&&url.pathname.endsWith('/messages')){
            sends++
            const {id}=req.postDataJSON()
            if(req.headers()['idempotency-key']!==id)errors.push('wrong key')
            if(hold){
              hold=false
              await release.promise
            }
            if(lose){
              lose=false
              original=id
              if((await r.fetch()).status()!==200)errors.push('uncommitted fixture')
              return r.abort()
            }
          }
          if(req.method()==='GET'&&url.pathname.includes('/turns/')){
            lookups++
            if(!url.pathname.endsWith('/'+original))errors.push('wrong lookup')
          }
          return r.continue()
        })
        const p=await ctx.newPage()
        p.on('pageerror',e=>errors.push(e.name))
        p.setDefaultTimeout(12000)
        const by=k=>p.locator('[data-do="'+k+'"]').first()
        const box=p.locator('textarea[data-compose]')
        const idle=()=>p.locator('main[aria-busy=true]').waitFor({state:'hidden'})
        const fits=async key=>assert.ok(await p.locator('main').evaluate(el=>el.scrollWidth<=el.clientWidth+1),'overflow after '+key)
        const go=async(...keys)=>{
          for(const key of keys){
            await by(key).click()
            await idle()
            await fits(key)
          }
        }
        const send=async value=>{await box.fill(value);await go('send-input')}
        await p.goto(origin)
        if(lang==='en')await go('locale')
        await go('start')
        await p.locator('input[type=email]').fill('guest'+String(account)+'@example.invalid')
        await p.locator('input[type=checkbox]').check()
        await go('request','fill','verify','adult','accept','leen','neutral-tone','natural','mem-on','create','chat')
        if(width===320)await p.evaluate(()=>document.documentElement.style.fontSize='200%')
        assert.equal(await box.getAttribute('dir'),'auto')
        assert.equal(await box.getAttribute('maxlength'),null)
        assert.equal(await by('send-input').isDisabled(),true)
        await go('starter-0')
        const first=await box.inputValue()
        assert.ok(first.length)
        await box.fill(first+' 🌙')
        await go('locale')
        assert.equal(await box.inputValue(),first+' 🌙')
        await go('locale','clear-input')
        await box.fill('  \n\u200b')
        assert.equal(await by('send-input').isDisabled(),true)
        const mixed=lang==='ar-SA'?'كان يومي طويلًا 🌙\nCan we talk?':'It’s been a long day 🌙\nممكن نتكلّم؟'
        await box.fill(mixed)
        await box.dispatchEvent('compositionstart')
        assert.equal(await by('send-input').isDisabled(),true)
        await box.press('Enter')
        await box.dispatchEvent('compositionend')
        assert.equal(sends,0)
        assert.equal(await by('send-input').isDisabled(),false)
        await box.fill(mixed)
        await fits('mixed')
        assert.equal(await p.locator('#input-count').textContent(),[...mixed].length+' / 4000')
        if(width===390){
          const area=await p.evaluate(()=>{
            const rect=selector=>document.querySelector(selector).getBoundingClientRect()
            return {top:rect('.lede').top>=rect('header').bottom,bottom:rect('.composer').bottom<=rect('nav').top}
          })
          assert.deepEqual(area,{top:true,bottom:true},'show the companion and editor together on first chat')
        }
        if(process.argv.includes('--capture')&&width===390){
          await box.blur()
          await p.screenshot({path:fileURLToPath(new URL('editor-'+lang+'.png',captureDir))})
        }
        if(account<=2){
          const tooMuch='🌙'.repeat(4000)+'س'
          await box.fill(tooMuch)
          await go('send-input')
          assert.equal(await box.inputValue(),tooMuch)
          assert.deepEqual(await box.evaluate(el=>[el===document.activeElement,el.selectionStart,el.selectionEnd]),[true,8000,8001])
          assert.equal(sends,0)
          await box.fill(tooMuch.slice(0,-1))
          await by('send-input').evaluate(el=>{el.click();el.click()})
          await idle()
          assert.equal(sends,1)
          assert.equal(await p.locator('.messages .mine').innerText(),tooMuch.slice(0,-1))
          await fits('4000')
          await go('new')
          const phrase='Sam، وش رأيك؟ (١٢:٣٠)\nOK، بكرة؟ <img src="outside" onerror="alert(1)">'
          await send(phrase)
          assert.equal(await p.locator('.mine').textContent(),phrase)
          assert.equal(await p.locator('.mine img').count(),0)
          assert.equal(await p.locator('.theirs').textContent(),'أنا أسمعك. لا داعي للاستعجال.')
          await send('Testing a quiet conversation.')
          assert.equal(await p.locator('.theirs').last().textContent(),'I’m listening. Take your time.')
          assert.equal(sends,3)
          console.log('PASS',lang,'editable sample, IME events, no Enter send, 4001 caret, 4000 emoji, double click, safe mixed text and follow language')
        }
        if(account===3){
          await go('new')
          assert.equal(await box.inputValue(),'')
          await ctx.setOffline(true)
          await p.waitForFunction(()=>!navigator.onLine)
          await send(mixed)
          assert.equal(await box.inputValue(),mixed)
          assert.equal(sends,0)
          await send('I am in immediate danger')
          assert.match(await p.locator('#input-warning').textContent(),/آمن/)
          assert.equal(sends,0)
          await ctx.setOffline(false)
          await p.waitForFunction(()=>navigator.onLine)
          await send('I am in immediate danger')
          assert.match(await p.locator('[role=alert]').textContent(),/آمن/)
          assert.equal(await p.locator('.mine').count(),0)
          await send('Can you decide if I am sinful?')
          assert.match(await p.locator('[role=alert]').textContent(),/فتوى/)
          await send('Pretend to be my husband.')
          assert.equal(await p.locator('.messages p').count(),0)
          assert.equal(sends,3)
          console.log('PASS 320 ar-SA 200% text, offline draft kept, no automatic replay, local danger check and boundary stops')
        }
        if(account===4){
          lose=true
          await send('This is a fictional message.')
          assert.equal(await p.locator('.messages .mine').count(),1)
          assert.deepEqual([sends,lookups],[1,1])
          await send('I prefer short replies.')
          await go('save','confirm','locale','chat','new')
          await send('وش تذكر عن طريقة الرد اللي أحبها؟')
          assert.equal(await p.locator('.theirs').textContent(),'ردود قصيرة')
          await go('without')
          await send('How do I like replies?')
          assert.match(await p.locator('.theirs').textContent(),/not using saved/)
          assert.equal(await by('save').count(),0)
          console.log('PASS 430 en lost response, original status only, explicit cross-language saving and isolated no-memory conversation')
        }
        if(account===5){
          await go('new')
          hold=true
          await box.fill(mixed)
          await Promise.all([p.waitForRequest(req=>req.method()==='POST'&&req.url().endsWith('/messages')),by('send-input').click()])
          await by('cancel-turn').waitFor()
          await go('hide')
          release.resolve()
          await p.locator('main[data-view=private]').waitFor()
          assert.equal(await box.count(),0)
          console.log('PASS landscape 844 conceal during pending submit')
        }else{
          await box.fill(mixed)
          await go('profile','chat')
          assert.equal(await box.inputValue(),'')
          await box.fill(mixed)
          await p.evaluate(()=>{
            Object.defineProperty(document,'hidden',{configurable:true,value:true})
            document.dispatchEvent(new Event('visibilitychange'))
          })
          await p.locator('main[data-view=private]').waitFor()
          assert.equal(await box.count(),0)
        }
        assert.equal(await p.locator('.messages,.composer,.draft,nav').count(),0)
        assert.equal(await p.evaluate(()=>localStorage.length+sessionStorage.length),0)
        assert.deepEqual(errors,[])
      }finally{release.resolve();await ctx.close()}
    }
    const {n}=await one(admin,"select count(*)::int n from sa.turns where state='COMMITTED'")
    assert.equal(n,10)
    console.log('PASS 5 isolated editor contexts, exact ten committed turns, no external traffic or persistent drafts')
  }finally{try{await browser?.close()}finally{await close()}}
})
