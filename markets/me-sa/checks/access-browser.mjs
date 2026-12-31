// Disposable local browser + PG only. Keep all synthetic challenge values in memory.
import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {withPG} from './isolated-pg.mjs'
import {startLab} from '../src/lab.mjs'
import {one} from '../src/data.mjs'

await withPG(async(stores,admin)=>{
  const {origin,close}=await startLab(stores)
  let browser
  try{
    browser=await chromium.launch({channel:'chrome',headless:true})
    for(const [width,height,account,en] of [[320,660,2,false],[390,844,3,true]]){
      const ctx=await browser.newContext({viewport:{width,height},serviceWorkers:'block'})
      const page=await ctx.newPage()
      const url='/me/v1/auth/email-challenges'
      const by=k=>page.locator('[data-do="'+k+'"]').first()
      const view=key=>page.locator('main[data-view="'+key+'"]').waitFor()
      const idle=()=>page.locator('main[aria-busy="true"]').waitFor({state:'hidden'})
      const click=async key=>{await by(key).click();await idle()}
      const paste=async value=>page.locator('.code').evaluate((el,s)=>{
        const data=new DataTransfer()
        data.setData('text/plain',s)
        const event=new ClipboardEvent('paste',{clipboardData:data,cancelable:true,bubbles:true})
        el.dispatchEvent(event)
        return event.defaultPrevented
      },value)
      const clean=async()=>{
        assert.equal(await page.locator('.messages,nav,.art,input,code,.proof').count(),0)
        assert.ok(!(await page.locator('main').textContent()).includes('@example.invalid'))
        assert.equal(await page.evaluate(()=>localStorage.length+sessionStorage.length),0)
      }
      const errors=[],requests=[]
      let offline=true,held,dropLogout=false
      page.setDefaultTimeout(12000)
      page.on('pageerror',err=>errors.push(err.name))
      await ctx.route('**/*',async r=>{
        const next=new URL(r.request().url())
        if(next.origin!==origin){
          errors.push('unapproved request')
          return r.abort()
        }
        requests.push(next.pathname)
        if(offline&&next.pathname==='/me/v1/bootstrap')return r.abort()
        if(next.pathname===url&&held){
          const item=held
          const response=await r.fetch()
          item.arrived.resolve()
          await item.resume.promise
          held=undefined
          return r.fulfill({response})
        }
        if(dropLogout&&next.pathname.endsWith('/auth/logout')){
          const response=await r.fetch()
          assert.equal(response.status(),200)
          return r.abort()
        }
        return r.continue()
      })
      const count=path=>requests.filter(x=>x===path).length
      try{
        await page.goto(origin)
        await view('offline')
        await page.locator('summary').click()
        await page.locator('details[open] p[lang=en]').waitFor()
        assert.equal(count(url),0)
        offline=false
        await page.reload()
        await by('start').waitFor()
        if(en)await click('locale')
        await click('start')
        await page.locator('input[type=email]').fill('guest'+String(account)+'@example.invalid')
        await page.locator('[type=checkbox]').check()
        await click('locale')
        assert.equal(await page.locator('input[type=email]').inputValue(),'guest'+account+'@example.invalid')
        assert.ok(await page.locator('[type=checkbox]').isChecked())
        await click('locale')
        await click('help')
        await by('guest-UNSAFE_MAIL').waitFor()
        assert.equal(count(url),0)
        await click('back')
        await click('request')
        await view('login')
        await page.evaluate(()=>document.documentElement.style.fontSize='200%')
        assert.ok(await page.evaluate(()=>document.querySelector('main').scrollWidth<=document.querySelector('main').clientWidth+1))
        assert.ok(await by('resend').isDisabled())
        assert.equal(await page.locator('.code').getAttribute('dir'),'ltr')
        await click('fill')
        const value=await page.locator('.code').inputValue()
        for(const bad of [value+'0',value+'\n',value+'\u200f']){
          assert.ok(await paste(bad))
          assert.ok((await page.locator('.code').inputValue()).length===0)
        }
        await click('verify')
        assert.equal(count('/me/v1/auth/email-sessions'),0)
        const arabic=value.replace(/\d/g,n=>(en?'۰۱۲۳۴۵۶۷۸۹':'٠١٢٣٤٥٦٧٨٩')[Number(n)])
        assert.ok(await paste(arabic))
        await click('verify')
        await view('age')
        await page.evaluate(()=>document.documentElement.style.fontSize='')
        assert.equal(count('/me/v1/auth/email-sessions'),1)
        console.log('PASS',width,'offline static help, shared settings, paste, LTR, 200% text and verified local login')
        for(const k of ['adult','accept','leen','warm','natural','mem-off','create','profile','all'])await click(k)
        await view('confirm-mail')
        assert.equal(count(url),1)
        await click('cancel-code')
        await view('profile')
        if(en){
          await click('all')
          await click('renew')
          await click('fill')
          await click('verify')
          await view('start')
          assert.equal(count('/me/v1/auth/logout'),1)
          assert.equal((await one(admin,'select count(*)::int as n from sa.sessions where not revoked and not locked')).n,0)
          console.log('PASS',width,'cancel before requesting, explicit reauthentication, confirmed market sign-out')
        }else{
          const locked=page.waitForResponse(res=>res.url().endsWith('/privacy/lock')&&res.status()===200)
          await click('hide')
          await locked
          await view('private')
          const pending=held={arrived:Promise.withResolvers(),resume:Promise.withResolvers()}
          await by('unlock').click()
          await Promise.race([pending.arrived.promise,page.waitForTimeout(9500).then(()=>{throw Error('No held challenge')})])
          const late=page.waitForResponse(res=>res.url().endsWith(url))
          await page.evaluate(()=>{
            Object.defineProperty(document,'hidden',{configurable:true,value:true})
            document.dispatchEvent(new Event('visibilitychange'))
            delete document.hidden
          })
          pending.resume.resolve()
          await late
          await idle()
          await view('private')
          await clean()
          assert.equal(count('/me/v1/auth/reauth'),0)
          assert.equal(count(url),2)
          await click('help')
          await by('guest-UNSAFE_MAIL').waitFor()
          await click('back')
          dropLogout=true
          await click('exit')
          await page.getByRole('alert').filter({hasText:'لم يتأكد'}).waitFor()
          await clean()
          assert.equal(count('/me/v1/auth/logout'),1)
          assert.equal((await one(admin,'select count(*)::int as n from sa.sessions where not revoked')).n,0)
          console.log('PASS',width,'late challenge after hidden event, locked help, server commit with lost logout response, no retry')
        }
        assert.deepEqual(errors,[])
      }finally{
        held?.resume.resolve()
        await ctx.unrouteAll({behavior:'wait'})
        await ctx.close()
      }
    }
  }catch(error){
    console.error('Access check failed',error.name,error.stack?.split('\n').find(line=>line.includes('access-browser.mjs:')))
    throw error
  }finally{try{await browser?.close()}finally{await close()}}
})
