import {chromium} from 'playwright-core'
import {randomUUID} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'
import {withPG} from './isolated-pg.mjs'
import {startLab} from '../src/lab.mjs'

// Existing local fixtures only. Do not copy a session, screen credential or user data to the evidence.
await withPG(async(stores,admin)=>{
  const {origin,close}=await startLab(stores)
  let browser
  try{
    browser=await chromium.launch({channel:'chrome',headless:true})
    for(const [account,width,lang,mode] of [[1,390,'ar-SA','normal'],[2,390,'en','normal'],[3,320,'ar-SA','stale'],[4,320,'en','lost']]){
      const ctx=await browser.newContext({viewport:{width,height:width===320?700:844},serviceWorkers:'block'})
      try{
        const errors=[],submissions=[]
        let edits=0
        await ctx.route('**/*',async route=>{
          const req=route.request(),url=new URL(req.url())
          if(url.origin!==origin){errors.push('outside origin');return route.abort()}
          if(url.pathname.endsWith('/characters/edit'))edits++
          if(url.pathname.endsWith('/restore')){
            if(!/\/characters\/[a-f0-9-]+\/persona-versions\/1\/restore$/.test(url.pathname))errors.push('wrong route')
            submissions.push(req.postDataJSON())
            if(mode==='lost'){
              const reply=await route.fetch()
              if(reply.status()!==200)errors.push('restore failed')
              return route.abort()
            }
            if(mode==='stale'){
              // A concurrent confirmation wins just before this request reaches the server.
              const headers=await req.allHeaders()
              const winner=await route.fetch({headers:{...headers,'idempotency-key':randomUUID()}})
              if(winner.status()!==200)errors.push('other submit '+winner.status())
            }
          }
          return route.continue()
        })
        const p=await ctx.newPage()
        p.setDefaultTimeout(12000)
        p.on('pageerror',e=>errors.push(e.name))
        const statuses=[]
        p.on('response',r=>{if(r.url().endsWith('/restore'))statuses.push(r.status())})
        const by=k=>p.locator('[data-do="'+k+'"]').first()
        const go=async(...keys)=>{
          for(const key of keys){
            await by(key).click()
            await p.locator('main[aria-busy=true]').waitFor({state:'hidden'})
            assert.ok(await p.locator('main').evaluate(m=>m.scrollWidth<=m.clientWidth+1),'overflow '+key)
          }
        }
        const view=k=>p.locator('main[data-view="'+k+'"]').waitFor()
        const pick=(name,value)=>p.locator('select[name="'+name+'"]').selectOption(value)
        const forms=()=>p.locator('.version-card bdi').allTextContents()
        const history=async()=>go('profile','settings','personas')
        await p.goto(origin)
        if(lang==='en')await go('locale')
        await go('start')
        await p.locator('input[type=email]').fill('guest'+String(account)+'@example.invalid')
        await go('request','fill','verify','adult','accept','leen')
        await pick('address','FEMININE')
        await pick('selfStyle','MASCULINE')
        await go('locale','locale')
        assert.equal(await p.locator('[name=selfStyle]').inputValue(),'MASCULINE')
        assert.equal(await p.locator('[name=address]').inputValue(),'FEMININE')
        await go('formal','few','mem-off','create')
        await history()
        await go('edit-sama')
        await view('persona-review')
        await pick('selfStyle','NEUTRAL')
        assert.equal(edits,0)
        assert.deepEqual(await forms(),['أنا جاهز أسمعك.','أنا هنا.'])
        await go('persona-confirm')
        await view('home')
        await history()
        await go('restore-1')
        assert.equal(await by('persona-confirm').isDisabled(),true)
        await pick('reason','UNDO_EDIT')
        await go('personas')
        assert.equal(submissions.length,0)
        await go('restore-1')
        assert.equal(await p.locator('[name=reason]').inputValue(),'')
        await pick('reason','PREVIOUS_STYLE')
        if(width===320)await p.evaluate(()=>document.documentElement.style.fontSize='200%')
        await go('locale','locale')
        assert.deepEqual(await forms(),['أنا هنا.','أنا جاهز أسمعك.'])
        if(lang==='ar-SA'){
          const cards=await p.locator('.version-card').allTextContents()
          assert.ok(cards[0].includes('أسلوب مرح')&&cards[1].includes('إنصات هادئ'),'independent style descriptions')
          assert.ok(cards.every(s=>!s.includes('مستمعة')&&!s.includes('صديقة')))
        }
        assert.equal(await p.locator('[name=reason]').inputValue(),'PREVIOUS_STYLE')
        if(process.argv.includes('--capture')&&mode==='normal')
          await p.screenshot({path:fileURLToPath(new URL('../persona-review-'+lang+'.png',import.meta.url))})
        await go('persona-confirm')
        assert.deepEqual(errors,[])
        assert.deepEqual(statuses,mode==='lost'?[]:[mode==='stale'?409:200])
        if(mode==='normal'){
          await view('home')
          await history()
        }else{
          await view('personas')
          await p.locator('[role=alert]').waitFor()
        }
        assert.equal(edits,1)
        assert.deepEqual(submissions,[{expected:2,reason:'PREVIOUS_STYLE',confirmed:true}])
        assert.deepEqual(await forms(),['أنا جاهز أسمعك.'])
        assert.equal(await by('restore-2').count(),1)
        assert.equal(await by('restore-3').count(),0)
        const records=await admin.query('select persona_version,memory,style from sa.accounts')
        assert.equal(records.rowCount,account)
        for(const r of records.rows){
          assert.equal(r.persona_version,3)
          assert.equal(r.memory,false)
          assert.deepEqual([r.style.distance,r.style.address,r.style.few],['FORMAL','FEMININE',true])
        }
        await go('restore-2','hide')
        await view('private')
        assert.equal(await p.locator('.version-card,select,.art,nav').count(),0)
        assert.equal(await p.evaluate(()=>localStorage.length+sessionStorage.length),0)
        assert.deepEqual(errors,[])
        console.log('PASS',width,lang,mode,'separate forms, preview, cancel, locale, explicit restore, current boundaries and concealment')
      }finally{await ctx.close()}
    }
  }finally{try{await browser?.close()}finally{await close()}}
})
