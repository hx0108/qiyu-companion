// Synthetic browser decisions only. Never log headers, addresses or proof values.
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright-core'
import {withPG} from './isolated-pg.mjs'
import {startLab} from '../src/lab.mjs'
import {notices} from '../src/consent.mjs'

await withPG(async stores=>{
  const {origin,close}=await startLab(stores)
  let browser
  try{
    browser=await chromium.launch({channel:'chrome',headless:true})
    for(const [width,account,lang] of [[320,1,'ar-SA'],[390,2,'en']]){
      const ctx=await browser.newContext({viewport:{width,height:width===320?680:844},serviceWorkers:'block'})
      try{
        const requests=[],errors=[]
        await ctx.route('**/*',r=>{
          const req=r.request(),url=new URL(req.url())
          if(url.origin!==origin){errors.push('outside origin');return r.abort()}
          if(url.pathname.includes('/consents/')&&req.method()==='PUT'){
            const {allowed,locale,notice,expected}=req.postDataJSON()
            const purpose=url.pathname.split('/').at(-1)
            if(notice!==notices[purpose]?.[locale]?.notice)errors.push('incorrect notice')
            requests.push([purpose,allowed,locale,expected])
          }
          return r.continue()
        })
        const p=await ctx.newPage()
        p.setDefaultTimeout(12000)
        p.on('pageerror',e=>errors.push(e.name))
        p.on('dialog',d=>d.accept())
        const by=k=>p.locator('[data-do="'+k+'"]').first()
        const click=async k=>{
          await by(k).click()
          await p.locator('main[aria-busy="true"]').waitFor({state:'hidden'})
          assert.ok(await p.locator('main').evaluate(m=>m.scrollWidth<=m.clientWidth+1),'overflow after '+k)
        }
        const steps=async(...keys)=>{for(const k of keys)await click(k)}
        const view=k=>p.locator('main[data-view="'+k+'"]').waitFor()
        const capture=async name=>{
          if(process.argv.includes('--capture'))
            await p.screenshot({path:fileURLToPath(new URL('../privacy-'+name+'-'+lang+'.png',import.meta.url))})
        }
        await p.goto(origin)
        if(lang==='en')await click('locale')
        await click('start')
        await p.locator('input[type=email]').fill('guest'+String(account)+'@example.invalid')
        await steps('request','fill','verify','adult')
        await view('consent')
        assert.equal(await p.locator('[data-purpose=SERVICE] p').textContent(),notices.SERVICE[lang].text)
        await capture('terms')
        await steps('profile','age-return','privacy')
        await view('privacy')
        assert.equal(requests.length,0)
        assert.equal(await p.locator('.choice').count(),3)
        assert.equal(await p.locator('[data-revision]').count(),0)
        await capture('center')
        await p.route('**/consents/ANALYTICS',r=>r.fulfill({status:409,json:{code:'VERSION'}}),{times:1})
        await click('stats-off')
        assert.equal(await p.locator('[role=alert]').count(),1)
        assert.equal(await p.locator('[data-revision]').count(),0)
        await steps('stats-off','privacy-back','accept','leen','warm','natural')
        await view('memory-setting')
        assert.equal(await p.locator('[data-purpose=MEMORY] p').textContent(),notices.MEMORY[lang].text)
        await steps('mem-on','locale','create')
        await view('home')
        assert.deepEqual(requests,[['ANALYTICS',false,lang,0],['SERVICE',true,lang,0],['MEMORY',true,lang,0]])
        const changed=lang==='en'?'ar-SA':'en'
        await steps('profile','privacy')
        assert.equal(await p.locator('[data-revision="1"]').count(),3)
        assert.ok((await p.locator('[data-revision]').first().textContent()).includes(lang==='en'?'English':'العربية'))
        await steps('stats-on','stats-off','toggle-memory')
        assert.deepEqual(requests.slice(3),[['ANALYTICS',true,changed,1],['ANALYTICS',false,changed,2],['MEMORY',false,changed,1]])
        assert.equal(await p.locator('[data-revision="3"]').count(),1)
        await steps('withdraw')
        await view('profile')
        assert.deepEqual(requests.at(-1),['SERVICE',false,changed,1])
        assert.equal(await p.locator('nav,.messages,[data-do=chat],[data-do=settings]').count(),0)
        for(const k of ['export','complain','close-account','exit'])assert.equal(await by(k).count(),1)
        await steps('complain','exit')
        await view('start')
        assert.equal(await p.evaluate(()=>localStorage.length+sessionStorage.length),0)
        assert.deepEqual(errors,[])
        console.log('PASS',width,lang,'optional decline, version and locale, chat, separate memory, withdrawal and rights')
      }finally{await ctx.close()}
    }
    const ctx=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block'})
    try{
      const p=await ctx.newPage()
      p.setDefaultTimeout(12000)
      p.on('dialog',d=>d.accept())
      let committed=0
      await ctx.route('**/*',async r=>{
        if(new URL(r.request().url()).origin!==origin)return r.abort()
        if(r.request().url().endsWith('/consents/SERVICE')&&r.request().postDataJSON().allowed===false){
          if((await r.fetch()).status()===200)committed++
          return r.abort()
        }
        return r.continue()
      })
      const click=async k=>{
        await p.locator('[data-do="'+k+'"]').first().click()
        await p.locator('main[aria-busy="true"]').waitFor({state:'hidden'})
      }
      await p.goto(origin)
      await click('locale')
      await click('start')
      await p.locator('input[type=email]').fill('guest3@example.invalid')
      for(const k of ['request','fill','verify','adult','accept','leen','warm','natural','mem-off','create','profile','privacy','withdraw'])await click(k)
      await p.locator('main[data-view=private]').waitFor()
      await p.getByText(/Withdrawal unconfirmed/).waitFor()
      assert.equal(committed,1)
      assert.equal(await p.locator('nav,.messages,.choice,[data-do=chat],[data-do=accept]').count(),0)
      console.log('PASS lost withdrawal receipt covers the screen, never assumes success and never reissues the action')
    }finally{await ctx.close()}
  }finally{try{await browser?.close()}finally{await close()}}
})
