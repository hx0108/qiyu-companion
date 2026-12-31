// Reuse the Saudi site's synthetic, loopback-only browser harness. No phone screenshots.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { startStoryLocal } from '../checks/story-local.mjs'
import { StoryReservationDeclined } from '../src/story/provider.mjs'
import { session } from '../qa/story-browser.mjs'
import { offlineLauncher } from '../qa/offline-launcher.mjs'

const out = new URL('../../../output/me-sa-samarna/cold-059/views/', import.meta.url)
test('Private chat and story cards show their matching images while full-size sheets are still pending',async t=>{
  const app=await startStoryLocal({port:0})
  t.after(()=>app.close())
  const {browser,close}=await offlineLauncher({channel:'chrome',headless:true,args:['--disable-background-networking']})
  t.after(close)
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'block'})
  page.setDefaultTimeout(8000)
  const seen=new Set(),blocked=new Set(),unexpected=[]
  let release
  const pending=new Promise(resolve=>{release=resolve})
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url())
    if(url.origin!==new URL(app.url).origin){unexpected.push('non-local');return route.abort()}
    if(['/story.png','/story-faces.webp'].includes(url.pathname)){
      blocked.add(url.pathname)
      await pending
    }
    return route.continue()
  })
  page.on('requestfinished',r=>seen.add(new URL(r.url()).pathname))
  const tap=k=>page.locator('[data-do='+k+']').click()
  try{
    await mkdir(out,{recursive:true})
    await page.goto(app.url)
    await page.locator('[name=email]').fill('nada@example.test')
    assert.ok(!seen.has('/story-faces-small.webp')&&!seen.has('/story-art-small.webp'))
    await tap('request')
    await page.locator('[name=code]').fill('123456')
    await tap('verify')
    const check=async (selector,pseudo,small,large,key)=>{
      const el=page.locator(selector).first()
      await el.waitFor()
      const images=await el.evaluate((el,p)=>getComputedStyle(el,p).backgroundImage,pseudo)
      assert.ok(images.includes(small)&&images.includes(large))
      assert.ok(seen.has(small))
      await page.screenshot({path:fileURLToPath(new URL('pending-'+key+'.png',out))})
      assert.ok(blocked.has(large)&&!seen.has(large))
    }
    await check('.film .wall .strip-img',null,'/story-faces-small.webp','/story-faces.webp','chat')
    await tap('b2-open')
    await check('.artwork.card','::before','/story-art-small.webp','/story.png','shelf')
    assert.deepEqual(unexpected,[])
  }finally{release();await page.close()}
})

for (const [locale, role, dir] of [['ar','nada','rtl'], ['en','leen','ltr']]) {
  test(locale + ' mobile shelf, opening, pause and saved path', {timeout: 100000}, async t => {
    const app = await startStoryLocal({port:0})
    t.after(async () => { await app.close(); console.log(locale,'fixture closed') })
    const s = await session(app.url,{locale,role,offlineLauncher})
    const report = step => console.log(locale,step)
    try {
      await mkdir(out,{recursive:true})
      const screen = name => s.page.screenshot({animations:'disabled',path:fileURLToPath(new URL(locale+'-'+name+'.png',out))})
      assert.equal(await s.q('html').getAttribute('dir'),dir)
      for (const [w,h] of [[320,568],[390,844],[740,360],[362,741]]) await s.frame(w,h)
      await screen('shelf')
      await s.tap('preferences')
      const wordmark=s.q('.drawer .app-wordmark')
      const verifyName=async ar=>{
        assert.equal(await wordmark.innerText(),ar?'سَمَرنا':'Samarna')
        assert.equal(await s.page.title(),ar?'سَمَرنا':'Samarna')
        assert.equal(await wordmark.locator('img').count(),0)
        assert.equal(await s.q('#app img[src*="samarna.png"]').count(),0)
      }
      await verifyName(locale==='ar')
      await screen('me')
      await s.tap('language')
      await verifyName(locale!=='ar')
      await s.tap('night')
      await verifyName(locale!=='ar')
      await s.frame(320,568)
      await s.tap('night')
      await s.tap('language')
      await verifyName(locale==='ar')
      await s.tap('close')
      assert.equal(await s.page.title(),locale==='ar'?'قصص':'Stories')
      await s.frame(362,741)
      await s.start('star',true)
      await s.stage(1)
      await s.frame(362,741)
      await s.check()
      await screen('opening')
      report('opened')
      await s.press('back')
      await s.scene('pause')
      await screen('pause')
      report('pause sheet')
      await s.press('save')
      await s.scene('shelf')
      await screen('saved')
      report('saved')
      await s.press('line-0')
      await s.scene('recap')
      await screen('recap')
      report('recap')
      await s.press('resume')
      await s.scene('play')
      await s.stage(1)
      await s.check()
      assert.equal(s.turns.length,0)
      report('restored')
      // Settle the site's privacy request while both ends of the loopback fixture are alive.
      const locked = s.page.waitForResponse(r => r.url().endsWith('/me/v1/privacy/lock'))
      await s.tap('hide')
      await s.q('[data-view=login] input[name=email]').waitFor()
      assert.equal(await s.page.title(),locale==='ar'?'سَمَرنا':'Samarna')
      assert.equal(await s.q('[data-do=resume]').count(),0)
      assert.equal(await s.q('[name=email]').inputValue(),'')
      assert.match(await s.q('h1').innerText(),locale==='ar'?/العودة بأمان/:/Return safely/)
      assert.equal(await s.q('#app img[src="/samarna.png"]').count(),0)
      assert.equal((await locked).status(),200)
      assert.equal(await s.q('[name=storyText]').count(),0)
      report('private content cleared, direct verification')
    } finally {
      try { await s.page.context().close() } finally { await s.close() }
      report('browser closed')
    }
  })
}

for (const locale of ['en', 'ar']) {
  test(locale + ' refused story credit preserves the scene, checks do not resend', {timeout: 100000}, async t => {
    let calls = 0
    const channel = {market:'sa',live:false,async generate(_id,req) {
      calls++
      if (calls === 1) throw new StoryReservationDeclined()
      return req.example
    }}
    const app = await startStoryLocal({port:0,channel})
    t.after(() => app.close())
    const s = await session(app.url,{locale,offlineLauncher})
    const sample = locale === 'ar' ? 'ما معنى هذه النجمة الصغيرة؟' : 'What might this little star mean?'
    const notice = locale === 'ar' ? /لم يُخصم أي رد/ : /No credit was used/
    const submissions = () => s.attempts.filter(([path]) => path.endsWith('/turns')).length
    try {
      await s.start('star')
      await s.say(sample)
      await s.scene('checking')
      assert.doesNotMatch(await s.q('#app').innerText(),notice)
      await s.press('check')
      await s.scene('play')
      await s.stage(1)
      assert.match(await s.q('#app').innerText(),notice)
      assert.equal(await s.q('[name=storyText]').inputValue(),sample)
      assert.ok(!(await s.q('.st-dialogue').innerText()).includes(sample))
      for (const [w,h] of [[320,568],[740,360],[362,741]]) {
        await s.frame(w,h)
        const alert = await s.q('[data-st-page] [role=alert]').boundingBox()
        const scene = await s.q('.st-dialogue .when').boundingBox()
        const options = await s.q('.film-foot').boundingBox()
        const send = await s.b('send').boundingBox()
        const stream = await s.q('.st-dialogue').boundingBox()
        console.log(locale,w,h,'dialogue, scene, notice, footer, send Y ranges',
          [stream,scene,alert,options,send].map(box=>[box.y,box.y+box.height]))
        assert.ok(alert.y >= scene.y + scene.height || alert.y + alert.height <= scene.y, 'notice covers the scene')
        assert.ok(alert.y >= 0 && alert.y + alert.height <= options.y + 1, 'story choices cover the notice')
        assert.ok(await s.q('[data-st-page] [role=alert]').evaluate(el => el.scrollHeight <= el.clientHeight + 1), 'notice clipped')
        assert.ok(send.y >= 0 && send.y + send.height <= h, 'draft pushed send outside the viewport')
        assert.ok(await s.q('[name=storyText]').evaluate(el => el.scrollHeight <= el.clientHeight + 1), 'short draft clipped')
      }
      await mkdir(out,{recursive:true})
      await s.page.screenshot({animations:'disabled',path:fileURLToPath(new URL(locale+'-declined.png',out))})
      await s.press('pause')
      await s.press('save')
      await s.scene('shelf')
      await s.press('line-0')
      await s.scene('recap')
      await s.press('resume')
      await s.scene('play')
      await s.stage(1)
      assert.equal(await s.q('[name=storyText]').inputValue(),'')
      assert.equal(submissions(),1)
      assert.equal(calls,1)
      // A different, synthetic turn commits, but its original response is lost.
      s.loseNext()
      await s.say(locale === 'ar' ? 'يبدو المكان هادئًا.' : 'This room feels peaceful.')
      await s.scene('checking')
      assert.doesNotMatch(await s.q('#app').innerText(),notice)
      await s.press('check')
      await s.scene('play')
      await s.check()
      assert.equal(await s.q('[name=storyText]').inputValue(),'')
      assert.equal(submissions(),2)
      assert.equal(calls,2)
    } finally {
      try { await s.page.context().close() } finally { await s.close() }
    }
  })
}
