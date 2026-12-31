// Offline UI contract. Intercept all requests in an isolated headless browser, no real providers.
import {chromium} from 'playwright-core'
import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
import {noticesFor} from '../src/consent.mjs'
import {publicDisclosure} from '../src/pilot-disclosure.mjs'
const origin='https://me.qualisense.top:18443',disclosure={...publicDisclosure,contact:'operator@example.invalid'}
const bootstrap={market:'SA',csrf:'x'.repeat(43),notices:noticesFor(disclosure),disclosure,ageDeclaration:{minimum:18,version:'SA-18-v1'}}
const root=new URL('../../../output/me-sa-validation-0355/runtime/member/web/',import.meta.url)
const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking',
  '--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND']})
try{
  for(const [width,height,language] of [[390,844,'ar'],[320,640,'en']]){
    const ar=language==='ar'
    const context=await browser.newContext({viewport:{width,height},isMobile:true,hasTouch:true,serviceWorkers:'block'})
    const page=await context.newPage()
    const requests=[],bad=[]
    page.setDefaultTimeout(6000)
    page.on('pageerror',()=>bad.push('page error'))
    await context.route('**/*',async r=>{
      const req=r.request(),url=new URL(req.url()),path=url.pathname
      if(url.origin===origin){
        const file=path==='/'+language?'member.html':path.slice(1)
        const type={'member.html':'text/html','member.css':'text/css','member.mjs':'text/javascript','scenes.webp':'image/webp','oasis.webp':'image/webp',
          'welcome-scenes.webp':'image/webp','welcome-oasis.webp':'image/webp'}[file]
        if(type)return r.fulfill({contentType:type,body:await readFile(new URL(file,root))})
        if(path==='/me/v1/bootstrap')return r.fulfill({json:bootstrap})
        if(path==='/me/v1/auth/email-challenges'&&req.method()==='POST'){
          requests.push(req.postDataJSON())
          return r.fulfill({json:{id:randomUUID(),expires:Date.now()+600000}})
        }
      }
      bad.push('unexpected path')
      await r.abort()
    })
    await page.goto(origin+'/'+language)
    await page.locator('[name=email]').waitFor()
    assert.equal(await page.locator('html').getAttribute('dir'),ar?'rtl':'ltr')
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
    await page.locator('[name=email]').fill('visitor@example.org')
    await page.locator('[data-do=request]').click()
    assert.equal(requests.length,0)
    await page.locator('[name=registration]').check()
    await page.locator('[data-do=request]').click()
    await page.locator('[name=code]').waitFor()
    assert.equal(requests.length,1)
    assert.equal(requests[0].registration,'SA-PUBLIC-1')
    assert.equal(requests[0].locale,ar?'ar-SA':'en')
    assert.equal(bad.length,0)
    console.log('PASS intercepted UI, no external network',language,width,'declaration required, one explicit request, OTP input')
    await context.close()
  }
}finally{await browser.close()}
