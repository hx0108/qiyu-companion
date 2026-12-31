// Only synthetic users and loopback. No raw credential, code or ticket is printed or saved.
import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {withPG} from './isolated-pg.mjs'
import {startLab} from '../src/lab.mjs'
import {one} from '../src/data.mjs'
import {mkdir} from 'node:fs/promises'
import {resolve} from 'node:path'

const dir=resolve(process.argv[2]??'output/receipt-check')
await mkdir(dir,{recursive:true})
await withPG(async(stores,admin)=>{
  const lab=await startLab(stores)
  let browser
  try{
    browser=await chromium.launch({channel:'chrome',headless:true})
    let who=0
    for(const [width,lang,drop] of [[320,'ar-SA','accept'],[390,'en','rotate'],[430,'en','none'],[320,'ar-SA','hidden']]){
      const ctx=await browser.newContext({viewport:{width,height:844},serviceWorkers:'block'})
      const p=await ctx.newPage(),errors=[]
      p.setDefaultTimeout(5500)
      p.on('pageerror',e=>errors.push(e.name))
      const by=k=>p.locator('[data-do="'+k+'"]')
      const idle=()=>p.locator('[aria-busy=true]').waitFor({state:'hidden'})
      const click=async k=>{await by(k).click();await idle()}
      const view=()=>p.locator('main').getAttribute('data-view')
      let sent=0,rotated=0,accepted=0,tickets=0,previewed=0,release,observed
      const holding=new Promise(r=>release=r),done=new Promise(r=>observed=r)
      await ctx.route('**/*',async route=>{
        const u=new URL(route.request().url())
        if(u.origin!==lab.origin||u.search){errors.push('unexpected destination');return route.abort()}
        if(u.pathname.endsWith('/account-deletion-challenges'))previewed++
        if(u.pathname.endsWith('/rights/requests'))tickets++
        if(u.pathname.endsWith('/account-deletions')){
          sent++
          const reply=await route.fetch()
          accepted=reply.status()
          observed()
          if(drop==='accept')return route.abort()
          if(drop==='hidden')await holding
          return route.fulfill({response:reply})
        }
        if(u.pathname.endsWith('/rights/receipt-lookup')){
          rotated++
          if(drop==='rotate'){
            const reply=await route.fetch()
            if(reply.status()!==200)errors.push('rotation failed')
            return route.abort()
          }
        }
        return route.continue()
      })
      try{
        await p.goto(lab.origin)
        if(lang==='en')await click('locale')
        await click('start')
        await p.locator('input[type=email]').fill('guest'+String(++who)+'@example.invalid')
        for(const key of ['request','fill','verify','adult','accept','leen','warm','natural','mem-on','create','profile','close-account','renew','fill','verify'])await click(key)
        assert.equal(await view(),'delete')
        if(drop==='none'){
          await click('locale')
          assert.equal(previewed,2)
          await click('locale')
          assert.equal(previewed,3)
          await click('profile')
          assert.equal(sent,0)
          await click('close-account')
        }
        if(drop==='hidden'){
          await by('confirm-close').click()
          await Promise.race([done,p.waitForTimeout(3500)])
          await by('hide').click()
          release()
          await p.waitForLoadState('networkidle')
          assert.equal(await view(),'concealed')
        }else await click('confirm-close')
        assert.equal(sent,1)
        assert.equal(accepted,202)
        assert.equal((await one(admin,'select count(*)::int n from sa.receipts')).n,who)
        assert.equal((await one(admin,'select count(*)::int n from sa.sessions where not revoked')).n,0)
        if(drop==='none'||drop==='rotate'){
          assert.equal(await view(),'receipt')
          assert.equal(await p.locator('[data-reference]').count(),1)
          assert.equal(await p.locator('.proof code').isVisible(),false)
          await click('receipt')
          assert.equal(rotated,1)
        }
        if(drop==='none'){
          assert.equal(await view(),'receipt')
          assert.equal(await p.locator('[data-reference]').count(),0)
          await click('hide')
        }
        if(drop==='accept'||drop==='rotate'){
          assert.equal(await view(),'receipt-lost','Do not offer another deletion or the superseded code after response loss')
          assert.equal(await by('confirm-close').count(),0)
          assert.equal(await p.locator('code,nav,.messages,input').count(),0)
          assert.equal(await p.evaluate(()=>document.querySelector('#app').scrollWidth<=innerWidth+1),true)
          assert.equal(tickets,0)
          await p.screenshot({path:resolve(dir,'lost-'+lang+'.png')})
          await click('guest-RECEIPT_LOST')
          assert.equal(await view(),'help')
          assert.equal(tickets,1)
          await click('guest-status')
          await click('hide')
        }
        assert.equal(await p.locator('code,nav,.messages,input').count(),0)
        assert.equal(await p.evaluate(()=>localStorage.length+sessionStorage.length),0)
        assert.equal(sent,1)
        assert.deepEqual(errors,[])
        console.log('PASS',lang,width,drop,'one committed deletion, safe result, no resubmit, no private storage')
      }finally{release();await ctx.close()}
    }
  }finally{await browser?.close();await lab.close()}
})
