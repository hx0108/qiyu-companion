import {chromium} from 'playwright-core'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'
import {withPG} from './isolated-pg.mjs'
import {startLab} from '../src/lab.mjs'
import {one} from '../src/data.mjs'

// Isolate the 30-second scheduler. Exercise the real event handlers, HTTP routes and PG transactions.
await withPG(async(stores,admin)=>{
  const {origin,close}=await startLab(stores)
  let browser
  try{
    browser=await chromium.launch({channel:'chrome',headless:true})
    for(const [width,user] of [[320,1],[390,2]]){
      const ctx=await browser.newContext({viewport:{width,height:800},serviceWorkers:'block'})
      try{
        const failures=[],beats=[],acks=[]
        let hold
        await ctx.route('**/*',async route=>{
          const req=route.request(),url=new URL(req.url())
          if(url.origin!==origin){failures.push('external');return route.abort()}
          if(url.pathname.endsWith('/heartbeat')){
            beats.push(req.postDataJSON())
            if(hold){
              const pair=hold
              const response=await route.fetch()
              pair.received.resolve(response.status())
              await pair.release.promise
              return route.fulfill({response})
            }
          }
          if(url.pathname.endsWith('/reminders/ack'))acks.push(req.postDataJSON())
          return route.continue()
        })
        const p=await ctx.newPage()
        p.setDefaultTimeout(12000)
        p.on('pageerror',e=>failures.push(e.name))
        await p.addInitScript(()=>{
          const interval=globalThis.setInterval
          globalThis.setInterval=(cb,ms,...args)=>{
            if(ms===30000){window.beat=cb;return 0}
            return interval(cb,ms,...args)
          }
        })
        const by=k=>p.locator('[data-do="'+k+'"]').last()
        const go=async(...keys)=>{
          for(const key of keys){
            await by(key).click()
            await p.locator('main[aria-busy=true]').waitFor({state:'hidden'})
            assert.ok(await p.locator('main').evaluate(m=>m.scrollWidth<=m.clientWidth+1))
          }
        }
        const beat=()=>p.evaluate(()=>window.beat())
        const visibility=hidden=>p.evaluate(value=>{
          Object.defineProperty(document,'hidden',{value,configurable:true})
          document.dispatchEvent(new Event('visibilitychange'))
        },hidden)
        await p.goto(origin)
        if(width===390)await go('locale')
        await go('start')
        await p.locator('input[type=email]').fill('guest'+String(user)+'@example.invalid')
        await p.locator('input[type=checkbox]').uncheck()
        await go('request','fill','verify','adult','accept','leen','warm','few','mem-off','create','chat')
        await beat()
        assert.equal(beats[0].continuous,false)
        const {owner}=await one(admin,'select owner from sa.sessions where not revoked order by issued desc limit 1')
        const totals=async()=>one(admin,'select active_ms,reminder_seq from sa.accounts where owner=$1',[owner])
        const before=await totals(),count=beats.length
        await visibility(true)
        await beat()
        assert.equal(beats.length,count)
        await visibility(false)
        await beat()
        assert.equal(beats.at(-1).continuous,false)
        assert.deepEqual(await totals(),before)
        await p.evaluate(()=>dispatchEvent(new Event('offline')))
        await p.evaluate(()=>dispatchEvent(new Event('online')))
        await beat()
        assert.equal(beats.at(-1).continuous,false)
        const almost=()=>admin.query('update sa.accounts set active_ms=7199999 where owner=$1',[owner])
        await almost()
        const confirm=p.waitForResponse('**/reminders/ack')
        await beat()
        assert.equal((await confirm).status(),200)
        assert.equal(beats.at(-1).continuous,true)
        assert.ok(beats.every((b,i)=>b.page===beats[0].page&&b.tick===i+1&&Object.keys(b).sort().join()==='continuous,page,tick'))
        assert.equal(acks[0].sequence,1)
        assert.equal(acks[0].page,beats[0].page)
        const rest=p.locator('[data-break]')
        await rest.waitFor()
        assert.equal(await rest.locator('button').count(),3)
        assert.ok(await p.locator('main').evaluate(m=>m.scrollWidth<=m.clientWidth+1))
        if(process.argv.includes('--capture'))await p.screenshot({path:fileURLToPath(new URL('../break-'+width+'.png',import.meta.url))})
        await go('locale','locale')
        assert.equal(acks.length,1)
        await go('dismiss')
        await beat()
        assert.equal(await rest.count(),0)
        await almost()
        const again=p.waitForResponse('**/reminders/ack')
        await beat()
        assert.equal((await again).status(),200)
        await go('sample7')
        assert.equal(await rest.count(),0)
        assert.match(await p.locator('[role=alert]').textContent(),/آمن|safe/)
        await go('help')
        assert.equal(await rest.count(),0)
        assert.equal(await p.locator('main').getAttribute('data-view'),'help')
        await go('back')
        await beat()
        await almost()
        hold={received:Promise.withResolvers(),release:Promise.withResolvers()}
        const pending=beat()
        const status=await Promise.race([hold.received.promise,new Promise(resolve=>setTimeout(()=>resolve('timeout'),5000))])
        assert.equal(status,200)
        const prior=acks.length
        await go('hide')
        hold.release.resolve()
        await pending
        assert.equal(await rest.count(),0)
        assert.equal(await p.locator('main').getAttribute('data-view'),'private')
        assert.equal(acks.length,prior)
        const help=await fetch(origin+'/me/v1/help/safety')
        assert.equal(help.status,200)
        assert.deepEqual(await help.json(),{chatRequired:false,contact:false,approvedDirectory:false})
        await go('help')
        assert.equal(await p.locator('main').getAttribute('data-view'),'help')
        assert.equal(await rest.count(),0)
        assert.equal(await p.evaluate(()=>localStorage.length+sessionStorage.length),0)
        assert.deepEqual(failures,[])
        console.log('PASS',width,'activity only, hidden and offline gaps, acknowledged once, three actions, urgent help first, late reply concealed')
      }finally{await ctx.close()}
    }
  }finally{await browser?.close();await close()}
})
