// Test the phone handlers against a synthetic mailbox. Never use real credentials.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {runInNewContext} from 'node:vm'

const code=await readFile(new URL('../web/lab.mjs',import.meta.url),'utf8')
const issue='/auth/email-challenges', exchange='/auth/email-sessions'
const rotation='/auth/refresh'
async function openPhone(en=false,rotationMode='ok',roomState){
  let now=1_000_000, hold
  const events={},calls=[],timers=[]
  const input={value:'',checked:true},address={value:'guest1@example.invalid'}
  const main={dataset:{},innerHTML:'',focus(){},replaceChildren(){this.innerHTML=''},
    querySelector:q=>q==='input[type=email]'?address:q.includes('input')||q==='.code'?input:null,
    addEventListener:(k,f)=>{events[k]=f},setAttribute(){},removeAttribute(){}}
  const document={querySelector:()=>main,documentElement:{},addEventListener:(k,f)=>{events[k]=f}}
  const fetch=async(url,opts)=>{
    const path=url.slice('/me/v1'.length)
    const body=opts.body&&JSON.parse(opts.body)
    calls.push({path,body,binding:opts.headers['X-SA-Display']})
    if(path===hold?.path)await hold.gate.promise
    const ok=data=>({ok:true,status:200,json:async()=>data})
    if(path==='/bootstrap')return ok({market:'SA',environment:'SYNTHETIC',samples:Array.from({length:8},()=>['عينة','Sample'])})
    if(path===issue)return ok({id:randomUUID(),expires:now+600000,labCode:'012345'})
    if(path===exchange||path==='/auth/reauth')return ok({display:'fixture'})
    if(path===rotation){
      if(rotationMode==='deny')return {status:401,ok:false,json:async()=>({code:'AUTH'})}
      if(rotationMode==='offline')throw new TypeError('offline')
      return {...ok({next:'STATE',display:rotationMode==='old'?'fixture':'x'.repeat(43)}),status:201}
    }
    if(path==='/auth/devices')return ok([])
    if(path==='/entitlements')return ok({resetsAt:now+3600000,remainingRounds:99,remainingInput:300000})
    if(path==='/interaction-activity/heartbeat')return ok({remind:false})
    if(path==='/companion-access')return ok({})
    if(path==='/state'){
      if(roomState?.offline)throw new TypeError('offline')
      return ok({age:'VERIFIED',consent:true,personas:[{template:'leen'}],threads:[],style:{},tickets:[],...structuredClone(roomState)})
    }
    if(path==='/privacy/lock')return ok({locked:true})
    throw Error('offline')
  }
  await runInNewContext('(async()=>{'+code+'\n})()',{
    fetch,crypto:{randomUUID},document,AbortSignal,addEventListener:(k,f)=>{events[k]=f},
    Date:class extends Date{static now(){return now}},
    setInterval:(cb,ms)=>timers.push({cb,ms}),BroadcastChannel:class{postMessage(){}}
  })
  const click=key=>events.click({target:{closest:()=>({dataset:{do:key}})}})
  const run=async(...keys)=>{for(const key of keys)await click(key)}
  const count=path=>calls.filter(c=>c.path===path).length
  if(en)await click('locale')
  await click('start')
  return {click,run,main,calls,input,address,count,hold(path){hold={path,gate:Promise.withResolvers()};return hold.gate},
    step(ms){now+=ms;for(const t of timers)if(t.ms<=1000)t.cb()},
    beat(){events.pointerdown();return timers.find(t=>t.ms===30000).cb()},
    hide(){document.hidden=true;events.visibilitychange();document.hidden=false}}
}
for(const en of [false,true]){
  const prefix=en?'en · ':'ar · '
  test(prefix+'email is entered directly, missing and non-lab addresses never leave this screen',async()=>{
    const {main,address,click,count,calls}=await openPhone(en)
    assert.match(main.innerHTML,/type="email"/)
    assert.doesNotMatch(main.innerHTML,/<select|<option|I have an invitation|لديّ دعوة/)
    for(const bad of ['', 'nobody', 'test@example.com', 'guest1\u200f@example.invalid','guest1@example.invalid\n']){
      address.value=bad
      await click('request')
      assert.equal(count(issue),0)
      assert.equal(main.dataset.view,'invite')
      assert.ok(!main.innerHTML.includes('test@example.com'))
    }
    address.value='GUEST1@EXAMPLE.INVALID'
    await click('request')
    assert.equal(count(issue),1)
    assert.equal(calls.find(c=>c.path===issue).body.email,'guest1@example.invalid')
  })
  const rooms=()=>({threads:[{id:'original-room',mode:'NO_MEMORY'}],memory:true,shared:true,candidates:[],
    turns:[{id:'turn1',thread:'original-room',body:'original-only',reply:'synthetic'},
      {id:'turn2',thread:'different-room',body:'other-only',reply:'synthetic'}]})
  test(prefix+'background, a second concealment and a reordered list never change the active chat',async()=>{
    const value=rooms()
    const {main,run,hide,count}=await openPhone(en,'ok',value)
    await run('request','fill','verify','chat')
    assert.match(main.innerHTML,/original-only/)
    hide()
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(main.dataset.view,'private')
    assert.doesNotMatch(main.innerHTML,/original-room|original-only|NO_MEMORY|other-only/)
    value.threads.push({id:'different-room',mode:'MANUAL'})
    await run('unlock','hide','unlock','fill','verify','locale')
    assert.equal(main.dataset.view,'chat')
    assert.match(main.innerHTML,/original-only/)
    assert.doesNotMatch(main.innerHTML,/other-only|data-do="save"/)
    assert.equal(count('/conversations'),0)
  })
  test(prefix+'missing, changed or paused room requires a selection without any implicit send or creation',async()=>{
    for(const kind of ['empty','changed','paused','deleted']){
      const value=rooms()
      const {main,run,count}=await openPhone(en,'ok',value)
      await run('request','fill','verify','chat','hide')
      if(kind==='empty'||kind==='deleted')value.threads=[]
      if(kind==='changed')value.threads[0].mode='MANUAL'
      if(kind==='paused')value.threads[0].paused=true
      if(kind!=='empty')value.threads.push({id:'different-room',mode:'MANUAL'})
      await run('unlock','fill','verify','home','talk','locale')
      assert.match(main.innerHTML,/Choose a chat|اختر محادثة/)
      assert.doesNotMatch(main.innerHTML,/other-only|original-only|data-do="sample0"/)
      assert.equal(count('/conversations'),0)
    }
  })
  test(prefix+'an unavailable state lookup after re-verification keeps the cover in place',async()=>{
    const value=rooms()
    const {main,run}=await openPhone(en,'ok',value)
    await run('request','fill','verify','chat','hide')
    value.offline=true
    await run('unlock','fill','verify')
    assert.equal(main.dataset.view,'private')
    assert.doesNotMatch(main.innerHTML,/original-room|original-only|NO_MEMORY|other-only|<nav>/)
    assert.match(main.innerHTML,/Could not check your chat|تعذّر التحقق من المحادثة/)
    value.offline=false
    await run('unlock','fill','verify')
    assert.equal(main.dataset.view,'chat')
    assert.match(main.innerHTML,/original-only/)
  })
  test(prefix+'one rotation for active heartbeat and simultaneous device reads, no silent re-send or token in markup',async()=>{
    const {run,click,count,calls,main,hold,beat,step}=await openPhone(en)
    await run('request','fill','verify')
    step(720000-1)
    await beat()
    assert.equal(count(rotation),0)
    step(1)
    const gate=hold(rotation)
    const waiting=beat()
    const read=click('access')
    assert.equal(count(rotation),1)
    assert.equal(count('/auth/devices'),0)
    gate.resolve()
    await Promise.all([waiting,read])
    assert.equal(main.dataset.view,'access')
    assert.equal(count(rotation),1)
    assert.equal(count('/interaction-activity/heartbeat'),2)
    for(const path of ['/entitlements','/auth/devices']){
      assert.equal(count(path),1)
      assert.equal(calls.find(c=>c.path===path).binding,'x'.repeat(43))
    }
    assert.ok(!main.innerHTML.includes('x'.repeat(43)))
  })
  test(prefix+'hide while rotating clears the page instantly and locks the successor without running the queued write',async()=>{
    const {run,click,main,count,calls,step,hold}=await openPhone(en)
    await run('request','fill','verify')
    step(899999)
    const gate=hold(rotation)
    const pending=click('pause')
    assert.equal(count(rotation),1)
    const hiding=click('hide')
    assert.equal(main.dataset.view,'private')
    assert.doesNotMatch(main.innerHTML,/<nav>|@example.invalid/)
    gate.resolve()
    await Promise.all([pending,hiding])
    assert.equal(count('/companion-access'),0)
    assert.equal(count('/privacy/lock'),1)
    assert.equal(calls.find(c=>c.path==='/privacy/lock').binding,'x'.repeat(43))
    assert.equal(main.dataset.view,'private')
  })
  test(prefix+'expired, missing or replayed rotation does not issue a write and leaves help usable',async()=>{
    for(const mode of ['deny','offline','old']){
      const {run,click,count,step,main}=await openPhone(en,mode)
      await run('request','fill','verify')
      step(910000)
      await click('pause')
      assert.equal(count(rotation),1)
      assert.equal(count('/companion-access'),0)
      assert.doesNotMatch(main.innerHTML,/<nav>|@example.invalid/)
      await click('help')
      assert.equal(main.dataset.view,'help')
      assert.equal(count(rotation),1)
    }
  })
  test(prefix+'a held first code request can be interrupted for local help without retry or address disclosure',async()=>{
    const {main,click,count,hold}=await openPhone(en)
    assert.match(main.innerHTML,en?/access safely/:/بأمان/)
    const reply=hold(issue)
    const waiting=click('request')
    await click('help')
    assert.equal(main.dataset.view,'help')
    reply.resolve()
    await waiting
    assert.equal(main.dataset.view,'help')
    assert.equal(count(issue),1)
    await click('back')
    assert.equal(main.dataset.view,'invite')
    assert.equal(count(exchange),0)
  })
  test(prefix+'resend is deliberate at 60s, never automatic, expired codes do not go to the server',async()=>{
    const {main,click,step,count,input}=await openPhone(en)
    await click('request')
    assert.match(main.innerHTML,/data-do="resend"/)
    step(59999)
    await click('resend')
    assert.equal(count(issue),1)
    step(1)
    assert.equal(count(issue),1)
    await click('resend')
    assert.equal(count(issue),2)
    await click('fill')
    step(600000)
    await click('verify')
    assert.equal(count(exchange),0)
    assert.equal(count(issue),2)
    assert.doesNotMatch(main.innerHTML,/data-do="fill"/)
    assert.match(main.innerHTML,/data-do="resend"/)
    assert.equal(input.value,'')
  })
  test(prefix+'send exactly six normalised digits, keeping leading zero and rejecting hidden or extra characters',async()=>{
    const {click,count,input,calls,main}=await openPhone(en)
    await click('request')
    assert.doesNotMatch(main.innerHTML,/maxlength="6"/)
    for(const invalid of ['0123456','01234','01234\u200f5',' 012345','012\u202e345','012345\n']){
      input.value=invalid
      await click('verify')
      assert.equal(count(exchange),0)
    }
    input.value=en?'۰۱۲۳۴۵':'٠١٢٣٤٥'
    await click('verify')
    assert.equal(calls.find(c=>c.path===exchange).body.code,'012345')
    assert.equal(main.dataset.view,'home')
  })
  test(prefix+'a second background event during a locked challenge never reopens the address or code field',async()=>{
    const {main,run,click,hold,count,hide}=await openPhone(en)
    await run('request','fill','verify','hide')
    assert.equal(main.dataset.view,'private')
    const reply=hold(issue)
    const unlocking=click('unlock')
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(count(issue),2)
    hide()
    reply.resolve()
    await unlocking
    assert.equal(main.dataset.view,'private')
    assert.doesNotMatch(main.innerHTML,/@example\.invalid|<input|data-do="fill"/)
    assert.equal(count('/state'),1)
  })
  test(prefix+'unknown logout outcome conceals the page and reports an unconfirmed sign-out, no automatic retries',async()=>{
    const {main,run,click,count,hold}=await openPhone(en)
    await run('request','fill','verify','profile')
    const reply=hold('/auth/logout')
    const leaving=click('exit')
    assert.equal(main.dataset.view,'private')
    reply.resolve()
    await leaving
    assert.equal(main.dataset.view,'private')
    assert.match(main.innerHTML,en?/not confirmed/:/لم يتأكد/)
    assert.equal(count('/auth/logout'),1)
    assert.doesNotMatch(main.innerHTML,/<nav|data-do="export"/)
  })
}
