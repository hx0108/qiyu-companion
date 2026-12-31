import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright-core'
import {withPG} from './isolated-pg.mjs'
import {startLab} from '../src/lab.mjs'

// Synthetic data only. Do not capture a code, identity, chat, grant or internal proof.
await withPG(async stores=>{
  const {origin,close}=await startLab(stores)
  let browser
  try{
    browser=await chromium.launch({channel:'chrome',headless:true})
    for(const [width,lang,account] of [[320,'ar-SA',1],[390,'en',2],[390,'ar-SA',3],[320,'en',4],[390,'en',5]]){
      const ctx=await browser.newContext({viewport:{width,height:width===320?690:844},serviceWorkers:'block'})
      const errors=[],events=[]
      try{
        await ctx.route('**/*',async route=>{
          const req=route.request(),url=new URL(req.url())
          if(url.origin!==origin){errors.push('outside origin');return route.abort()}
          if(req.method()==='PUT'||url.pathname.endsWith('/auth/reauth'))events.push(url.pathname.split('/').at(-1))
          if(account===5&&url.pathname.endsWith('/device/privacy')){
            const committed=await route.fetch()
            if(committed.status()!==200)errors.push('device update failed')
            return route.abort()
          }
          return route.continue()
        })
        const p=await ctx.newPage()
        p.on('pageerror',e=>errors.push(e.name))
        p.on('dialog',d=>d.accept())
        p.setDefaultTimeout(12000)
        const by=k=>p.locator('[data-do="'+k+'"]').first()
        const idle=()=>p.locator('main[aria-busy=true]').waitFor({state:'hidden'})
        const steps=async(...keys)=>{
          for(const key of keys){
            await by(key).click()
            await idle()
            assert.ok(await p.locator('main').evaluate(m=>m.scrollWidth<=m.clientWidth+1),'overflow after '+key)
          }
        }
        const view=k=>p.locator('main[data-view="'+k+'"]').waitFor()
        const capture=async name=>{
          if(process.argv.includes('--capture'))
            await p.screenshot({path:fileURLToPath(new URL('../return-'+name+'-'+lang+'.png',import.meta.url))})
        }
        await p.goto(origin)
        if(lang==='en')await steps('locale')
        await steps('start')
        await p.locator('input[type=email]').fill('guest'+String(account)+'@example.invalid')
        await steps('request','fill','verify','adult','accept','leen','warm','natural','mem-on','create')
        if(account<3){
          await steps('chat','sample0','save','confirm','profile','privacy','withdraw')
          await view('profile')
          assert.equal(await p.locator('.messages,nav,[data-do=accept]').count(),0)
          assert.deepEqual(events,['SERVICE','MEMORY','SERVICE'])
          await steps('return-chat')
          await view('confirm-mail')
          await steps('cancel-code','return-chat','renew','fill','verify')
          await view('consent')
          await capture('terms')
          assert.deepEqual(events,['SERVICE','MEMORY','SERVICE','reauth'])
          assert.equal(await p.locator('nav,.messages,[data-do=chat]').count(),0)
          await steps('accept','memory')
          assert.equal(await p.locator('[data-do^=suspend-]').count(),0)
          await steps('privacy','toggle-memory','privacy-back','memory')
          assert.deepEqual(events,['SERVICE','MEMORY','SERVICE','reauth','SERVICE','MEMORY'])
          assert.equal(await p.locator('[data-do^=suspend-]').count(),1)
          await steps('chat','new','sample3')
          await p.getByText(lang==='en'?/not using saved/:/لا أستخدم/).waitFor()
          await steps('memory')
          await p.locator('[data-do^=suspend-]').click()
          await idle()
          await steps('locale','chat','new','sample3')
          await p.getByText(lang==='en'?'ردود قصيرة':'short replies',{exact:true}).waitFor()
          console.log('PASS',lang,width,'withdrawal, cancel verification, new code, explicit agreement, opt-in and individual cross-language resumption')
        }else if(account===5){
          await steps('profile','access','shared-on')
          await view('private')
          await p.getByText(/Device setting unconfirmed/).waitFor()
          assert.deepEqual(events,['SERVICE','MEMORY','privacy'])
          assert.equal(await p.locator('.messages,nav,[data-do=shared-off]').count(),0)
          console.log('PASS device setting committed but receipt lost, conceal without retry or success message')
        }else{
          await steps('profile','access','shared-on','access')
          await capture('device')
          await steps('shared-off')
          await view('confirm-mail')
          assert.deepEqual(events,['SERVICE','MEMORY','privacy'])
          await steps('renew','fill','verify')
          await view('profile')
          assert.deepEqual(events,['SERVICE','MEMORY','privacy','reauth','privacy'])
          await steps('access')
          assert.equal(await by('shared-on').count(),1)
          await steps('shared-on','chat')
          await p.evaluate(()=>{
            Object.defineProperty(document,'hidden',{configurable:true,value:true})
            document.dispatchEvent(new Event('visibilitychange'))
          })
          await view('private')
          assert.equal(await p.locator('.messages,nav,.art,.draft').count(),0)
          console.log('PASS',lang,width,'enable, re-verify before disabling, enable again and conceal on simulated background event')
        }
        assert.deepEqual(errors,[])
        assert.equal(await p.evaluate(()=>localStorage.length+sessionStorage.length),0)
      }finally{await ctx.close()}
    }
  }finally{try{await browser?.close()}finally{await close()}}
})
