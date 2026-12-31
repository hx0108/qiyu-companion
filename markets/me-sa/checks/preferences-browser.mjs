import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {mkdir} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {withPG} from './isolated-pg.mjs'
import {startLab} from '../src/lab.mjs'

async function verify(browser,origin,width,number,dir){
  const ctx=await browser.newContext({viewport:{width,height:width===320?660:844},serviceWorkers:'block'})
  const errors=[]
  try{
    await ctx.route('**/*',r=>{
      if(new URL(r.request().url()).origin===origin)return r.continue()
      errors.push('unexpected destination')
      return r.abort()
    })
    const page=await ctx.newPage()
    page.setDefaultTimeout(8000)
    page.on('pageerror',()=>errors.push('page error'))
    page.on('dialog',d=>d.accept())
    const by=k=>page.locator('[data-do="'+k+'"]')
    const click=async k=>{
      await by(k).last().click()
      await page.locator('main[aria-busy=true]').waitFor({state:'hidden'})
      assert.equal(await page.locator('[role=alert]').count(),0,'Unexpected alert at '+k)
      assert.ok(await page.evaluate(()=>document.querySelector('main').scrollWidth<=document.querySelector('main').clientWidth+1),'overflow '+k)
    }
    const snap=async k=>page.screenshot({path:fileURLToPath(new URL(k+'-'+width+'.png',dir))})
    const checkControls=async()=>{
      assert.equal(await page.locator('[data-do^=sample]').count(),15)
      await page.locator('details.more summary').click()
    }
    await page.goto(origin)
    if(width===390)await click('locale')
    await click('start')
    await page.locator('input[type=email]').fill('guest'+String(number)+'@example.invalid')
    for(const k of ['request','fill','verify','adult','accept','nada','warm','natural','mem-on','create','chat'])await click(k)
    await checkControls()
    await click('sample11')
    await click('save')
    await click('confirm')
    await click('locale')
    await click('chat')
    await click('new')
    await click('sample3')
    const ar=width===390
    const last=()=>page.locator('.theirs').last().textContent()
    assert.equal(await last(),ar?'أسئلة أقل':'fewer questions')
    await click('sample4')
    assert.ok(!/[?؟]/u.test(await last()))
    await checkControls()
    await click('sample12')
    await click('save')
    const card=page.locator('.review')
    await card.locator('blockquote').waitFor()
    assert.equal(await card.locator('del').textContent(),ar?'أسئلة أقل':'Fewer questions')
    assert.equal(await card.locator('b').textContent(),ar?'السماح بأسئلة متابعة':'Allow follow-up questions')
    await snap('change')
    await page.locator('[data-do^="reject-"]').click()
    await page.locator('[data-do^="undo-"]').click()
    await click('confirm')
    assert.equal(await by('erase').count(),1)
    await click('chat')
    await click('new')
    await click('temp')
    const settings=page.locator('select[name=temporary]')
    assert.equal(await settings.locator('option').count(),7)
    await settings.selectOption('LISTEN_FIRST')
    await snap('temporary')
    await click('temp-ok')
    await click('sample4')
    assert.ok(!/[?؟]/u.test(await last()))
    await click('end-temp')
    await click('sample4')
    assert.ok(/[?؟]/u.test(await last()))
    await checkControls()
    await click('sample13')
    await click('locale')
    await click('sample0')
    assert.equal(await by('save').count(),0)
    await click('new')
    await click('sample0')
    assert.equal(await by('save').count(),1)
    await click('profile')
    await click('settings')
    await page.locator('input[name=few]').check()
    await click('apply')
    await click('chat')
    await click('temp')
    assert.equal(await settings.locator('option[value=ALLOWED]').count(),0)
    await click('chat')
    await click('sample4')
    assert.ok(!/[?؟]/u.test(await last()))
    assert.deepEqual(errors,[])
    console.log('Cross-language preference UI passed',width)
  }finally{await ctx.close()}
}

await withPG(async stores=>{
  const {origin,close}=await startLab(stores)
  let browser
  try{
    const repo=new URL('../',import.meta.url).pathname.endsWith('/markets/me-sa/')
    const dir=new URL((repo?'../../../':'../')+'output/playwright/me-sa-preferences-034/',import.meta.url)
    await mkdir(dir,{recursive:true})
    browser=await chromium.launch({channel:'chrome',headless:true})
    await verify(browser,origin,390,1,dir)
    await verify(browser,origin,320,2,dir)
  }finally{
    try{await browser?.close()}finally{await close()}
  }
})
