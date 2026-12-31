// Anonymous regression only. Start a disposable headless instance, never use the owner's browser.
import { launchIsolatedBrowser } from '../../apps/api/scripts/isolated-browser.js'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { readFileSync, mkdirSync, readdirSync } from 'node:fs'
import assert from 'node:assert/strict'
const dir = 'output/cn-join/dist/'
const qa = 'output/playwright/cn-join/'
mkdirSync(qa, {recursive:true})
const files = new Set(readdirSync(dir))
const mime = {css:'text/css',html:'text/html; charset=utf-8',js:'application/javascript',webp:'image/webp',png:'image/png'}
const server = createServer((req,res) => {
  const name = new URL(req.url, 'http://localhost').pathname.replace(/^\/join\//, '') || 'index.html'
  if(!files.has(name)) return res.writeHead(404).end()
  res.writeHead(200, {'Content-Type':mime[name.split('.').pop()],
    'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; base-uri 'none'; object-src 'none'; form-action 'none'; frame-ancestors 'none'"})
  res.end(readFileSync(dir + name))
})
server.listen(0,'127.0.0.1')
await once(server,'listening')
let handle
try {
  const root = 'http://127.0.0.1:'+server.address().port+'/join/'
  handle = await launchIsolatedBrowser({channel:'chrome',headless:true,args:['--disable-background-networking','--no-proxy-server']})
  for (const [name,width,height,platform] of [
    ['harmony',402,874,'OpenHarmony 7.0'], ['android',360,740,'Linux Android 15'],
    ['ios',390,844,'iPhone'], ['small',320,568,'HarmonyOS'], ['tablet',768,1024,'Tablet'],
    ['desktop',1440,900,'Windows'], ['landscape',874,402,'Android'], ['noscript',375,667,'Android']
  ]) {
    const page = await handle.browser.newPage({viewport:{width,height},userAgent:'Mozilla/5.0 ('+platform+')',
      javaScriptEnabled:name!=='noscript', hasTouch:width<900, serviceWorkers:'block', reducedMotion:'reduce'})
    const errors = []
    await page.addInitScript(deny => {
      Object.defineProperty(navigator,'clipboard',{value:{writeText:async text => {
        if(deny) throw new Error('clipboard blocked in fixture')
        window.copiedText = text
      }}})
    },name === 'small')
    page.on('pageerror',e=>errors.push(e.message))
    page.on('console',msg=>{if(msg.type()==='error')errors.push(msg.text())})
    await page.route('**/*',route=>{
      const req=route.request()
      if(req.url().startsWith(root) && req.method()==='GET')return route.continue()
      errors.push('not static')
      return route.abort()
    })
    page.setDefaultTimeout(5000)
    await page.goto(root+'?next=https%3A%2F%2Fexample.invalid&invite=test')
    const visible = name => page.getByText(name,{exact:true}).isVisible()
    const geometry = async () => {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth<=innerWidth+1),'horizontal overflow '+name)
      assert.equal(await page.locator('input,iframe,form,a:not([href^="#"])').count(),0)
    }
    await geometry()
    const shot = label=>page.screenshot({path:qa+name+label+'.png',animations:'disabled'})
    await shot('')
    if (name==='noscript'){
      assert.ok(await page.locator('#talk').isVisible() && await page.locator('#theatre').isVisible())
      assert.ok(await page.locator('#share').isHidden())
    } else {
      const expected = platform.includes('Harmony')?'鸿蒙版邀请测试暂未开放':'邀请测试暂未开放'
      assert.ok(await visible(expected))
      const click = async (role,text) => {
        const el=page.getByRole(role,{name:text,exact:true})
        const rect=await el.boundingBox()
        assert.ok(rect && rect.height>=44 && rect.width>=44,text)
        if(width<900) await el.tap()
        else await el.click()
      }
      await click('button','分享')
      await page.locator('dialog img').scrollIntoViewIfNeeded()
      await page.locator('dialog img').evaluate(el=>el.decode())
      assert.ok(await visible('https://qiyu.qualisense.top/join/'))
      await click('button','复制链接')
      await page.locator('#status:not(:empty)').waitFor()
      assert.equal(await page.locator('#status').innerText(),name==='small'?'请长按或选中上方链接复制':'链接已复制')
      if (name!=='small') assert.equal(await page.evaluate(()=>window.copiedText),'https://qiyu.qualisense.top/join/')
      await click('button','关闭分享')
      assert.ok(await page.locator('dialog').isHidden())
      await click('link','翻开栖语')
      await page.locator('#talk img').evaluate(el=>el.decode())
      assert.ok(await page.locator('#talk').isVisible() && await page.locator('#theatre').isHidden())
      await geometry()
      await click('button','剧场')
      await page.locator('#theatre img').evaluate(el=>el.decode())
      assert.ok(await page.locator('#talk').isHidden() && await page.locator('#theatre').isVisible())
      await geometry()
      if (['harmony','desktop'].includes(name)) await shot('-stage')
      await click('button','陪伴')
      await click('link','返回顶部 ↑')
      assert.equal(new URL(page.url()).hash,'#top')
    }
    assert.deepEqual(errors,[])
    await page.close()
    console.log('PASS', name, width, height)
  }
} finally {
  server.close()
  if (handle) await handle.close()
}
