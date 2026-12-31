// Development QA only. Resolve playwright-core from the caller's toolchain.
const { chromium } = require('playwright-core')
const { mkdir } = require('node:fs/promises')
const { join } = require('node:path')
const assert = require('node:assert/strict')

async function check() {
  const { startPreview, localConfig } = await import('../src/server.mjs')
  const server = await startPreview(localConfig)
  const origin = 'http://127.0.0.1:'+server.address().port
  let browser
  const out=join(process.cwd(),'output','playwright','me-sa-v03')
  try {
    await mkdir(out,{recursive:true})
    browser=await chromium.launch({channel:'chrome',headless:true})
    const context=await browser.newContext({locale:'ar-SA',serviceWorkers:'block'})
    const errors=[]
    await context.route('**/*',route=>{
      const req=route.request()
      if (new URL(req.url()).origin===origin && req.method()==='GET') return route.continue()
      errors.push('unexpected request')
      return route.abort()
    })
    const page=await context.newPage()
    page.setDefaultTimeout(4000)
    page.on('pageerror',e=>errors.push(e.message))
    page.on('response',res=>{if(res.status()!==200)errors.push('HTTP '+res.status())})
    const click=key=>page.locator('[data-action="'+key+'"]').click()
    const fits=async tag=>{
      const shape=await page.evaluate(()=>{
        const app=document.querySelector('main')
        return {spill:app.scrollWidth-app.clientWidth,body:document.body.scrollWidth-innerWidth,
          small:[...document.querySelectorAll('button')].some(b=>b.offsetWidth<44||b.offsetHeight<44)}
      })
      assert.ok(shape.spill<=1 && shape.body<=1 && !shape.small,tag+JSON.stringify(shape))
    }
    let cases=0
    for(const [width,height] of [[320,660],[360,740],[390,844],[402,874],[430,932],[844,390],[1200,900]]){
      await page.setViewportSize({width,height})
      for(const lang of ['ar','en']){
        await page.goto(origin)
        await page.locator('main.welcome').waitFor()
        if(lang==='en')await click('language')
        assert.equal(await page.locator('html').getAttribute('dir'),lang==='ar'?'rtl':'ltr')
        assert.equal(await page.locator('html').getAttribute('lang'),lang==='ar'?'ar-SA':'en')
        await fits('welcome '+width+lang)
        const layout=await page.evaluate(()=>{
          const boxes=[...document.querySelectorAll('.print')].map(b=>b.getBoundingClientRect())
          const titleHits=[...document.querySelectorAll('.print bdi')].map(node=>{
            const r=document.createRange()
            r.selectNodeContents(node)
            return [...r.getClientRects()].every(b=>[.08,.5,.92].every(q=>
              node.parentNode.contains(document.elementFromPoint(b.left+b.width*q,b.top+b.height/2))))
          })
          return {order:boxes[0].x<boxes[1].x, visible:titleHits.every(Boolean),
            bottom:document.querySelector('.primary').getBoundingClientRect().bottom}
        })
        assert.ok(layout.order)
        if (height>width) assert.ok(layout.visible && layout.bottom<=height,'cards '+width+lang+JSON.stringify(layout))
        if(width===402)await page.screenshot({path:join(out,'home-'+lang+'.png')})
        await click('browse')
        await fits('browse '+width+lang)
        assert.equal(await page.locator('.person').count(),3)
        await click('leen')
        await click('nada')
        await click('language')
        assert.equal(await page.locator('button[aria-pressed=true]').getAttribute('data-action'),'nada')
        await fits('sample '+width+lang)
        if(width===402)await page.screenshot({path:join(out,'style-'+(lang==='en'?'ar':'en')+'.png')})
        await click('cover')
        assert.equal(await page.locator('.art,.messages,.choices').count(),0)
        await click('welcome')
        await click('leen')
        await click('sama')
        assert.equal(await page.locator('button[aria-pressed=true]').getAttribute('data-action'),'sama')
        cases++
      }
    }
    assert.deepEqual(errors,[])
    assert.equal((await context.cookies()).length,0)
    assert.equal(await page.evaluate(()=>localStorage.length+sessionStorage.length),0)
    const sibling=await context.newPage()
    await sibling.goto(origin)
    await sibling.locator('main.welcome').waitFor()
    await click('cover')
    await sibling.locator('main.cover').waitFor()
    await sibling.route('**/me/v1/bootstrap', route => route.fulfill({
      status:200, json:{market:'CN',environment:'LOCAL_SYNTHETIC',capabilities:{preview:true}}
    }))
    await sibling.reload()
    await sibling.getByText('Preview unavailable',{exact:false}).waitFor()
    await sibling.keyboard.press('Escape')
    assert.equal(await sibling.locator('button').count(),0,'wrong market must remain blocked')
    assert.deepEqual(errors,[])
    console.log(cases+' viewport-language flows passed, cross-tab cover and wrong-market checks passed, 0 unexpected requests, 0 page errors')
  } finally {
    await browser?.close()
    await new Promise(resolve=>{server.close(resolve);server.closeAllConnections()})
  }
}
check().catch(err=>{console.error(err);process.exitCode=1})
