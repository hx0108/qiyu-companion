// A simulated mobile user may send only a reviewed template. No free input or real model.
import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {withPG} from './isolated-pg.mjs'
import {startLab} from '../src/lab.mjs'
import {one} from '../src/data.mjs'
import {mkdir} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'

const repo=new URL('../',import.meta.url).pathname.endsWith('/markets/me-sa/')
const dir=new URL((repo?'../../../':'../')+'output/playwright/me-sa-starters/',import.meta.url)
await mkdir(dir,{recursive:true})
await withPG(async(stores,admin)=>{
  const {origin,close}=await startLab(stores)
  const audit=()=>one(admin,'select (select count(*)::int from sa.turns) as turns,'+
    '(select count(*)::int from sa.accounts where first_success is not null) as started,'+
    '(select count(*)::int from sa.assets) as saved,(select count(*)::int from sa.candidates) as pending')
  let browser
  try{
    browser=await chromium.launch({channel:'chrome',headless:true})
    for(const [width,height,lang,n] of [[402,874,'ar',0],[390,844,'en',1],[320,660,'ar',2]]){
      const ctx=await browser.newContext({viewport:{width,height},serviceWorkers:'block'})
      const p=await ctx.newPage()
      const requests=[],errors=[]
      const by=key=>p.locator('[data-do="'+key+'"]')
      const idle=()=>p.locator('main[aria-busy=true]').waitFor({state:'hidden'})
      const go=async(...steps)=>{
        for(const k of steps){
          await by(k).first().click()
          await idle()
          assert.equal(await p.locator('[role=alert]').count(),0,k)
        }
      }
      const counts=sent=>({turns:n+sent,started:n+sent,saved:0,pending:0})
      p.on('pageerror',e=>errors.push(e.name))
      p.setDefaultTimeout(9000)
      await ctx.route('**/*',route=>{
        const url=new URL(route.request().url())
        if(url.origin!==origin){errors.push('outside lab');return route.abort()}
        if(url.pathname.endsWith('/messages'))requests.push(route.request().postDataJSON())
        return route.continue()
      })
      try{
        await p.goto(origin)
        if(lang==='en')await go('locale')
        await go('start')
        await p.locator('input[type=email]').fill('guest'+String(n+1)+'@example.invalid')
        await go('request','fill','verify','adult','accept','leen','neutral-tone','natural','mem-on','create','chat')
        if(width===320)await p.evaluate(()=>document.documentElement.style.fontSize='200%')
        assert.equal(await by('send-draft').count(),0)
        await go('starter-0','clear-draft')
        assert.equal(await p.locator('output').count(),0)
        await go('starter-2','new')
        assert.equal(await p.locator('output').count(),0)
        await go('starter-1')
        await p.locator('.chat-choices summary').click()
        await go('pause-chat')
        assert.equal(await p.locator('.starter').count(),0)
        await go('resume-chat')
        assert.equal(await by('send-draft').count(),0)
        await go('starter-'+n)
        const expected=await by('starter-'+n).innerText()
        const draft=p.locator('output')
        assert.equal(await draft.innerText(),expected)
        assert.equal(await draft.getAttribute('lang'),lang)
        assert.ok(await p.evaluate(()=>document.querySelector('main').scrollWidth<=document.querySelector('main').clientWidth+1))
        assert.ok(await by('send-draft').evaluate(b=>{
          const rect=b.getBoundingClientRect()
          return rect.y>=0&&rect.bottom<=innerHeight&&document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2)===b
        }))
        if(width!==320)await p.screenshot({path:fileURLToPath(new URL('draft-'+lang+'.png',dir))})
        await go('locale')
        assert.equal(await draft.innerText(),expected)
        assert.equal(await draft.getAttribute('lang'),lang)
        assert.equal(requests.length,0)
        assert.deepEqual(await audit(),counts(0))
        await by('send-draft').evaluate(el=>{el.click();el.click()})
        await idle()
        await p.locator('.messages .mine').waitFor()
        assert.equal(requests.length,1)
        assert.equal(requests[0].text,expected)
        assert.equal(requests[0].language,lang)
        assert.equal(await p.locator('.messages .mine').innerText(),expected)
        assert.equal(await p.locator('.starter,[data-do=save]').count(),0)
        assert.deepEqual(await audit(),counts(1))
        await go('new','starter-1','hide')
        assert.equal(await p.locator('output,.starter,.messages,.art,nav').count(),0)
        assert.equal(requests.length,1)
        assert.deepEqual(await audit(),counts(1))
        assert.equal(await p.evaluate(()=>localStorage.length+sessionStorage.length),0)
        assert.deepEqual(errors,[])
        console.log('PASS',width,lang,'draft, clear, room change, pause, locale, double submit, trial after one commit, no memory, cover')
      }catch(e){
        console.error('Starter check failed',width,lang,e.name,e.code==='ERR_ASSERTION'?e.message:'',
          e.stack?.split('\n').find(x=>x.includes('starter-browser.mjs:')))
        throw e
      }finally{await ctx.close()}
    }
  }finally{try{await browser?.close()}finally{await close()}}
})
