import {createRequire} from 'node:module'
import assert from 'node:assert/strict'
import {mkdir} from 'node:fs/promises'
import {startLab} from '../src/lab.mjs'
import {withPG} from './isolated-pg.mjs'
import {consoleSession} from './ops-console.mjs'

async function acceptance(origin) {
  const {chromium}=createRequire(import.meta.url)('playwright-core')
  const browser=await chromium.launch({channel:'chrome',headless:true})
  const repo=new URL('../',import.meta.url).pathname.endsWith('/markets/me-sa/')
  const dir=new URL((repo?'../../../':'../')+'output/playwright/me-sa-integrated/',import.meta.url)
  const {fileURLToPath}=await import('node:url')
  await mkdir(dir,{recursive:true})
  try {
    let n=0
    for(const [width,height,ar] of [[402,874,true],[390,844,false],[320,660,true],[430,932,false],[844,390,true]]) {
      const ctx=await browser.newContext({viewport:{width,height},serviceWorkers:'block'})
      const errors=[]
      await ctx.route('**/*',route=>{
        if(new URL(route.request().url()).origin===origin)return route.continue()
        errors.push('unexpected network')
        return route.abort()
      })
      const p=await ctx.newPage()
      p.on('pageerror',e=>errors.push(e.message))
      p.setDefaultTimeout(4500)
      const by=k=>p.locator('[data-do="'+k+'"]')
      const click=async key=>{
        await by(key).click()
        await p.locator('[aria-busy="true"]').waitFor({state:'hidden'})
      }
      const snap=async key=>{
        await p.locator('[aria-busy="true"]').waitFor({state:'hidden'})
        const ok=await p.evaluate(()=>document.querySelector('#app').scrollWidth<=document.querySelector('#app').clientWidth+1)
        assert.ok(ok,key+' overflow '+width)
        const rtl=await p.locator('html').getAttribute('dir')==='rtl'
        if(width===402||width===390)await p.screenshot({path:fileURLToPath(new URL(key+(rtl?'-ar':'-en')+'.png',dir))})
      }
      try {
        await p.goto(origin)
        if(!ar)await click('locale')
        await by('start').waitFor()
        await snap('arrival')
        await click('help')
        await click('guest-UNSAFE_MAIL')
        await click('guest-status')
        await click('back')
        await click('start')
        await p.locator('input[type=email]').fill('guest'+String(++n)+'@example.invalid')
        await click('request')
        await click('fill')
        await click('verify')
        await click('adult')
        await click('accept')
        await click('leen')
        await click('warm')
        await click('natural')
        await click('mem-on')
        await click('create')
        await by('chat').waitFor()
        await snap('home')
        await click('profile')
        await click('access')
        await click('profile')
        await click('settings')
        await p.locator('[name="scenery"]').uncheck()
        await click('apply')
        await click('home')
        assert.equal(await p.locator('.art').count(),0)
        await click('chat')
        await click('sample0')
        await click('save')
        await click('confirm')
        await by('erase').waitFor()
        await snap('memory')
        await click('locale')
        await click('chat')
        await click('new')
        await click('sample3')
        await p.getByText(ar?'short replies':'ردود قصيرة',{exact:true}).waitFor()
        await snap('chat')
        await click('memory')
        await click('erase')
        await click('erase-ok')
        await click('chat')
        await click('new')
        await click('sample3')
        await p.getByText(ar?/not using saved/:/لا أستخدم/).waitFor()
        await click('temp')
        await click('temp-ok')
        await click('sample4')
        await p.getByText(ar?'I hear you.':'أنا أسمعك.',{exact:true}).waitFor()
        await click('end-temp')
        await p.locator('.messages summary').first().click()
        await p.locator('[data-do^="report-"]').first().click()
        await click('flag-privacy')
        await click('clear')
        await click('remove-ok')
        assert.equal(await p.locator('.messages .mine').count(),0)
        if(width===320){
          await p.evaluate(()=>{document.documentElement.style.fontSize='200%'})
          await snap('large-type')
          await p.evaluate(()=>{document.documentElement.style.fontSize=''})
        }
        await click('profile')
        let resume,notify
        const delayed=new Promise(resolve=>{resume=resolve})
        const active=new Promise(resolve=>{notify=resolve})
        await p.route('**/me/v1/entitlements',async route=>{
          const response=await route.fetch()
          notify()
          await delayed
          await route.fulfill({response})
        },{times:1})
        await by('access').click()
        let timeout
        try{await Promise.race([active,new Promise((_,reject)=>{timeout=setTimeout(()=>reject(Error('Request did not start')),6000)})])}
        finally{clearTimeout(timeout)}
        await p.evaluate(()=>{
          document.querySelector('[data-do="hide"]').addEventListener('click',()=>{
            const t=performance.now()
            requestAnimationFrame(()=>{
              window.firstCover={ms:performance.now()-t,hidden:document.querySelector('main').dataset.view==='private'&&
                !document.querySelector('.messages,.art,.card,[data-do="access"],input')}
            })
          },{once:true})
        })
        const start=performance.now()
        await by('hide').click()
        await by('unlock').waitFor()
        const coverMs=performance.now()-start
        resume()
        await p.waitForFunction(()=>window.firstCover)
        const seen=await p.evaluate(()=>window.firstCover)
        assert.equal(seen.hidden,true)
        await p.locator('[aria-busy="true"]').waitFor({state:'hidden'})
        assert.equal(await p.locator('main').getAttribute('data-view'),'private')
        assert.equal(await p.locator('.messages,.art').count(),0)
        await click('unlock')
        await click('fill')
        await click('verify')
        await click('profile')
        await click('close-account')
        await click('confirm-close')
        await click('receipt')
        await by('receipt').waitFor()
        assert.equal(await p.locator('.proof code').isVisible(),false)
        const proof=await p.locator('.proof code').textContent()
        await click('reset')
        await click('help')
        await click('lookup')
        await p.locator('input[type="password"]').fill(proof)
        await click('lookup-close')
        await by('receipt').waitFor()
        assert.ok((await p.locator('.proof code').textContent())!==proof)
        await click('hide')
        assert.equal(await p.locator('code').count(),0)
        assert.equal(await p.locator('main').getAttribute('data-view'),'concealed')
        assert.equal(await p.locator('.messages,.art').count(),0)
        assert.equal(await p.evaluate(()=>localStorage.length+sessionStorage.length),0)
        assert.deepEqual(errors,[])
        console.log(width,ar?'ar':'en','passed, automation + cover ms',Math.round(coverMs),'click to next frame ms',Math.round(seen.ms))
      } catch(e) {
        console.error('browser failed at',width,await p.locator('main').getAttribute('data-view'),
          await p.locator('button').evaluateAll(nodes=>nodes.map(x=>x.dataset.do)),errors)
        throw e
      } finally {await ctx.close()}
    }
  } finally {await browser.close()}
}
const editable=process.argv.includes('--synthetic-text')
if(editable&&!process.argv.includes('--interactive'))throw Error('INTERACTIVE_ONLY')
await withPG(async stores=>{
  const {origin,close}=await startLab(stores,editable?{syntheticText:true}:{})
  try{
    if(process.argv.includes('--interactive')){
      console.log(editable?'Local simulated replies. Invented text only. No personal data.':'Local synthetic lab only',origin)
      await new Promise(resolve=>{
        const timer=setTimeout(()=>stop(),15*60*1000)
        let closed=false
        const stop=()=>{
          if(closed)return
          closed=true
          clearTimeout(timer)
          process.off('SIGINT',stop)
          process.off('SIGTERM',stop)
          panel.close()
          resolve()
        }
        const panel=consoleSession(stores,stop)
        process.once('SIGINT',stop)
        process.once('SIGTERM',stop)
      })
    } else await acceptance(origin)
  }finally{await close()}
})
