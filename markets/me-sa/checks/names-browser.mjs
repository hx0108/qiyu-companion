import {chromium} from 'playwright-core'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'
import {withPG} from './isolated-pg.mjs'
import {startLab} from '../src/lab.mjs'

await withPG(async stores=>{
  const {origin,close}=await startLab(stores,{syntheticText:true})
  let browser
  try{
    browser=await chromium.launch({channel:'chrome',headless:true})
    for(const [n,width,arabic] of [[1,320,true],[2,390,false]]){
      const ctx=await browser.newContext({viewport:{width,height:width===320?720:844},serviceWorkers:'block'})
      try{
        const errors=[]
        let disconnect=false,stops=0
        await ctx.route('**/*',route=>{
          const url=new URL(route.request().url())
          if(url.origin!==origin){errors.push('external');return route.abort()}
          if(url.pathname.endsWith('/stop-nickname')){
            stops++
            if(disconnect)return route.abort()
          }
          return route.continue()
        })
        const p=await ctx.newPage()
        p.setDefaultTimeout(10000)
        p.on('pageerror',e=>errors.push(e.name))
        const by=k=>p.locator('[data-do="'+k+'"]').first()
        const go=async(...keys)=>{
          for(const key of keys){
            await by(key).click()
            await p.locator('main[aria-busy=true]').waitFor({state:'hidden'})
            assert.ok(await p.locator('main').evaluate(m=>m.scrollWidth<=m.clientWidth+1),'overflow '+key)
          }
        }
        const pick=(k,v)=>p.locator('select[name="'+k+'"]').selectOption(v)
        const greeting=p.locator('[data-greeting]')
        const nick=arabic?'Noor':'نور',alias=arabic?'Morning Dew':'فجر'
        await p.goto(origin)
        if(!arabic)await go('locale')
        await go('start')
        await p.locator('input[type=email]').fill('guest'+String(n)+'@example.invalid')
        await go('request','fill','verify','adult','accept','leen')
        assert.equal(await p.locator('[name=characterLabel]').count(),1)
        await pick('characterLabel',alias)
        await go('neutral-tone')
        assert.equal(await p.locator('[name=nickname]').inputValue(),'')
        await pick('nickname',nick)
        await go('locale','locale')
        assert.equal(await p.locator('[name=nickname]').inputValue(),nick)
        await go('natural','mem-off')
        assert.ok((await p.locator('main').innerText()).includes(nick))
        await go('create')
        assert.equal(await greeting.textContent(),nick)
        assert.ok((await p.locator('h1').innerText()).includes(alias))
        if(process.argv.includes('--capture'))await p.screenshot({path:fileURLToPath(new URL('../names-'+width+'.png',import.meta.url))})
        await go('locale')
        assert.equal(await greeting.textContent(),nick)
        await go('locale','chat')
        disconnect=true
        await go('stop-nickname')
        assert.equal(stops,1)
        await go('home')
        assert.equal(await greeting.count(),0)
        assert.equal(await p.locator('[data-name-warning]').count(),1)
        disconnect=false
        await go('stop-nickname')
        assert.equal(stops,2)
        assert.equal(await p.locator('[data-name-warning]').count(),0)
        assert.equal(await greeting.count(),0)
        await go('profile','settings')
        assert.equal(await p.locator('[name=nickname]').inputValue(),'')
        assert.equal(await p.locator('[name=characterLabel]').inputValue(),alias)
        await pick('nickname',nick)
        await go('apply','home')
        assert.equal(await greeting.textContent(),nick)
        await go('without')
        await p.locator('[data-compose]').fill(arabic?'لا تناديني كذا':'Please stop using my nickname')
        await go('send-input')
        assert.match(await p.locator('[role=alert]').innerText(),arabic?/اللقب/:/Nickname off/)
        assert.equal(await p.locator('.messages p').count(),0)
        await go('home')
        assert.equal(await greeting.count(),0)
        await go('profile','settings')
        await pick('nickname',nick)
        await go('apply','home')
        assert.equal(await greeting.textContent(),nick)
        await go('hide')
        assert.equal(await p.locator('main').getAttribute('data-view'),'private')
        const content=await p.locator('main').innerHTML()
        for(const value of [nick,alias])assert.ok(!content.includes(value))
        assert.ok(await p.evaluate(()=>!localStorage.length&&!sessionStorage.length))
        assert.deepEqual(errors,[])
        console.log('PASS',width,'cross-script greeting, independent names, failed stop suppression, retry, chat refusal, hide and no persistent storage')
      }finally{await ctx.close()}
    }
  }finally{await browser?.close();await close()}
})
