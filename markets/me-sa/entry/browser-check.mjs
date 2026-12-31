// Synthetic local certificate, local address only. No system trust edits.
import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {testCertificate} from '../checks/member-cert.mjs'
import {createEntry} from './server.mjs'
import {pages} from './pages.mjs'
import {mkdir} from 'node:fs/promises'

const folder=process.argv[2]
await mkdir(folder)
const {cert,key,pin}=await testCertificate()
const server=await createEntry({cert,key,content:await pages()})
await new Promise((ok,bad)=>{server.on('error',bad);server.listen(18443,'127.0.0.1',ok)})
const origin='https://me.qualisense.top:18443'
let browser
try{
  browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--no-proxy-server',
    '--ignore-certificate-errors-spki-list='+pin,'--host-resolver-rules=MAP me.qualisense.top:18443 127.0.0.1:18443, MAP * ~NOTFOUND']})
  for(const [width,height] of [[390,844],[320,640],[1366,800]]){
    const context=await browser.newContext({viewport:{width,height},deviceScaleFactor:1,isMobile:width<800})
    const page=await context.newPage()
    const errors=[]
    page.on('request',r=>{if(!r.url().startsWith(origin+'/')||r.method()!=='GET')errors.push('unexpected')})
    page.on('response',r=>{if(r.status()!==200&& !r.url().endsWith('/favicon.ico'))errors.push(r.status())})
    page.on('pageerror',()=>errors.push('page'))
    const start=performance.now()
    const response=await page.goto(origin+'/')
    assert.equal((await response.serverAddr()).ipAddress,'127.0.0.1')
    for(const lang of ['ar','en']){
      const ar=lang==='ar'
      await page.locator('html[dir="'+(ar?'rtl':'ltr')+'"]').waitFor()
      assert.equal(await page.locator('form,input,script,iframe').count(),0)
      assert.equal(await page.locator('figure').count(),2)
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
      assert.equal(await page.locator('.status').isVisible(),true)
      const overflow=await page.evaluate(()=>Math.round(document.documentElement.scrollHeight-innerHeight))
      assert.equal(overflow,0)
      const readable=await page.evaluate(()=>[...document.querySelectorAll('figcaption')].every(caption=>{
        const range=document.createRange()
        range.selectNodeContents(caption)
        const box=range.getBoundingClientRect()
        return [0.02,0.5,0.98].every(r=>document.elementFromPoint(box.x+r*box.width,box.y+box.height/2)===caption)
      }))
      assert.equal(readable,true)
      await page.screenshot({path:folder+'/'+width+'-'+lang+'.png',fullPage:true})
      console.log('PASS',width,lang,'extra vertical pixels',overflow)
      await page.locator('summary').click()
      assert.ok(await page.locator('.notice').isVisible())
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
      await page.locator('summary').click()
      await page.getByRole('link',{name:ar?'English':'العربية'}).click()
    }
    await page.locator('html[dir="rtl"]').waitFor()
    assert.equal((await context.cookies()).length,0)
    assert.deepEqual(errors,[])
    console.log('PASS switch back, no cookies, no external requests, both notices. total automation ms',Math.round(performance.now()-start))
    await context.close()
  }
}finally{
  if(browser)await browser.close()
  server.close()
  server.closeAllConnections()
}
