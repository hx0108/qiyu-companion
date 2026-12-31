// One local Chrome context per case. No real addresses, credentials or outside routes.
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
    for(const [width,guest] of [[320,1],[390,2]]){
      const ctx=await browser.newContext({viewport:{width,height:width===320?680:844},serviceWorkers:'block'})
      const errors=[],requests=[]
      let gate
      try{
        await ctx.route('**/*',async route=>{
          const url=new URL(route.request().url())
          if(url.origin!==origin){errors.push('outside origin');return route.abort()}
          const last=url.pathname.split('/').at(-1)
          requests.push(last)
          if(last==='refresh'&&gate){
            const pair=gate
            const reply=await route.fetch()
            pair.ready.resolve(reply.status())
            await pair.release.promise
            return route.fulfill({response:reply})
          }
          return route.continue()
        })
        const count=name=>requests.filter(x=>x===name).length
        const button=(p,key)=>p.locator('[data-do="'+key+'"]').last()
        const idle=p=>p.locator('main[aria-busy="true"]').waitFor({state:'hidden'})
        const click=async(p,key)=>{await button(p,key).click();await idle(p)}
        const next=async(p,...keys)=>{for(const k of keys)await click(p,k)}
        const prepare=async account=>{
          const p=await ctx.newPage()
          p.on('pageerror',err=>errors.push(err.name))
          p.setDefaultTimeout(10000)
          await p.goto(origin)
          if(width===390)await click(p,'locale')
          await click(p,'start')
          await p.locator('input[type=email]').fill('guest'+String(account)+'@example.invalid')
          await p.locator('input[type=checkbox]').uncheck()
          await next(p,'request','fill')
          return p
        }
        const clean=async p=>{
          assert.equal(await p.locator('input,.messages,.proof,nav,.art').count(),0)
          assert.equal(await p.evaluate(()=>localStorage.length+sessionStorage.length),0)
        }
        // Playwright's clock is context-wide. Finish at server time so the other tab's
        // fresh ten-minute challenge is never issued to a browser half an hour ahead.
        const base=Date.now()-30*60000
        await ctx.clock.setFixedTime(base)
        const page=await prepare(guest)
        await next(page,'verify','adult','accept','leen','warm','natural','mem-off','create','chat','temp')
        await page.locator('select[name=temporary]').selectOption('LISTEN_FIRST')
        await click(page,'temp-ok')
        const {family}=await one(admin,'select family from sa.sessions where not revoked and not locked order by issued desc limit 1')
        const sessions=()=>one(admin,'select count(*)::int as total,count(*) filter(where not revoked)::int as alive,'+
          'count(*) filter(where locked and not revoked)::int as locked,count(distinct absolute_end)::int as deadlines '+
          'from sa.sessions where family=$1',[family])
        // Expire only this test access grant. The family still has its original absolute limit.
        const expired=await admin.query('update sa.sessions set expires=$2 where family=$1 and not revoked',[family,Date.now()-1])
        assert.equal(expired.rowCount,1)
        await ctx.clock.setFixedTime(base+16*60000)
        await click(page,'sample4')
        await page.locator('.theirs').last().waitFor()
        assert.equal(await page.locator('.theirs').last().textContent(),width===320?'أنا أسمعك. لا داعي للاستعجال.':'I’m listening. There’s no rush.')
        assert.equal(count('refresh'),1)
        assert.equal(count('messages'),1)
        assert.deepEqual(await sessions(),{total:2,alive:1,locked:0,deadlines:1})
        assert.equal(await page.evaluate(()=>localStorage.length+sessionStorage.length),0)
        console.log('PASS',width,'expired access renewed once, same temporary preference and absolute expiry, one reply')

        const second=width===390?await prepare(3):null
        gate={ready:Promise.withResolvers(),release:Promise.withResolvers()}
        await ctx.clock.setFixedTime(base+30*60000)
        const fresh=page.waitForRequest('**/auth/refresh')
        await button(page,'sample4').click()
        await fresh
        const result=await Promise.race([gate.ready.promise,new Promise(resolve=>
          AbortSignal.timeout(10000).addEventListener('abort',()=>resolve('RENEWAL_TIMEOUT'),{once:true}))])
        assert.equal(result,201)
        if(!second){
          const locked=page.waitForResponse('**/privacy/lock')
          await button(page,'hide').click()
          await page.locator('main[data-view="private"]').waitFor()
          await clean(page)
          assert.equal(count('lock'),0)
          gate.release.resolve()
          assert.equal((await locked).status(),200)
          await clean(page)
          assert.deepEqual(await sessions(),{total:3,alive:1,locked:1,deadlines:1})
          assert.equal(count('messages'),1)
          console.log('PASS',width,'hide wins over late renewal, successor locked, no queued message')
        }else{
          await button(second,'verify').click()
          await second.waitForFunction(async()=>{
            const q=await navigator.locks.query()
            return q.pending.some(x=>x.name==='me-sa-session')&&q.held.some(x=>x.name==='me-sa-session')
          })
          assert.equal(count('email-sessions'),1)
          gate.release.resolve()
          await second.locator('main[data-view="age"]').waitFor()
          await page.locator('main[data-view="concealed"]').waitFor()
          await clean(page)
          assert.equal(count('email-sessions'),2)
          await next(second,'adult','accept','nada','warm','natural','mem-off','create','chat')
          assert.equal(await second.locator('.mine,.theirs').count(),0)
          assert.equal(await second.evaluate(()=>localStorage.length+sessionStorage.length),0)
          console.log('PASS',width,'two tabs serialize rotation and sign-in, former tab covered, new account empty')
        }
        assert.equal(count('refresh'),2)
        assert.deepEqual(errors,[])
      }finally{gate?.release.resolve();await ctx.close()}
    }
  }catch(error){
    console.error('Renewal check failed',error.name,error.stack?.split('\n').find(s=>s.includes('renewal-browser.mjs'))?.trim())
    throw error
  }finally{try{await browser?.close()}finally{await close()}}
})
