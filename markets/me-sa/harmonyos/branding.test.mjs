import { test } from 'node:test'
import assert from 'node:assert/strict'
import { storyAsset } from '../src/story/routes.mjs'
import { publicDisclosure } from '../src/pilot-disclosure.mjs'
import { noticesFor } from '../src/consent.mjs'
import { mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { offlineLauncher } from '../qa/offline-launcher.mjs'

const out = new URL('../../../output/me-sa-samarna/cold-059/views/', import.meta.url)

// Mock only the public bootstrap, using the same HTML composition as the Saudi member app.
// The real local TLS gateway and native artwork have independent network and digest tests.
for (const mobile of [true, false]) {
  test('Samarna · public sign-in, language and reload on '+(mobile?'mobile':'desktop'), {timeout:60000}, async t => {
    const {browser,close}=await offlineLauncher({channel:'chrome',headless:true,
      args:['--disable-background-networking','--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND']})
    t.after(close)
    await mkdir(out,{recursive:true})
    const origin='https://samarna.invalid'
    const disclosure={...publicDisclosure,contact:'operator@example.invalid'}
    const types={'member.html':'text/html','member.mjs':'text/javascript','member.css':'text/css',
      'story.css':'text/css','story.mjs':'text/javascript','story-faces.webp':'image/webp','story.png':'image/png',
      'welcome-oasis.webp':'image/webp','welcome-scenes.webp':'image/webp','samarna.png':'image/png'}
    const failures=[]
    const context=await browser.newContext({isMobile:mobile,hasTouch:mobile,serviceWorkers:'block'})
    await context.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url()),path=url.pathname
      if(url.origin===origin&&req.method()==='GET'&&!url.search){
        const file=['/ar','/en','/'].includes(path)?'member.html':path.slice(1)
        if(Object.hasOwn(types,file))return route.fulfill({contentType:types[file],body:await storyAsset(file)})
        if(path==='/me/v1/bootstrap')return route.fulfill({json:{market:'SA',csrf:'x'.repeat(43),
          stories:true,notices:noticesFor(disclosure),disclosure,ageDeclaration:{minimum:18,version:'SA-18-v1'}}})
      }
      failures.push('unexpected request')
      return route.abort()
    })
    const page=await context.newPage()
    page.setDefaultTimeout(6000)
    page.on('pageerror',err=>failures.push(err.name))
    const verify=async ar=>{
      const brand=ar?'سَمَرنا':'Samarna'
      await page.locator('[data-view="login"] input[name=email]').waitFor()
      assert.equal(await page.title(),brand)
      assert.equal(await page.locator('html').getAttribute('dir'),ar?'rtl':'ltr')
      assert.equal(await page.locator('header strong').innerText(),brand)
      assert.equal(await page.locator('h1').innerText(),ar?'أهلًا بك في سَمَرنا':'Welcome to Samarna')
      assert.doesNotMatch(await page.locator('#app').innerText(),/Qiyu|قِ?يو/)
      for(const rel of ['icon','apple-touch-icon'])
        assert.equal(await page.locator('link[rel="'+rel+'"]').getAttribute('href'),'/samarna.png')
      assert.equal(await page.locator('body img[src*="samarna.png"], header strong img').count(),0)
      const artwork=await page.evaluate(()=>Array.from(document.querySelectorAll('link[rel=preload]'),
        link=>[link.getAttribute('href'),link.as,link.fetchPriority]))
      assert.deepEqual(artwork,[['/welcome-scenes.webp','image','auto'],['/welcome-oasis.webp','image','auto']])
      assert.equal(await page.locator('.hero .art').count(),2)
      assert.equal(await page.evaluate(()=>['/welcome-scenes.webp','/welcome-oasis.webp'].every(path=>
        performance.getEntriesByType('resource').filter(e=>new URL(e.name).pathname===path&&e.responseEnd>0).length===1)),true)
      for(const [selector,image] of [['.hero','welcome-oasis.webp'],['.hero .art','welcome-scenes.webp']])
        assert.ok((await page.locator(selector).first().evaluate(node=>getComputedStyle(node,'::before').backgroundImage)).includes(image))
      assert.equal(await page.evaluate(()=>performance.getEntriesByType('resource')
        .filter(e=>new URL(e.name).pathname==='/me/v1/bootstrap').length),1)
      assert.equal(await page.locator('link[rel=icon]').evaluate(async link=>{
        const icon=new Image()
        icon.src=link.href
        await icon.decode()
        return icon.naturalWidth
      }),512)
      const layout=await page.evaluate(()=>{
        const header=document.querySelector('header'),app=document.querySelector('main')
        const items=Array.from(header.children,node=>node.getBoundingClientRect())
        return {fits:app.scrollWidth<=app.clientWidth&&header.scrollWidth<=header.clientWidth,
          oneRow:items.every(r=>r.top<items[0].bottom&&r.bottom>items[0].top)}
      })
      assert.deepEqual(layout,{fits:true,oneRow:true},brand+' '+page.viewportSize().width)
    }
    try {
      for(const [width,height] of mobile?[[320,568],[360,800],[390,844],[430,932],[800,390]]:[[1366,840]]){
        await page.setViewportSize({width,height})
        for(const lang of ['ar','en']){
          const ar=lang==='ar'
          await page.goto(origin+'/'+lang)
          if(width===390||!mobile){
            await page.locator('[data-view="login"] input[name=email]').waitFor()
            await page.screenshot({animations:'disabled',path:fileURLToPath(new URL(lang+'-login-'+width+'.png',out))})
          }
          await verify(ar)
          await page.locator('[data-do=language]').click()
          await verify(!ar)
          await page.reload()
          await verify(!ar)
        }
      }
      if(mobile){
        await page.setViewportSize({width:390,height:844})
        for(const lang of ['ar','en']){
          const image=origin+'/welcome-scenes.webp'
          let release
          const hold=new Promise(resolve=>{release=resolve})
          await page.route(image,async route=>{
            if(lang==='en'){await hold;return route.fallback()}
            return route.fulfill({status:503,body:''})
          })
          try{
            await page.goto(origin+'/'+lang,{waitUntil:'domcontentloaded'})
            const input=page.locator('[data-view=login] input[name=email]')
            await input.waitFor({timeout:3500})
            assert.ok(await input.isEditable())
            assert.equal(await page.locator('.hero').count(),0)
          }finally{release();await page.waitForLoadState('load');await page.unroute(image)}
          assert.equal(await page.locator('.hero').count(),0)
        }
      }
      assert.deepEqual(failures,[])
    } finally { await context.close() }
  })
}
