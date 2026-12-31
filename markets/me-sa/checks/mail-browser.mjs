// Real browser, disposable PG and independent loopback mail relay. No OTP is copied to logs or images.
import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {withPG} from './isolated-pg.mjs'
import {startLab} from '../src/lab.mjs'
import {startMailbox} from './mail-relay.mjs'
import {mkdir} from 'node:fs/promises'
import {resolve} from 'node:path'

const dir=resolve(process.argv[2]??'output/me-sa-mail-check')
await mkdir(dir,{recursive:true})
await withPG(async stores=>{
  const relay=await startMailbox()
  let browser,lab
  try{
    lab=await startLab(stores,{mailbox:relay.send})
    browser=await chromium.launch({channel:'chrome',headless:true})
    const {origin}=lab
    for(const [locale,width,guest] of [['ar-SA',320,'1'],['en',390,'2']]){
      const ar=locale==='ar-SA'
      const ctx=await browser.newContext({viewport:{width,height:844},serviceWorkers:'block'})
      const page=await ctx.newPage()
      page.setDefaultTimeout(7000)
      const by=k=>page.locator('[data-do="'+k+'"]').first()
      const click=async k=>{await by(k).click();await page.locator('[aria-busy="true"]').waitFor({state:'hidden'})}
      const view=k=>page.locator('main[data-view="'+k+'"]').waitFor()
      let requested=0,errors=0
      page.on('pageerror',()=>errors++)
      await ctx.route('**/*',r=>{
        const next=new URL(r.request().url())
        if(next.origin!==origin){errors++;return r.abort()}
        if(next.pathname==='/me/v1/auth/email-challenges')requested++
        return r.continue()
      })
      await page.goto(origin)
      if(!ar)await click('locale')
      assert.match(await by('start').innerText(),ar?/البريد الإلكتروني/:/email/)
      await click('start')
      const address=page.locator('input[type=email]')
      assert.equal(await page.locator('select').count(),0)
      assert.equal(await address.getAttribute('dir'),'ltr')
      assert.equal(await address.inputValue(),'')
      await page.screenshot({path:resolve(dir,'email-'+locale+'.png')})
      for(const value of ['','bad','other@example.com','guest1\u200f@example.invalid']){
        await address.fill(value)
        await click('request')
        await view('invite')
        assert.equal(requested,0)
        assert.equal(await address.inputValue(),'')
        await page.getByRole('alert').waitFor()
      }
      await address.fill('guest'+guest+'@example.invalid')
      await click('hide')
      await view('concealed')
      assert.equal(await address.count(),0)
      await click('reset')
      await click('start')
      assert.equal(await address.inputValue(),'')
      await address.fill('GUEST'+guest+'@EXAMPLE.INVALID')
      await click('help')
      await by('guest-UNSAFE_MAIL').waitFor()
      assert.equal(requested,0)
      await click('back')
      async function verify(act,first){
        const pending=page.waitForResponse(r=>r.url().endsWith('/auth/email-challenges'))
        if(first)await address.press('Enter')
        else await click(act)
        const response=await pending
        assert.equal(response.status(),200)
        const record=await response.json()
        assert.deepEqual(Object.keys(record).sort(),['expires','id'])
        await view('login')
        assert.equal(await by('fill').count(),0)
        assert.equal(await page.locator('.code').count(),1,'external mailbox entry missing')
        const item=relay.take(record.id)
        assert.ok(item&&item.to==='guest'+guest+'@example.invalid')
        const m=item.message
        assert.ok(m.html.includes('lang="'+locale+'"'))
        const code=m.text.match(/\u2066(\d{6})\u2069/)?.[1]
        assert.ok(code&&!((await page.locator('main').innerText()).includes(code)))
        assert.ok(await page.locator('.code').inputValue()==='')
        assert.ok(await by('resend').isDisabled())
        assert.ok(!(await page.locator('main').innerText()).includes('@example.invalid'))
        if(first)await page.screenshot({path:resolve(dir,'mail-'+locale+'.png')})
        if(first||ar){
          const before=requested
          await page.locator('.code').fill('123')
          await page.evaluate(()=>{
            Object.defineProperty(document,'hidden',{configurable:true,value:true})
            document.dispatchEvent(new Event('visibilitychange'))
            delete document.hidden
          })
          await view(first?'concealed':'private')
          assert.equal(await page.locator('input,.messages,nav').count(),0)
          assert.ok(!(await page.locator('main').innerText()).includes('@example.invalid'))
          await click('resume-code')
          await view('login')
          assert.ok(await page.locator('.code').inputValue()==='')
          assert.equal(requested,before)
        }
        const localDigits=code.replace(/\d/g,n=>(ar?'٠١٢٣٤٥٦٧٨٩':'۰۱۲۳۴۵۶۷۸۹')[Number(n)])
        await page.locator('.code').evaluate((el,s)=>{
          const data=new DataTransfer()
          data.setData('text/plain',s)
          el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,cancelable:true,bubbles:true}))
        },localDigits)
        if(first){
          await page.locator('.code').press('Enter')
          await page.locator('[aria-busy="true"]').waitFor({state:'hidden'})
        }else await click('verify')
      }
      await verify('request',true)
      await view('age')
      for(const key of ['adult','accept','leen','warm','natural','mem-off','create','profile','all'])await click(key)
      await view('confirm-mail')
      assert.equal(requested,1)
      await verify('renew',false)
      if(ar){
        // Backgrounding cancels the pending sign-out decision, not the verification code.
        await view('home')
        await click('profile')
        await click('exit')
      }
      await view('start')
      assert.equal(requested,2)
      assert.equal(relay.count(),0)
      assert.equal(await page.evaluate(()=>localStorage.length+sessionStorage.length),0)
      assert.equal(errors,0)
      console.log('PASS',locale,width,'safe help, separate inbox, conceal and resume, paste, login, reauth,',ar?'single logout after cover':'all-device logout')
      await ctx.close()
    }
  }finally{
    await browser?.close()
    await lab?.close()
    await relay.close()
  }
})
