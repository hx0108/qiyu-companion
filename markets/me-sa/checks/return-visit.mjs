// One fresh Node process, Chrome session and PostgreSQL container per synthetic visit.
import assert from 'node:assert/strict'
import {runReturn} from './return-mail.mjs'
import {idValid} from '../src/content.mjs'
import {one,transaction} from '../src/data.mjs'
import {withReturnSite} from './return-site.mjs'
const [id,part,option]=process.argv.slice(2)
if(option!==undefined&&option!=='--smtp')throw Error('TEST_ONLY')
if(!idValid(id)||!['first','again','erased'].includes(part))throw Error('TEST_ONLY')
let at='start'
async function visit({app,inbox,by,stores,mode,start,smtpStats}){
  assert.equal(mode,part==='first'?'CREATE':'RESUME')
  console.log('START',part,'cold_open_ms='+(performance.now()-start).toFixed(2))
  at='exclusive'
  await assert.rejects(withReturnSite(async()=>{throw Error('SECOND_ACTIVE')},id),/RETURN_IN_USE/)
  const count=()=>one(stores.identity,'select (select count(*)::int from sa.invites) invitations, (select count(*)::int from sa.members) members')
  const actor=async()=>(await one(stores.identity,'select owner from sa.members where active')).owner
  const history=async()=>transaction(stores.app,await actor(),c=>one(c,
    "select (select count(*)::int from sa.turns where state='COMMITTED' and not erased) messages,"+
    "(select count(*)::int from sa.assets where state='ACTIVE') preferences,"+
    "(select count(*)::int from sa.personas) characters"))
  app.setDefaultTimeout(9000)
  inbox.setDefaultTimeout(9000)
  let errors=0
  app.on('pageerror',()=>errors++)
  assert.ok(await app.evaluate(()=>localStorage.length+sessionStorage.length===0))
  assert.equal(await inbox.locator('bdi').count(),0)
  assert.equal(await app.locator('.messages,.draft').count(),0)
  assert.equal((await app.context().cookies()).length,0)
  assert.deepEqual(await count(),{invitations:part==='erased'?4:5,members:part==='again'?1:0})
  if(part==='again')assert.deepEqual(await history(),{messages:1,preferences:1,characters:1})
  const click=async key=>{
    at=key
    await by(key).click()
    await app.locator('[aria-busy="true"]').waitFor({state:'hidden'})
  }
  const view=name=>app.locator('main[data-view="'+name+'"]').waitFor()
  const verify=async key=>{
    const start=performance.now()
    const [res]=await Promise.all([app.waitForResponse(r=>r.url().endsWith('/auth/email-challenges')),click(key)])
    assert.equal(res.status(),200)
    assert.deepEqual(Object.keys(await res.json()).sort(),['expires','id'])
    await view('login')
    if(part==='erased'){
      assert.equal(await inbox.locator('bdi').count(),0)
      assert.deepEqual(await count(),{invitations:4,members:0})
      return
    }
    at='inbox'
    const code=await inbox.locator('bdi').innerText()
    assert.ok(/^\d{6}$/.test(code))
    assert.equal(await inbox.locator('html').getAttribute('lang'),part==='first'?'ar-SA':'en')
    const delivered=performance.now()-start
    await app.locator('.code').fill(code)
    const submit=performance.now()
    await click('verify')
    if(key==='renew')await view('delete')
    else await by(part==='first'?'adult':'chat').waitFor()
    const accepted=performance.now()-submit
    console.log('MEASURE',part,key,'inbox_ms='+delivered.toFixed(2),'verify_to_screen_ms='+accepted.toFixed(2),
      'over_1s='+[delivered,accepted].filter(x=>x>1000).length)
  }
  if(part==='again')await click('locale')
  await click('start')
  await app.locator('input[type=email]').fill(part==='again'?'GUEST1@EXAMPLE.INVALID':'guest1@example.invalid')
  await verify('request')
  if(part==='first'){
    for(const key of ['adult','accept','leen','warm','natural','mem-on','create','chat','sample0','save','confirm'])await click(key)
    await by('erase').waitFor()
    assert.deepEqual(await history(),{messages:1,preferences:1,characters:1})
    for(const key of ['profile','exit'])await click(key)
    await by('start').waitFor()
    console.log('PASS Arabic sign-in, character, one committed turn and one confirmed preference; signed out')
  }else if(part==='again'){
    await by('chat').waitFor()
    assert.deepEqual(await count(),{invitations:5,members:1})
    for(const key of ['chat','new','sample3'])await click(key)
    await app.getByText('short replies',{exact:true}).waitFor()
    assert.deepEqual(await history(),{messages:2,preferences:1,characters:1})
    console.log('PASS English return to same character, first turn and preference retained; cross-language recall')
    await click('profile')
    await click('close-account')
    await verify('renew')
    await view('delete')
    await click('confirm-close')
    await view('receipt')
    console.log('PASS email re-verification and confirmed test account closure')
  }else console.log('PASS cold start after cleanup preserves four remaining invitations, no auto signup, no delivery')
  if(option==='--smtp'){
    const n={first:1,again:2,erased:0}[part]
    assert.deepEqual(smtpStats(),{auth:n,rcpt:n,data:n,decoded:n,errors:0})
    console.log('PASS',part,'TLS authenticated and MIME decoded='+n)
  }
  assert.equal(errors,0)
}
try{await runReturn(id,visit,option==='--smtp')}catch(e){
  const code=/^[A-Z_]{3,48}$/.test(e.message)?e.message:
    /^[0-9A-Z]{5}$/.test(e.code)?e.code:e.name==='TimeoutError'?'TIMEOUT':'TEST_FAILED'
  console.log('FAIL',part,at,code,String(e.stack).match(/return-visit\.mjs:(\d+)/)?.[1]??'')
  process.exitCode=1
}
