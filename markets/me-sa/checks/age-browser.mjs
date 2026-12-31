// Isolated Chrome + synthetic accounts only. No document, date of birth, email delivery or outside service.
import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {withPG} from './isolated-pg.mjs'
import {startLab} from '../src/lab.mjs'
import {operate} from '../src/operations.mjs'

await withPG(async stores=>{
  const {origin,close}=await startLab(stores)
  const ops=operate(stores.ops)
  let browser
  try{
    browser=await chromium.launch({channel:'chrome',headless:true})
    for(const [width,account,choice] of [[320,1,'minor'],[390,2,'review']]){
      const ctx=await browser.newContext({viewport:{width,height:width===320?680:844},serviceWorkers:'block'})
      const requests=[],errors=[]
      try{
        const p=await ctx.newPage()
        p.setDefaultTimeout(12000)
        p.on('pageerror',e=>errors.push(e.name))
        await ctx.route('**/*',r=>{
          const url=new URL(r.request().url())
          if(url.origin!==origin){errors.push('outside origin');return r.abort()}
          requests.push(url.pathname)
          return r.continue()
        })
        const by=k=>p.locator('[data-do="'+k+'"]').first()
        const view=key=>p.locator('main[data-view="'+key+'"]').waitFor()
        const click=async k=>{
          await by(k).click()
          await p.locator('main[aria-busy="true"]').waitFor({state:'hidden'})
          assert.ok(await p.locator('main').evaluate(m=>m.scrollWidth<=m.clientWidth+1),'overflow after '+k)
        }
        const closed=async()=>{
          assert.equal(await p.locator('nav,.messages,input,textarea,[data-do=adult],[data-do=chat],[data-do=pause]').count(),0)
          assert.equal(await p.evaluate(()=>localStorage.length+sessionStorage.length),0)
        }
        const count=tail=>requests.filter(x=>x==='/me/v1/'+tail).length
        await p.goto(origin)
        if(width===390)await click('locale')
        await click('start')
        await p.locator('input[type=email]').fill('guest'+String(account)+'@example.invalid')
        for(const k of ['request','fill','verify',choice])await click(k)
        await view('restricted')
        await closed()
        await click('appeal')
        await view('restricted')
        assert.equal(count('age/appeals'),1)
        assert.equal(await by('appeal').count(),0)
        const list=await ops.list()
        const ticket=list.find(t=>t.state==='OPEN'&&t.category==='AGE_APPEAL')
        assert.ok(ticket)
        await ops.transition(ticket.id,'ACKNOWLEDGED')
        await ops.transition(ticket.id,'SUPPLEMENT')
        await click('age-status')
        await click('extra-NO_EMAIL')
        assert.equal((await ops.list()).find(t=>t.id===ticket.id).detail,'NO_EMAIL')
        await ops.transition(ticket.id,'ACKNOWLEDGED')
        await ops.transition(ticket.id,'CLOSED','NEEDS_VERIFICATION')
        await click('age-status')
        await closed()
        await click('recheck')
        assert.equal((await ops.list()).find(t=>t.id===ticket.id).state,'APPEAL')
        assert.equal(count('age/status'),2)
        await click('locale')
        await closed()
        await click('profile')
        for(const key of ['export','close-account','exit','all','age-return'])assert.equal(await by(key).count(),1)
        await closed()
        await click('age-return')
        await click('help')
        await view('help')
        await click('back')
        await view('restricted')
        await click('exit')
        await view('start')
        assert.equal(count('age/checks'),1)
        assert.ok(!requests.some(x=>/\/(characters|conversations|consents|messages|preferences)(\/|$)/.test(x)))
        assert.deepEqual(errors,[])
        console.log('PASS',width,choice,'restricted access, appeal, progress, no email, review, change language, rights, help, exit')
      }finally{await ctx.close()}
    }
  }catch(error){
    console.error('Age browser failed',error.name,error.stack?.split('\n').find(s=>s.includes('age-browser.mjs'))?.trim())
    throw error
  }finally{try{await browser?.close()}finally{await close()}}
})
