import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {withPG} from './isolated-pg.mjs'
import {startLab} from '../src/lab.mjs'
import {serviceDay} from '../src/policy.mjs'
import {digest} from '../src/service.mjs'
import {one} from '../src/data.mjs'

await withPG(async(stores,admin)=>{
  const {origin,close}=await startLab(stores)
  let browser
  try{
    browser=await chromium.launch({channel:'chrome',headless:true})
    for(const [width,user] of [[320,1],[390,2]]){
      const ctx=await browser.newContext({viewport:{width,height:790},serviceWorkers:'block'})
      const errors=[]
      try{
        const page=await ctx.newPage()
        page.setDefaultTimeout(10000)
        const by=k=>page.locator('[data-do="'+k+'"]')
        const click=async key=>{
          await by(key).last().click()
          await page.locator('main[aria-busy=true]').waitFor({state:'hidden'})
          assert.ok(await page.evaluate(()=>document.querySelector('main').scrollWidth<=document.querySelector('main').clientWidth+1))
        }
        let sent=0,checked=0,cancelled=0,first,second
        page.on('pageerror',e=>errors.push(e.name))
        await ctx.route('**/*',async route=>{
          const req=route.request(),url=new URL(req.url())
          if(url.origin!==origin){errors.push('NETWORK');return route.abort()}
          if(url.pathname.endsWith('/messages')&&req.method()==='POST'){
            const data=req.postDataJSON()
            sent++
            if(sent===1){
              first=data.id
              const reply=await route.fetch()
              assert.equal((await reply.json()).state,'COMMITTED')
              return route.abort('failed') // accepted on the server, reply lost at the browser
            }
            if(sent===2){
              second=data.id
              const room=url.pathname.split('/').at(-2)
              const at=Date.now()
              const hash=digest([room,data.text,data.language,data.instance])
              // Seed only the old in-flight reservation. All status, cancellation and balance routes are real.
              await admin.query(`insert into sa.turns(owner,id,thread,digest,state,service_day,epoch,created,expires,reserve)
                select h.owner,$1,h.id,$2,'DISPATCHED',$3,a.epoch,$4,$5,1024 from sa.threads h
                join sa.accounts a on a.owner=h.owner where h.id=$6`,[second,hash,serviceDay(at),at,at+86400000,room])
              const reply=await route.fetch()
              assert.equal(reply.status(),409)
              assert.equal((await reply.json()).code,'MEMORY_TURN_IN_PROGRESS')
              return route.fulfill({response:reply})
            }
          }
          if(url.pathname.startsWith('/me/v1/turns/')&&req.method()==='GET'){
            checked++
            if(checked<=2)assert.equal(url.pathname.split('/').at(-1),first)
            if(checked===1)return route.abort('failed')
          }
          if(url.pathname==='/me/v1/turns/cancel'){
            cancelled++
            assert.equal(req.postDataJSON().id,second)
          }
          return route.continue()
        })
        await page.goto(origin)
        if(width===390)await click('locale')
        await click('start')
        await page.locator('input[type=email]').fill('guest'+String(user)+'@example.invalid')
        for(const k of ['request','fill','verify','adult','accept','nada','warm','natural','mem-on','create','chat'])await click(k)
        await click('sample4')
        assert.equal(await by('sample4').count(),0)
        assert.equal(await by('sample7').count(),1)
        assert.equal(await by('check-turn').textContent(),width===320?'التحقق من الحالة':'Check status')
        await click('check-turn')
        assert.equal(await page.locator('.messages .mine').count(),1)
        assert.equal(sent,1)
        assert.equal(checked,2)
        await click('sample4')
        assert.ok(await by('cancel-turn').isVisible())
        await click('cancel-turn')
        assert.equal(cancelled,1)
        assert.equal(sent,2)
        assert.equal(checked,3)
        assert.equal((await one(admin,'select state from sa.turns where id=$1',[second])).state,'CANCELLED')
        assert.equal(await page.locator('.messages .mine').count(),1)
        await admin.query(`insert into sa.turns(owner,id,thread,digest,state,service_day,epoch,created,expires,reserve,billed,reported_input,blocked)
          select owner,gen_random_uuid(),thread,'fixture','COMMITTED',service_day,epoch,created,expires,1,1,1,true
          from sa.turns cross join generate_series(1,78) where id=$1`,[first])
        await click('sample4')
        assert.match(await page.locator('[role=status]').textContent(),/20/)
        assert.equal(sent,3)
        assert.equal(await by('sample4').count(),1)
        await click('hide')
        assert.equal(await page.locator('.mine,[role=status],[data-do=check-turn]').count(),0)
        assert.deepEqual(errors,[])
        console.log('Usage UI passed',width,'lost response, lost lookup, original ID, in-flight cancel, 20 left, conceal')
      }finally{await ctx.close()}
    }
  }finally{try{await browser?.close()}finally{await close()}}
})
