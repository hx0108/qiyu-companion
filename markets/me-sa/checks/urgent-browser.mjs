// Mobile browser checks with the real lab, synthetic identities, no contact or remote content.
import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {withPG} from './isolated-pg.mjs'
import {startLab} from '../src/lab.mjs'
import {one} from '../src/data.mjs'
import {serviceDay} from '../src/policy.mjs'
import {digest} from '../src/service.mjs'

await withPG(async(stores,admin)=>{
  const {origin,close}=await startLab(stores)
  let browser
  try{
    browser=await chromium.launch({channel:'chrome',headless:true})
    for(const [width,height,guest,lang] of [[320,660,1,'ar-SA'],[390,844,2,'en'],[844,390,3,'ar-SA']]){
      const ctx=await browser.newContext({viewport:{width,height},serviceWorkers:'block'})
      const page=await ctx.newPage()
      const errors=[],turns=[],lookups=[],cancellations=[]
      const by=key=>page.locator('[data-do="'+key+'"]')
      const view=async name=>page.locator('main[data-view="'+name+'"]').waitFor()
      const click=async key=>{
        await by(key).last().click()
        await page.locator('main[aria-busy=true]').waitFor({state:'hidden'})
      }
      page.setDefaultTimeout(9500)
      page.on('pageerror',e=>errors.push(e.name))
      let gate
      function hold(kind){
        assert.ok(!gate)
        gate={kind,seen:Promise.withResolvers(),release:Promise.withResolvers(),done:Promise.withResolvers()}
        const item=gate
        const timer=setTimeout(()=>item.seen.reject(Error('Expected synthetic request did not arrive')),10000)
        item.seen.promise.then(()=>clearTimeout(timer),()=>clearTimeout(timer))
        return gate
      }
      async function deliver(item){
        gate=null
        item.release.resolve()
        await item.done.promise
        await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))))
      }
      try{
        await ctx.route('**/*',async route=>{
          const req=route.request(),url=new URL(req.url())
          if(url.origin!==origin){errors.push('UNEXPECTED_HOST');return route.abort()}
          if(url.pathname==='/me/v1/turns/cancel')cancellations.push(req.postDataJSON().id)
          if(url.pathname.startsWith('/me/v1/turns/')&&req.method()==='GET')lookups.push(url.pathname.split('/').at(-1))
          if(!url.pathname.endsWith('/messages')||req.method()!=='POST')return route.continue()
          const item=gate
          const data=req.postDataJSON()
          turns.push(data.id)
          if(!item){errors.push('EXTRA_SEND');return route.abort()}
          try{
            if(item.kind==='pending'){
              const room=url.pathname.split('/').at(-2),at=Date.now()
              // Seed a reserved turn only. The POST conflict, cancel, status and quota use the actual service.
              await admin.query(`insert into sa.turns(owner,id,thread,digest,state,service_day,epoch,created,expires,reserve)
                select h.owner,$1,h.id,$2,'DISPATCHED',$3,a.epoch,$4,$5,1024 from sa.threads h
                join sa.accounts a on a.owner=h.owner where h.id=$6`,[data.id,digest([room,data.text,data.language,data.instance]),
                serviceDay(at),at,at+86400000,room])
            }
            if(item.kind==='unavailable'){
              item.seen.resolve('OUTAGE')
              await item.release.promise
              await route.fulfill({status:503,json:{code:'SERVICE_DOWN'}})
            }else{
              const res=await route.fetch()
              const value=await res.json()
              item.seen.resolve(value.state)
              await item.release.promise
              await route.fulfill({response:res})
            }
          }catch(e){
            errors.push(e.name)
            item.seen.reject(e)
            await route.abort().catch(()=>errors.push('ABORT_FAILED'))
          }finally{item.done.resolve()}
        })
        await page.goto(origin)
        if(lang==='en')await click('locale')
        await click('start')
        await page.locator('input[type=email]').fill('guest'+String(guest)+'@example.invalid')
        await page.locator('input[type=checkbox]').check()
        for(const key of ['request','fill','verify','adult','accept','leen','warm','natural','mem-on','create','chat'])await click(key)
        await view('chat')
        assert.equal(await page.locator('html').getAttribute('lang'),lang)
        for(const size of ['200%','']){
          const layout=await page.evaluate(font=>{
            document.documentElement.style.fontSize=font
            const app=document.querySelector('main')
            app.scrollTop=app.scrollHeight
            return [app.scrollWidth<=app.clientWidth+1,...['help','hide'].map(key=>{
              const el=app.querySelector('header [data-do="'+key+'"]')
              if(!el)return false
              const r=el.getBoundingClientRect()
              return r.width>=44&&r.height>=44&&r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight&&
                el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
            })]
          },size)
          assert.deepEqual(layout,[true,true,true],lang+' '+width+' '+size+' chat header '+layout)
        }
        const accepted=hold('committed')
        await by('sample4').click()
        assert.equal(await accepted.seen.promise,'COMMITTED')
        await click('help')
        await view('help')
        await by('guest-UNSAFE_MAIL').waitFor()
        assert.equal(await page.locator('.messages,.art,nav').count(),0)
        await deliver(accepted)
        await view('help')
        await click('back')
        await click('check-turn')
        assert.equal(await page.locator('.messages .mine').count(),1)
        assert.deepEqual(lookups,[turns[0]])
        const waiting=hold('pending')
        await by('sample4').click()
        assert.equal(await waiting.seen.promise,'DISPATCHED')
        await click('cancel-turn')
        await deliver(waiting)
        assert.deepEqual(cancellations,[turns[1]])
        assert.deepEqual(lookups,[turns[0],turns[1]])
        assert.match(await page.locator('[role=alert]').textContent(),lang==='en'?/Cancelled/:/أُلغي/)
        const openMenu=()=>page.locator('details.chat-choices summary').click()
        await openMenu()
        await click('pause-chat')
        assert.equal(await by('resume-chat').count(),1)
        assert.equal(await by('sample4').count(),0)
        assert.equal(await by('sample7').count(),1)
        await click('without')
        assert.equal(await by('sample4').count(),1)
        assert.equal(await page.locator('.messages .mine').count(),0)
        await openMenu()
        assert.equal(await by('switch-chat').count(),1)
        assert.match(await by('switch-chat').textContent(),lang==='en'?/Paused/:/متوقفة/)
        await click('switch-chat')
        assert.equal(await page.locator('.messages .mine').count(),1)
        await click('resume-chat')
        assert.equal(await by('sample4').count(),1)
        await click('profile')
        await click('pause')
        await click('chat')
        for(const key of ['sample4','new','without','resume-chat'])assert.equal(await by(key).count(),0)
        assert.equal(await by('sample7').count(),1)
        await click('pause')
        assert.equal(await by('sample4').count(),1)
        const danger=lang==='en'?/safe to read/:/الآمن قراءة/
        const failure=hold('unavailable')
        await by('sample7').click()
        assert.equal(await failure.seen.promise,'OUTAGE')
        assert.match(await page.locator('[role=alert]').textContent(),danger)
        await deliver(failure)
        await page.locator('main[aria-busy=true]').waitFor({state:'hidden'})
        assert.match(await page.locator('[role=alert]').textContent(),danger)
        await ctx.setOffline(true)
        await click('help')
        await view('help')
        await by('guest-UNSAFE_MAIL').waitFor()
        await click('back')
        await ctx.setOffline(false)
        const dangerHeld=hold('danger')
        await by('sample7').click()
        assert.equal(await dangerHeld.seen.promise,'BLOCKED')
        assert.match(await page.locator('[role=alert]').textContent(),danger)
        await click('hide')
        await view('private')
        await deliver(dangerHeld)
        await view('private')
        assert.equal(await page.locator('.messages,.art,nav,.proof,input,[role=alert]').count(),0)
        assert.equal(turns.length,4)
        assert.equal(new Set(turns).size,4)
        const proof=await one(admin,`select count(*)::int as recorded,
          count(*) filter(where state='COMMITTED')::int as committed,
          count(*) filter(where state='CANCELLED')::int as cancelled,
          count(*) filter(where state='BLOCKED' and reserve=0 and evidence is null and eligible is null and
            body is null and reply is null)::int as safe
          from sa.turns where id=any($1::uuid[])`,[turns])
        assert.deepEqual(proof,{recorded:3,committed:1,cancelled:1,safe:1})
        assert.deepEqual(errors,[])
        console.log('PASS',width,lang,'200% text, delayed reply, cancel, pause and switch, global pause, offline help, 503, danger, cover',proof)
      }finally{
        gate?.release.resolve()
        await ctx.unrouteAll({behavior:'wait'})
        await ctx.close()
      }
    }
  }finally{try{await browser?.close()}finally{await close()}}
},{measureStatements:false})
