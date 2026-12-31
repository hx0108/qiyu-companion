// Synthetic member only. The directory is always new. No DSN, credentials,
// live provider, external browser request or existing member data can be supplied.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {setTimeout as wait} from 'node:timers/promises'
import {startStoryMember} from '../checks/story-member-local.mjs'
import {session} from './story-browser.mjs'

const dbPath=fileURLToPath(new URL('../../../output/story-product/sa-ui-local/pg-'+randomUUID(),import.meta.url))
const request='How would that page sound?'
let prior,loginAt
for(const first of [true,false]){
  const app=await startStoryMember({port:0,dbPath})
  let s
  try{
    if(!first)await wait(Math.max(0,loginAt+61500-Date.now()))
    s=await session(app.url,{role:'nada',locale:first?'en':'ar',enroll:first,shots:process.argv.includes('--shots')})
    loginAt=Date.now()
    const {q,b,attempts,press,tap,start,check,stage,scene,say,shot}=s
    const route=()=>s.statuses.filter(([p])=>p.endsWith('/story-lines/:id'))
    if(first){
      assert.ok(s.statuses.some(([p,status])=>p.endsWith('/age/declarations')&&status===200))
      assert.ok(s.statuses.some(([p,status])=>p.endsWith('/consents')&&status===200))
      assert.equal(attempts.filter(([p])=>p.endsWith('/story-roots')).length,0)
      await start('star',true)
      assert.equal(attempts.filter(([p])=>p.endsWith('/story-consents')).length,2)
      assert.equal(attempts.filter(([p])=>p.endsWith('/story-roots')).length,1)
      await press('free')
      await press('advance')
      await stage(2)
      await say(request)
      await scene('play')
      await check()
      await stage(2)
      assert.equal(s.turns.at(-1).chargedRounds,1)
      assert.equal(s.turns.at(-1).state,'COMMITTED')
      prior=await q('.st-ta p').last().innerText()
      assert.ok(prior.trim())
      await press('menu')
      assert.match(await q('.drawer .st-credit').innerText(),/99/)
      await press('back')
      await shot('pg-english-free')
      await press('back')
      await press('chat')
      await q('[data-view=chat]').waitFor()
      assert.ok(!((await q('#app').innerText()).includes(request)))
      await tap('people');await tap('usage')
      assert.match(await q('.allowance').innerText(),/99/)
      assert.equal(attempts.filter(([p])=>p.endsWith('/pause')).length,1)
      assert.ok(route().every(([,status])=>status===200))
      console.log('PASS · real member shell, adult declaration, independent consents, character, synthetic dialogue, pause and shared quota')
    }else{
      assert.equal(await b('line-0').count(),1)
      assert.equal(await b('line-1').count(),0)
      await press('line-0')
      await scene('recap')
      await press('resume')
      await scene('play')
      await stage(2)
      await check()
      await press('menu')
      assert.equal(await b('free').getAttribute('aria-pressed'),'true')
      assert.match(await q('.drawer .st-credit').innerText(),/(٩٩|99)/)
      await press('back')
      assert.equal(await q('.st-ta p').last().innerText(),prior)
      assert.equal(await q('.st-me p').last().innerText(),request)
      assert.equal(s.turns.length,0)
      await shot('pg-arabic-resume')
      await press('guided')
      await press('choice-read_note')
      await scene('confirm')
      await press('cancel')
      await stage(2)
      await say('ما الذي يلفت انتباهك في هذه الورقة؟')
      await scene('play')
      await stage(2)
      assert.equal(s.turns.at(-1).chargedRounds,1)
      assert.equal(s.turns.at(-1).language,'ar')
      assert.match(await q('.st-ta p').last().innerText(),/\p{Script=Arabic}/u)
      await press('back')
      await press('save')
      await scene('shelf')
      await check()
      assert.equal(await b('line-0').count(),1)
      assert.equal(attempts.filter(([p])=>p.endsWith('/story-consents')).length,0)
      assert.equal(attempts.filter(([p])=>p.endsWith('/story-roots')).length,0)
      assert.equal(attempts.filter(([p])=>p.endsWith('/resume')).length,1)
      console.log('PASS · reopened isolated PGlite with new server and browser, re-auth, prior text and quota retained, free resume and Arabic dialogue')
    }
    assert.deepEqual(s.statuses.filter(([,status])=>status>=400),[])
    assert.deepEqual(await s.page.evaluate(()=>[localStorage.length,sessionStorage.length]),[0,0])
  }catch(error){
    if(s)console.error(s.statuses.slice(-8),await s.q('#app').getAttribute('data-view'))
    throw error
  }finally{
    await s?.close()
    await app.close()
  }
}
