// Synthetic shared-phone acceptance. No provider, external addresses or session values in output.
import {chromium} from 'playwright-core'
import {setTimeout as wait} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'
import {startLab} from '../src/lab.mjs'
import {withPG} from './isolated-pg.mjs'
await withPG(async stores=>{
  const {origin,close}=await startLab(stores)
  let browser
  try{
    browser=await chromium.launch({channel:'chrome',headless:true})
    const ctx=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block'})
    const errors=[]
    await ctx.route('**/*',r=>{
      if(new URL(r.request().url()).origin!==origin){errors.push('outside origin');return r.abort()}
      return r.continue()
    })
    const p=await ctx.newPage()
    p.setDefaultTimeout(10000)
    p.on('pageerror',err=>errors.push(err.name))
    const btn=k=>p.locator('[data-do="'+k+'"]').first()
    const stepsFor=page=>async(...keys)=>{
      for(const key of keys){
        await page.locator('[data-do="'+key+'"]').first().click()
        await page.locator('main[aria-busy=true]').waitFor({state:'hidden'})
      }
    }
    const steps=stepsFor(p)
    const saved=()=>p.evaluate(()=>localStorage.length+sessionStorage.length)
    const mine=()=>p.locator('.messages .mine').allTextContents()
    await p.goto(origin)
    await steps('start')
    await p.locator('input[type=email]').fill('guest1@example.invalid')
    await p.locator('input[type=checkbox]').check()
    await steps('request','fill','verify','adult','accept','leen','warm','natural','mem-on','create','chat','sample0','save','confirm','chat','without','sample4')
    const expected=await mine()
    assert.equal(expected.length,1)
    await steps('new','sample1')
    await p.locator('.chat-choices summary').click()
    const off=p.locator('[data-do="switch-chat"]').filter({hasText:'دون ذكريات'})
    assert.equal(await off.count(),1)
    await off.click()
    await p.locator('main[aria-busy=true]').waitFor({state:'hidden'})
    assert.deepEqual(await mine(),expected)
    console.log('PASS prior to lock, 3 rooms and different content, no-memory room explicitly selected')
    await steps('hide')
    await btn('unlock').waitFor()
    assert.equal(await saved(),0)
    assert.equal(await p.locator('nav,.art,.messages,.draft,.choice').count(),0)
    console.log('PASS lock clears chats, controls, preview, local and session storage')
    await steps('unlock','fill','verify')
    const verified=Date.now()
    assert.equal(await p.locator('main').getAttribute('data-view'),'chat')
    await steps('locale')
    assert.deepEqual(errors,[])
    const same=JSON.stringify(await mine())===JSON.stringify(expected)
    const noMemory=await p.getByText('Chat without saved memories',{exact:true}).count()===1
    console.log('After re-verification and locale change, same conversation:',same,'memory off:',noMemory)
    assert.ok(same&&noMemory,'Expected originally selected no-memory conversation after verifying identity')
    await steps('sample3')
    await p.getByText(/not using saved/).waitFor()
    assert.equal(await btn('save').count(),0)
    console.log('PASS explicit re-verification and language switch preserve original room, no implicit memory read or write')
    await steps('hide')
    // Wait out the normal resend period for this address. No bypass and no changes to clocks.
    await wait(Math.max(0,verified+61000-Date.now()))
    const other=await browser.newContext({viewport:{width:320,height:680},serviceWorkers:'block'})
    await other.route('**/*',r=>{
      if(new URL(r.request().url()).origin!==origin){errors.push('outside origin');return r.abort()}
      return r.continue()
    })
    const b=await other.newPage()
    b.setDefaultTimeout(10000)
    b.on('pageerror',err=>errors.push(err.name))
    const second=stepsFor(b)
    await b.goto(origin)
    await second('locale','start')
    await b.locator('input[type=email]').fill('guest1@example.invalid')
    await second('request','fill','verify','chat')
    if(!await b.getByText('Chat without saved memories',{exact:true}).count()){
      await b.locator('.chat-choices summary').click()
      const selected=b.locator('[data-do="switch-chat"]').filter({hasText:'Without memory'})
      assert.equal(await selected.count(),1)
      await selected.click()
      await b.locator('main[aria-busy=true]').waitFor({state:'hidden'})
    }
    assert.equal(await b.locator('.messages .mine').count(),2)
    await second('clear','remove-ok')
    await other.close()
    await steps('unlock','fill','verify')
    const empty=async()=>{
      assert.equal(await p.locator('.messages,.draft,[data-do=save],[data-do=sample0]').count(),0)
      assert.equal(await p.locator('[data-do="switch-chat"]').count(),2)
      assert.ok(await p.locator('main').evaluate(m=>m.scrollWidth<=m.clientWidth+1))
      if(process.argv.includes('--capture')){
        const lang=await p.locator('html').getAttribute('lang')
        assert.ok(['ar-SA','en'].includes(lang))
        await p.screenshot({path:fileURLToPath(new URL('../choose-chat-'+lang+'.png',import.meta.url))})
      }
    }
    await empty()
    await steps('locale','home','talk')
    await empty()
    await steps('switch-chat')
    assert.equal(await p.locator('.messages .mine').count(),1)
    assert.deepEqual(errors,[])
    await steps('profile','exit')
    assert.equal(await saved(),0)
    console.log('PASS second device deleted original conversation while locked. Explicit selection required across language and home navigation')
  }finally{try{await browser?.close()}finally{await close()}}
})
