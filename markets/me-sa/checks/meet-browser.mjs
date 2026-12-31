// Local, fixed editorial content and synthetic accounts only. Screenshots are restricted to public views.
import assert from 'node:assert/strict'
import {mkdir} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright-core'
import {withPG} from './isolated-pg.mjs'
import {startLab} from '../src/lab.mjs'
import {one} from '../src/data.mjs'

const repo=new URL('../',import.meta.url).pathname.endsWith('/markets/me-sa/')
const dir=new URL((repo?'../../../':'../')+'output/playwright/me-sa-meet/',import.meta.url)
await mkdir(dir,{recursive:true})
await withPG(async(stores,admin)=>{
  const {origin,close}=await startLab(stores)
  const snapshot=()=>one(admin,'select (select count(*)::int from sa.challenges) as codes,'+
    '(select count(*)::int from sa.members) as members,(select count(*)::int from sa.accounts where first_success is not null) as started,'+
    '(select count(*)::int from sa.personas) as characters,(select count(*)::int from sa.turns) as turns,'+
    '(select count(*)::int from sa.threads) as chats,(select count(*)::int from sa.assets) as assets')
  const empty={codes:0,members:0,started:0,characters:0,turns:0,chats:0,assets:0}
  let browser
  try{
    browser=await chromium.launch({channel:'chrome',headless:true})
    for(const [width,height,lang,big] of [[402,874,'ar',false],[390,844,'en',false],[320,660,'ar',true],[430,932,'en',true],[844,390,'ar',false]]){
      const ctx=await browser.newContext({viewport:{width,height},serviceWorkers:'block'})
      const page=await ctx.newPage()
      const calls=[],errors=[]
      const by=k=>page.locator('[data-do="'+k+'"]')
      const go=async(...keys)=>{
        for(const key of keys){
          await by(key).click()
          await page.locator('main[aria-busy=true]').waitFor({state:'hidden'})
        }
      }
      const check=async view=>{
        await page.locator('main[data-view="'+view+'"]').waitFor()
        const clipped=await page.locator('main,main button,.meet-info,.messages p').evaluateAll(list=>
          list.filter(node=>node.scrollWidth>node.clientWidth+2).map(x=>x.dataset.do||x.className))
        assert.deepEqual(clipped,[],view+' '+width+' '+lang+' clipped')
        if(['start','browse','preview'].includes(view)&&[402,390].includes(width)){
          await page.screenshot({path:fileURLToPath(new URL(view+'-'+lang+'.png',dir))})
        }
      }
      page.on('pageerror',e=>errors.push(e.name))
      page.setDefaultTimeout(8500)
      await ctx.route('**/*',route=>{
        const {origin:host,pathname}=new URL(route.request().url())
        if(host!==origin){errors.push('unexpected destination');return route.abort()}
        if(pathname.startsWith('/me/v1/'))calls.push(pathname)
        return route.continue()
      })
      try{
        await page.goto(origin)
        await by('browse').waitFor()
        if(lang==='en')await go('locale')
        if(big)await page.evaluate(()=>document.documentElement.style.fontSize='200%')
        await check('start')
        const x1=await by('look-leen').boundingBox(),x2=await by('look-nada').boundingBox()
        assert.ok(x1.x<x2.x&&x1.width>x2.width&&x1.width>=Math.min(width,500)*.49)
        await go('look-nada')
        await check('preview')
        await page.locator('.meet-scene .nada').waitFor()
        const q=await page.locator('.mine').innerText()
        const answers=new Set()
        for(const who of ['leen','sama','nada']){
          await go('look-'+who)
          assert.equal(await page.locator('.mine').innerText(),q)
          answers.add(await page.locator('.theirs').innerText())
        }
        assert.equal(answers.size,3)
        await go('browse')
        await check('browse')
        await go('cue-reflect','cue-warm','locale')
        assert.equal(await page.locator('[data-suggestion]').getAttribute('data-suggestion'),'nada')
        assert.equal(await page.locator('[aria-pressed=true]').count(),2)
        await go('look-sama','help','back','hide')
        await check('concealed')
        assert.equal(await page.locator('input,nav,.messages,.art,[data-suggestion]').count(),0)
        assert.equal(await page.evaluate(()=>localStorage.length+sessionStorage.length),0)
        await go('reset','browse')
        assert.equal(await page.locator('[aria-pressed=true]').count(),0)
        await go('start')
        await check('invite')
        assert.deepEqual(calls,['/me/v1/bootstrap'])
        assert.deepEqual(await snapshot(),empty)
        assert.deepEqual(errors,[])
        console.log('PASS',width,lang,big?'200%':'100%','cards, same question, three replies, optional cues, switching, help, hide, zero writes')
        if(width===844){
          await page.locator('input[type=email]').fill('guest1@example.invalid')
          await go('request','fill','verify','adult','accept','nada')
          await check('tone')
          await page.locator('[name=reply]').selectOption('en')
          await page.locator('[name=address]').selectOption('FEMININE')
          await go('locale')
          assert.equal(await page.locator('[name=reply]').inputValue(),'en')
          assert.equal(await page.locator('[name=address]').inputValue(),'FEMININE')
          await go('neutral-tone','few','mem-off')
          await check('summary')
          assert.equal(calls.filter(x=>x.endsWith('/preferences')||x.endsWith('/characters')).length,0)
          await go('create')
          await check('home')
          assert.deepEqual(await snapshot(),{...empty,codes:1,members:1,characters:1,chats:1})
          const {style}=await one(admin,'select style from sa.accounts')
          assert.deepEqual(style,{reply:'en',address:'FEMININE',distance:'NATURAL',few:true,scenery:true})
          await go('chat')
          assert.equal(await page.locator('.messages p').count(),0)
          assert.deepEqual(errors,[])
          console.log('PASS explicit confirmation, user-selected address and language, one empty thread, no trial or preference assets')
        }
      }catch(e){
        console.error('Meeting check failed',width,lang,await page.locator('main').getAttribute('data-view'),e.name,
          e.code==='ERR_ASSERTION'?e.message:'')
        throw e
      }finally{await ctx.close()}
    }
  }finally{try{await browser?.close()}finally{await close()}}
})
