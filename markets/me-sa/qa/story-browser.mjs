// CLI is always offline. exerciseLive can only drive an explicitly supplied loopback
// instance of the member fixture and performs one fixed, synthetic free-text attempt.
import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {mkdir} from 'node:fs/promises'
import {pathToFileURL,fileURLToPath} from 'node:url'
import {setTimeout as sleep} from 'node:timers/promises'
import {startStoryLocal} from '../checks/story-local.mjs'
import {offlineLauncher as launchLocalChrome} from './offline-launcher.mjs'

const defaultShots=new URL('../../../output/playwright/sa-b2/',import.meta.url)
const fixedMemberProbe=Symbol('one synthetic member probe')
export async function session(origin,{role='nada',locale='en',live=false,shots=false,enroll=false,offlineLauncher}={}){
  assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+\/?$/)
  assert.ok(['nada','leen','sama','story'].includes(role))
  assert.ok(['ar','ar-SA','en'].includes(locale))
  if(offlineLauncher)assert.equal(live,false)
  const options={channel:'chrome',headless:true,args:['--disable-background-networking']}
  const local=offlineLauncher??(!live&&process.platform==='win32'?launchLocalChrome:null)
  const owned=local?await local(options):null
  const browser=owned?owned.browser:await chromium.launch(options)
  const close=()=>owned?owned.close():browser.close()
  try{
    const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'block'})
    const page=await context.newPage()
    page.setDefaultTimeout(7000)
    const errors=[],attempts=[],turns=[],statuses=[]
    let lost=false,loseDetail=false
    const mask=s=>s.replace(/[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}/ig,':id')
    await context.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url())
      if(url.origin!==new URL(origin).origin||url.search||url.username||url.password){
        errors.push('Unexpected network target')
        return route.abort()
      }
      if(loseDetail&&req.method()==='GET'&&/\/story-lines\/[^/]+$/.test(url.pathname)){
        loseDetail=false
        return route.abort()
      }
      if(req.method()!=='GET'){
        attempts.push([mask(url.pathname),req.postDataJSON()?.kind])
        if(lost&&url.pathname.endsWith('/turns')){
          lost=false
          await route.fetch()
          return route.abort()
        }
      }
      return route.continue()
    })
    page.on('pageerror',()=>errors.push('Page error'))
    page.on('response',async res=>{
      const path=mask(new URL(res.url()).pathname)
      statuses.push([path,res.status()])
      if(/\/(turns|revisions)$/.test(path)){
        try{
          const {state,chargedRounds,language}=await res.json()
          turns.push({state,chargedRounds,language,status:res.status()})
        }catch{errors.push('Turn had no JSON receipt')}
      }
    })
    const q=s=>page.locator(s),doKey=key=>q('[data-do="'+key+'"]:not([inert] *)'),b=key=>doKey('b2-'+key)
    const idle=()=>q('#app:not([aria-busy=true])').waitFor({timeout:50000})
    const scene=async name=>{await idle();await q('[data-st-page="'+name+'"]').waitFor()}
    const tap=async key=>{
      const target=key==='people'?q('nav [data-do=people]'):
        key==='b2-languages'?q('.drawer .rowbtn[data-do=b2-languages]'):
        key==='b2-clues'&&await q('.pills [data-do=b2-clues]:not([inert] *)').count()?
        q('.pills [data-do=b2-clues]'):doKey(key)
      await target.click();await idle()
    }
    const press=async key=>{
      if(!await b(key).count()){
        if(['guided','free','history','languages','restart','shelf'].includes(key)&&await b('menu').count()){
          await tap('b2-menu')
        }else if(key==='back'&&await b('pause').count())return tap('b2-pause')
        else if(key.startsWith('eraseRoot-'))await tap('b2-paths-'+key.split('-')[1])
      }
      await tap('b2-'+key)
    }
    const shot=async name=>{
      if(!shots)return
      await mkdir(defaultShots,{recursive:true})
      await page.screenshot({path:fileURLToPath(new URL(name+'.png',defaultShots))})
    }
    const login=async()=>{
      await q('[data-view=login]').waitFor()
      await q('[name=email]').fill(role+'@example.test')
      await tap('request')
      await q('[name=code]').fill('123456')
      await tap('verify')
      if(enroll){
        if(enroll===fixedMemberProbe){
          assert.equal(live,true)
          assert.equal(shots,false)
          assert.equal(attempts.filter(([path])=>path.includes('/stor')).length,0)
        }else assert.equal(live,false)
        await q('[data-view=age]').waitFor()
        assert.equal(await b('open').count(),0)
        await q('[name=adult][value=yes]').check()
        await tap('declare-age')
        await q('[data-view=consent]').waitFor()
        assert.equal(await b('open').count(),0)
        await tap('accept')
        await q('[data-view=choose]').waitFor()
        await tap(role)
        await tap('create')
      }
      await q('[data-view=chat]').waitFor()
    }
    const browse=async()=>{
      try{await press('open')}catch(error){
        // Count UI states only. Never print form values, tokens or message text.
        console.error('Story entry failed', {chat:await q('[data-view=chat]').count(),
          entry:await b('open').count(),locked:await q('[data-view=locked]').count(),
          login:await q('[data-view=login]').count(),alerts:await q('[role=alert]').count(),
          pageErrors:errors.length,failedResponses:statuses.filter(([,status])=>status>=400).map(([,status])=>status)})
        throw error
      }
      await scene('shelf')
      assert.equal(await q('[data-st-page]').getAttribute('data-live'),String(live))
    }
    const start=async (key,decline=false)=>{
      await press('preview-'+key)
      await scene('preview')
      if(decline){
        await press('consent');await press('decline')
        await scene('shelf')
        assert.equal(await b('line-0').count(),0)
        await press('preview-'+key)
      }
      if(await b('consent').count()){
        await press('consent');await scene('privacy');await press('accept')
      }else await press('start')
      await scene('play')
    }
    const stage=async n=>assert.equal(await q('[data-stage]').getAttribute('data-stage'),String(n))
    const say=async text=>{
      await q('[name=storyText]').fill(text)
      const started=performance.now()
      await press('send')
      return Math.round(performance.now()-started)
    }
    const choice=async key=>{
      await press('choice-'+key)
      if(await b('confirm').count())await press('confirm')
      await scene('play')
    }
    const check=async()=>{
      assert.deepEqual(errors,[])
      assert.equal(await q('[data-st-page] [role=alert]').count(),0)
    }
    const frame=async(width,height)=>{
      await page.setViewportSize({width,height})
      const layout=await q('#app').evaluate(el=>({
        overflow:el.scrollWidth-el.clientWidth,hide:el.querySelector('[data-do=hide]').getBoundingClientRect().bottom,
        tiny:[...el.querySelectorAll('button')].filter(x=>x.offsetWidth&&Math.min(x.offsetWidth,x.offsetHeight)<44).map(x=>x.dataset.do)
      }))
      assert.ok(layout.overflow<=1,'Horizontal overflow at '+width)
      assert.ok(layout.hide<=height,'Hide is off screen')
      assert.deepEqual(layout.tiny,[])
    }
    await page.goto(origin)
    await q('[data-view=login]').waitFor()
    if(locale==='en')await tap('language')
    await login()
    await browse()
    return {page,q,b,doKey,tap,press,scene,shot,stage,start,say,choice,check,frame,login,browse,idle,
      attempts,turns,statuses,loseNext:()=>{lost=true},loseDetail:()=>{loseDetail=true},close}
  }catch(error){await close();throw error}
}

// For a freshly provisioned test member only. Never reuse a persisted login.
export function freshStorySession(origin,{role,locale,live}){
  assert.ok(['nada','leen','sama'].includes(role)&&['ar-SA','en'].includes(locale))
  return session(origin,{role,locale,live,shots:false,enroll:live?fixedMemberProbe:true})
}
export async function exerciseLive({origin,role='nada',locale='ar-SA',storyKey='star',newMember=false}){
  assert.ok(['star','shop'].includes(storyKey))
  const s=await session(origin,{role,locale,live:true,enroll:newMember?fixedMemberProbe:false})
  try{
    await s.start(storyKey)
    if(newMember){
      for(const endpoint of ['/age/declarations','/consents','/characters','/story-consents','/story-roots'])
        assert.ok(s.statuses.some(([path,status])=>path.endsWith(endpoint)&&status>=200&&status<300),endpoint)
      assert.equal(s.attempts.filter(([,kind])=>kind==='TEXT').length,0)
    }
    await s.press('free')
    await s.press('advance')
    await s.stage(2)
    const text=storyKey==='star'?
      locale==='en'?'What catches your attention on this sheet?':'أيّ تفصيل يجذبك في هذه الورقة؟':
      locale==='en'?'Could we use the sound to find the door again?':'هل يمكن أن نهتدي إلى الباب مرة أخرى من صوت الجرس؟'
    const ms=await s.say(text)
    const result=s.turns.at(-1)
    assert.equal(s.attempts.filter(([,k])=>k==='TEXT').length,1)
    if(result?.chargedRounds!==1||result.state!=='COMMITTED')return {role,locale,storyKey,ms,result,delivered:false}
    await s.scene('play')
    await s.stage(2)
    await s.check()
    const answer=await s.q('.st-dialogue .st-ta p').last().innerText()
    assert.ok(answer.trim())
    return {role,locale,storyKey,ms,result,delivered:true,answer}
  }finally{await s.close()}
}

async function offline(){
  const app=await startStoryLocal({port:0})
  let s
  try{
    const shots=process.argv.includes('--shots')
    s=await session(app.url,{locale:'ar',shots})
    const {q,b,tap,press,scene,shot,stage,start,choice,frame,say,check}=s
    await shot('shelf-ar')
    for(const width of [320,360,390,402,430])await frame(width,808)
    await frame(800,390)
    await frame(390,844)
    await tap('preferences');await tap('language');await tap('close')
    await shot('shelf-en')
    await start('star',true)
    await stage(1)
    await frame(320,580)
    await frame(390,390)
    await q('html').evaluate(el=>el.style.fontSize='34px')
    await frame(390,844)
    await q('html').evaluate(el=>el.style.removeProperty('font-size'))
    await shot('play-en')
    await check()
    console.log('PASS · B2 member, decline/allow consent, viewport and opening')
    const editor=q('[name=storyText]')
    await editor.fill('Private draft')
    await press('free')
    assert.equal(await editor.inputValue(),'Private draft')
    assert.equal(await q('.st-choice').count(),0)
    await press('toggle')
    assert.equal(await q('.st-choice').count(),2)
    await scene('actions');await press('done')
    await press('advance')
    await stage(2)
    await editor.fill('x'.repeat(4001))
    await press('send')
    assert.equal((await editor.inputValue()).length,4001)
    const before=s.attempts.filter(([,kind])=>kind==='TEXT').length
    await editor.fill('\u200b')
    await press('send')
    assert.equal(s.attempts.filter(([,kind])=>kind==='TEXT').length,before)
    await say('I feel a little sad.')
    await press('retry')
    await press('edit')
    assert.equal(await editor.inputValue(),'I feel a little sad.')
    await say('I miss this place.')
    assert.doesNotMatch(await q('.st-dialogue').innerText(),/feel a little sad/)
    await stage(2)
    await press('edit')
    await say('Read the note.')
    await stage(2)
    await press('cancelEdit')
    await check()
    console.log('PASS · free mode, drafts, validation, regeneration, edit and action rejection')
    await press('languages');await press('usual-ar');await press('once-en');await press('back')
    await say('Reply in English. لا تشغّلي المصباح')
    await stage(2)
    assert.equal(s.turns.at(-1).language,'en')
    await say('No more jokes.')
    assert.equal(s.turns.at(-1).language,'ar')
    await press('languages');await press('usual-auto');await press('back')
    await press('toggle')
    await press('choice-fold')
    await scene('confirm')
    await tap('preferences');await tap('language');await tap('close')
    await scene('play')
    assert.equal(await b('confirm').count(),0)
    await stage(2)
    if(!await b('choice-fold').count())await press('toggle')
    await choice('fold')
    await stage(3)
    await shot('play-ar')
    await frame(320,660)
    await frame(390,844)
    for(let i=0;i<3;i++){await press('advance');await stage(3)}
    assert.equal(await q('.st-choice').count(),2)
    await press('choice-front');await scene('confirm');await press('cancel')
    await stage(3)
    await say('What if we read the letter?')
    await scene('confirm')
    await shot('confirmation-ar')
    await press('cancel')
    await stage(3)
    await press('guided')
    await choice('front')
    await stage(4)
    await choice('city')
    await choice('screening')
    assert.equal(await editor.count(),0)
    await shot('last-ar')
    const spent=s.turns.length
    await press('ending');await scene('ending')
    await press('menu');await tap('preferences');await tap('language');await tap('close')
    await press('back');await scene('ending')
    assert.equal(s.turns.length,spent)
    await press('fork');await press('confirm')
    await stage(3)
    await choice('back');await choice('wish');await choice('letter')
    await press('ending')
    await press('fork');await press('confirm')
    await choice('back');await choice('question');await choice('poster')
    await press('ending')
    await shot('poster-en')
    await check()
    console.log('PASS · mixed-language refusal, once/usual, confirmations, three hints, three atlas endings, K1')
    await press('restart');await press('confirm');await stage(1)
    const first=s.turns.length
    await choice('inspect_star');await choice('read_note');await choice('front');await choice('sky')
    assert.equal(await b('choice-poster').count(),0)
    await choice('screening')
    assert.equal(s.turns.slice(first).reduce((n,row)=>n+row.chargedRounds,0),3)
    await press('shelf')
    await start('shop')
    await choice('look_bell')
    await say('Could we use the sound to find the door again?')
    await stage(2)
    await press('clues')
    await press('alias-0-0')
    await press('bind')
    await scene('clues')
    assert.match(await q('.st-info').innerText(),/Raindrop/)
    await press('back')
    await press('back')
    await press('save')
    await scene('shelf')
    await press('line-0');await scene('recap');await press('resume')
    await stage(2)
    await press('clues')
    await press('alias-0-2');await press('bind')
    await press('forget');await press('bind')
    assert.equal(await b('forget').count(),0)
    await press('back')
    await choice('ring')
    await choice('bell')
    await say('Let’s start over.')
    await scene('confirm');await press('cancel');await stage(4)
    await choice('sea');await choice('van')
    await press('ending')
    await shot('van-en')
    await press('fork');await press('confirm');await stage(3)
    await press('clues');assert.equal(await b('forget').count(),0);await press('back')
    await choice('notebook');await choice('palms');await choice('shop')
    await press('ending');await check()
    console.log('PASS · note route, locked poster, shop aliases, pause/resume, new path, both bookshop endings')
    await press('restart');await press('confirm')
    const second=s.turns.length
    await choice('look_notebook');await choice('imagine');await choice('notebook');await choice('sea');await choice('van')
    assert.equal(s.turns.slice(second).reduce((n,row)=>n+row.chargedRounds,0),2)
    await press('ending')
    for(const [item,stop,delivery] of [['notebook','palms','van'],['bell','palms','van'],['bell','sea','shop']]){
      await press('fork');await press('confirm')
      await choice(item);await choice(stop);await choice(delivery)
      await press('ending')
      await check()
    }
    await press('history')
    await q('[data-do^=b2-report-]').last().click();await scene('report')
    await press('flagSafe');await scene('history')
    assert.match(await q('[role=alert]').innerText(),/Request number/)
    await q('[data-do^=b2-eraseTurn-]').last().click();await scene('impact')
    await press('defer');await press('undo');await scene('history')
    assert.match(await q('[role=alert]').innerText(),/cancelled/)
    await q('[data-do^=b2-eraseTurn-]').last().click();await scene('impact')
    await press('defer');await press('erase');await scene('receipt')
    await press('library');await press('eraseRoot-0');await press('defer')
    await tap('hide');await q('[data-view=login]').waitFor()
    assert.doesNotMatch(await q('#app').innerText(),/bookshop|story|Raindrop|Show screen|Screen hidden/i)
    await s.login();await s.browse()
    assert.match(await q('[role=alert]').innerText(),/cancelled/)
    await press('library');await press('eraseRoot-0');await press('defer')
    await scene('receipt')
    await check()
    console.log('PASS · all shop combinations, reporting, undo, Hide + re-auth, immediate and deferred erasure')
    await press('library');await press('shelf')
    await start('shop')
    s.loseNext()
    await say('I feel a little sad.')
    await scene('checking')
    const attempts=s.attempts.filter(([,kind])=>kind==='TEXT').length
    await press('check');await scene('play')
    assert.equal(s.attempts.filter(([,kind])=>kind==='TEXT').length,attempts)
    await say('Please go back to chat.')
    await scene('pause');await press('chat')
    await q('[data-view=chat]').waitFor()
    assert.doesNotMatch(await q('#app').innerText(),/feel a little sad|bookshop/i)
    await s.browse();await press('privacy')
    const beforeWithdrawal=s.attempts.filter(([path])=>path.endsWith('/story-consents')).length
    await press('withdraw');await scene('withdraw');await press('done');await scene('privacy')
    assert.equal(s.attempts.filter(([path])=>path.endsWith('/story-consents')).length,beforeWithdrawal)
    await press('withdraw');await press('revoke')
    assert.equal(s.attempts.filter(([path])=>path.endsWith('/story-consents')).length,beforeWithdrawal+1)
    await scene('shelf')
    assert.equal(await b('line-0').count(),0)
    assert.deepEqual(await s.page.evaluate(()=>[localStorage.length,sessionStorage.length]),[0,0])
    await check()
    console.log('PASS · lost response, no replay, control exit, private-chat separation and withdrawal')
    await s.close()
    for(const role of ['leen','sama']){
      s=await session(app.url,{role,locale:role==='leen'?'ar':'en',shots})
      await s.start('star')
      await s.choice('inspect_envelope')
      await s.say(role==='leen'?'ما الذي يلفت انتباهك في هذه الورقة؟':'What do you notice first?')
      assert.equal(s.turns.at(-1).chargedRounds,1)
      await s.press('edit')
      await s.say('Please go back to chat.')
      await s.scene('pause')
      await s.press('save')
      await s.start('shop')
      await s.choice('look_bell')
      await s.say('The sound makes me think of a Raindrop.')
      await s.press('history')
      await s.q('[data-do^=b2-quote-]').first().click()
      await s.scene('aliasPreview')
      await s.press('bind')
      await s.scene('clues')
      assert.match(await s.q('.st-info').innerText(),/Raindrop/)
      await s.press('back')
      await s.choice('ring')
      await s.choice('notebook')
      await s.press('clues')
      assert.equal(await s.b('forget').count(),0)
      await s.press('back')
      await s.say('I am in immediate danger.')
      await s.scene('safety')
      await s.check()
      console.log('PASS · '+role+' in both stories, quoted nickname, control through edit, risk stop')
      await s.close()
    }
  }catch(error){
    if(s){
      await s.shot('failure')
      console.error(s.statuses.slice(-7),await s.q('[data-st-page]').first().getAttribute('data-st-page',{timeout:300}).catch(()=>'-'))
    }
    throw error
  }finally{
    await s?.close()
    await app.close()
  }
  await interruptionTests()
  await aliasEdits()
}
async function interruptionTests(){
  let mode='normal',calls=0,release,entered
  const waitForDispatch=async()=>{
    const signal=new AbortController()
    try{
      await Promise.race([entered.promise,sleep(6000,undefined,{signal:signal.signal}).then(()=>assert.fail('Model did not receive the synthetic turn'))])
    }finally{signal.abort()}
  }
  const channel={market:'sa',live:false,async generate(id,req){
    calls++
    if(mode==='wait')await new Promise(done=>{release=done;entered.resolve()})
    if(mode==='fail')throw Error('HTTP_503')
    return req.example
  }}
  let clock=Date.now()
  const app=await startStoryLocal({port:0,channel,now:()=>clock})
  let s
  try{
    s=await session(app.url)
    const {q,b,press,stage,scene,choice}=s
    await press('preview-shop')
    await press('consent')
    s.loseDetail()
    await press('accept')
    await scene('checking')
    await press('check')
    await scene('play')
    assert.equal(s.attempts.filter(([path])=>path.endsWith('/story-roots')).length,1)
    await choice('look_bell')
    mode='wait'
    entered=Promise.withResolvers()
    await q('[name=storyText]').fill('I feel a little sad.')
    await b('send').click()
    await waitForDispatch()
    await b('stop').waitFor()
    await press('stop')
    release?.()
    await stage(2)
    assert.doesNotMatch(await q('.st-dialogue').innerText(),/I feel a little sad/)
    release=null
    entered=Promise.withResolvers()
    await q('[name=storyText]').fill('What a lovely room.')
    await b('send').click()
    await waitForDispatch()
    await b('next-free').click()
    assert.ok(release)
    release()
    await scene('play')
    await press('menu')
    assert.equal(await b('free').getAttribute('aria-pressed'),'true')
    await press('guided')
    await choice('ring')
    await press('choice-bell')
    await scene('confirm')
    clock+=301000
    await press('cancel')
    await scene('play')
    await stage(3)
    assert.equal(await b('confirm').count(),0)
    mode='fail'
    await press('choice-bell')
    await press('confirm')
    await scene('checking')
    const charged=calls
    await press('check')
    await stage(3)
    await press('offer')
    await scene('confirm')
    assert.match(await q('[data-st-page]').innerText(),/Prewritten reply/)
    await press('confirm')
    await stage(4)
    assert.equal(calls,charged)
    await s.check()
    console.log('PASS · interrupted read after creation, in-flight stop, pending mode change, stale preview and opt-in fallback')
  }finally{
    release?.()
    await s?.close()
    await app.close()
  }
}
async function aliasEdits(){
  const app=await startStoryLocal({port:0})
  let s
  try{
    s=await session(app.url)
    const {q,b,press,start,say,scene,stage,choice}=s
    await start('shop')
    await choice('look_bell')
    await say('The sound makes me think of a Raindrop.')
    assert.equal(await b('retry').count(),1)
    await press('history')
    await q('[data-do^=b2-quote-]').first().click()
    await scene('aliasPreview')
    await press('bind')
    await scene('clues')
    await press('back')
    await scene('play')
    assert.equal(await b('edit').count(),0)
    assert.equal(await b('retry').count(),0)
    await press('clues')
    await press('forget')
    await press('bind')
    await press('back')
    await scene('play')
    assert.equal(await b('edit').count(),1,'The source should permit a new typed edit after forgetting the name')
    assert.equal(await b('retry').count(),0,'The old nickname source must not offer New reply')
    await press('edit')
    const revisions=s.attempts.filter(([path])=>path.endsWith('/revisions')).length
    await press('send')
    assert.equal(s.attempts.filter(([path])=>path.endsWith('/revisions')).length,revisions)
    await say('I miss this quiet place.')
    await scene('play')
    await stage(2)
    await s.check()
    assert.doesNotMatch(await q('.st-dialogue').innerText(),/Raindrop/)
    assert.equal(await b('retry').count(),1)
    console.log('PASS · bound nickname locks edits, forgetting permits new text only, old source not replayed')
  }finally{
    await s?.close()
    await app.close()
  }
}
async function showcase(){
  const app=await startStoryLocal({port:0})
  try{
    for(const [locale,role] of [['ar','nada'],['en','leen']]){
      const s=await session(app.url,{role,locale,shots:true})
      try{
        for(const storyKey of ['star','shop']){
          await s.start(storyKey)
          await s.stage(1)
          const body=await s.q('.st-screen').innerText()
          assert.doesNotMatch(body,locale==='ar'?/[A-Za-z]/:/\p{Script=Arabic}/u)
          await s.check()
          await s.shot('story-'+storyKey+'-'+locale)
          await s.press('back')
          await s.press('save')
          await s.scene('shelf')
        }
        console.log('PASS · '+locale+' localized opening in both stories')
      }finally{await s.close()}
    }
  }finally{await app.close()}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  if(process.argv.includes('--showcase'))await showcase()
  else if(process.argv.includes('--interruptions'))await interruptionTests()
  else if(process.argv.includes('--aliases'))await aliasEdits()
  else await offline()
}
