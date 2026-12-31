// Local synthetic accounts only. No screenshots, persisted browser profile, cookies or response bodies in output.
import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {withPG} from './isolated-pg.mjs'
import {startLab} from '../src/lab.mjs'

await withPG(async stores=>{
  const {origin,close}=await startLab(stores)
  let browser
  try{
    browser=await chromium.launch({channel:'chrome',headless:true})
    const ctx=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block'})
    const errors=[]
    await ctx.route('**/*',route=>{
      if(new URL(route.request().url()).origin===origin)return route.continue()
      errors.push('unexpected destination')
      return route.abort()
    })
    const tab=async()=>{
      const p=await ctx.newPage()
      p.setDefaultTimeout(9000)
      p.on('pageerror',()=>errors.push('page error'))
      await p.goto(origin)
      return p
    }
    const button=(p,key)=>p.locator('[data-do="'+key+'"]')
    async function click(p,key){
      await button(p,key).first().click()
      await p.locator('main[aria-busy=true]').waitFor({state:'hidden'})
    }
    async function login(p,guest){
      await click(p,'start')
      await p.locator('input[type=email]').fill('guest'+String(guest)+'@example.invalid')
      await p.locator('input[type=checkbox]').check()
      for(const key of ['request','fill','verify','adult','accept','leen','warm','natural','mem-off','create','chat','sample4'])await click(p,key)
      await p.locator('.messages .mine').first().waitFor()
    }
    async function clean(p){
      assert.equal(await p.locator('input,.art,.card,.messages,.proof,nav').count(),0)
      assert.equal(await p.evaluate(()=>localStorage.length+sessionStorage.length),0)
    }
    const a=await tab()
    await login(a,1)
    const events=[]
    a.on('response',res=>{
      const path=new URL(res.url()).pathname.split('/').at(-1)
      if(['lock','email-challenges','reauth'].includes(path))events.push([path,res.status()])
    })
    await ctx.setOffline(true)
    await click(a,'hide')
    await button(a,'unlock').waitFor()
    await a.getByRole('alert').waitFor()
    await clean(a)
    await ctx.setOffline(false)
    await click(a,'unlock')
    assert.deepEqual(events,[['lock',200],['email-challenges',200]])
    await click(a,'fill')
    await click(a,'verify')
    await button(a,'chat').last().waitFor()
    assert.deepEqual(events.at(-1),['reauth',201])
    console.log('Offline concealment and relock before reauthentication passed')

    const b=await tab()
    await login(b,2)
    await a.locator('main[data-view=concealed]').waitFor()
    await clean(a)
    await click(a,'reset')
    await button(a,'start').waitFor()
    assert.equal(await b.locator('.messages .mine').count(),1)
    console.log('Same browser, new account clears the previous page without locking the new session')
    await b.goto(origin+'/lab.css')
    await b.goBack()
    await b.locator('main[data-view=start],main[data-view=private],main[data-view=concealed]').waitFor()
    assert.equal(await b.locator('.messages,.proof,.card,nav,input').count(),0)
    assert.deepEqual(errors,[])
    console.log('History return protected, no unexpected requests or page errors')
  } finally {
    try{await browser?.close()}finally{await close()}
  }
})
