import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import {runInNewContext} from 'node:vm'

const source=(await readFile(new URL('../web/member.mjs',import.meta.url),'utf8')).replace(/^export /gm,'')
const settle=()=>new Promise(resolve=>setImmediate(resolve))
const reply=(data,status=200)=>({status,ok:status<400,json:async()=>data})
const mailbox='first@example.test'

// Drive the actual member form handlers. No browser, network, persistence or timed polling.
async function client(){
  const events={},fields={},issued=new Map(),requests=[],checks=[]
  const listen=(name,fn)=>{events[name]=fn}
  const app={
    dataset:{},addEventListener:listen,setAttribute(){},removeAttribute(){},querySelectorAll:()=>[],
    querySelector(query){
      const name=query.match(/^\[name="(\w+)"\]$/)?.[1]
      return this.innerHTML.includes('name="'+name+'"')?fields[name]:null
    }
  }
  const document={documentElement:{},querySelector:()=>app,addEventListener:listen}
  let now=Date.now(),failure
  async function fetch(path,options){
    const {headers}=options,body=options.body&&JSON.parse(options.body)
    if(path==='/me/v1/bootstrap')return reply({market:'SA',csrf:randomUUID(),ageDeclaration:{minimum:18,version:'SA-18-v1'}})
    if(path==='/me/v1/auth/email-challenges'){
      const key=headers['Idempotency-Key']
      if(!issued.has(key))issued.set(key,{id:randomUUID(),expires:now+600000})
      requests.push({key,headers,body,...issued.get(key)})
      const drop=failure
      failure=undefined
      return drop?drop():reply(issued.get(key))
    }
    if(['/me/v1/auth/email-sessions','/me/v1/auth/reauth','/me/v1/privacy/unlock'].includes(path)){
      checks.push({path,body})
      return reply({market:'SA',csrf:randomUUID(),display:randomUUID(),reauth_id:'x'.repeat(43)},201)
    }
    if(path==='/me/v1/state')return reply({age:'PENDING',consent:false})
    if(path==='/me/v1/privacy/lock')return reply({locked:true})
    if(path==='/me/v1/auth/logout')return reply({scope:body.scope,id:randomUUID(),revoked_at:now})
    throw Error('Unexpected route')
  }
  runInNewContext(source,{document,window:{addEventListener:listen},fetch,crypto:{randomUUID},
    Date:class extends Date{static now(){return now}},setInterval(){},performance,AbortSignal,
    BroadcastChannel:class {postMessage(){} addEventListener=listen}})
  await settle()
  async function press(key){
    assert.ok(app.innerHTML.includes('data-do="'+key+'"'),key+' available on '+app.dataset.view)
    const button={dataset:{do:key}}
    if(['request','verify'].includes(key))events.submit({preventDefault(){},submitter:button})
    else events.click({target:{closest:()=>button}})
    await settle()
  }
  return {app,requests,checks,press,events,
    advance(ms){now+=ms},
    drop(fn=()=>{throw Error('lost response')}){failure=fn},
    request(value=mailbox,checked=false){fields.email={value};fields.shared={checked};return press('request')},
    verify(){fields.code={value:'٠۱۲ ٣45'};return press('verify')},
    hide(){document.hidden=true;events.visibilitychange();document.hidden=false}
  }
}

test('a lost response can be retrieved explicitly with the original language, address and shared-device choice',async()=>{
  const c=await client()
  c.drop()
  await c.request(mailbox,true)
  await c.press('language')
  assert.equal(c.requests.length,1)
  assert.ok(!c.app.innerHTML.includes(mailbox))
  await c.press('retry-code')
  const [original,replay]=c.requests
  assert.equal(replay.key,original.key)
  assert.deepEqual(replay.body,{email:mailbox,locale:'ar-SA',reauth:false})
  await c.verify()
  assert.deepEqual(c.checks,[{path:'/me/v1/auth/email-sessions',body:{email:mailbox,id:original.id,shared:true,code:'012345'}}])
  assert.equal(c.app.dataset.view,'age')
})

test('switching to the inbox before response keeps a private retry, refreshes CSRF and discards late responses',async()=>{
  const c=await client()
  let finish
  c.drop(()=>new Promise(resolve=>{finish=resolve}))
  await c.request()
  c.hide()
  assert.equal(c.app.dataset.view,'concealed')
  assert.doesNotMatch(c.app.innerHTML,/first@|retry-code|name="code"/)
  await c.press('resume')
  assert.equal(c.requests.length,1)
  await c.press('retry-code')
  assert.equal(c.requests[0].key,c.requests[1].key)
  assert.notEqual(c.requests[0].headers['X-CSRF-Token'],c.requests[1].headers['X-CSRF-Token'])
  c.advance(60000)
  await c.press('resend')
  assert.notEqual(c.requests[2].key,c.requests[0].key)
  finish(reply(c.requests[0]))
  await settle()
  await c.verify()
  assert.equal(c.checks[0].body.id,c.requests[2].id)
})

test('an uncertain resend has its own retry key and expires on the server deadline even after replay',async()=>{
  const c=await client()
  await c.request()
  c.advance(60000)
  c.drop()
  await c.press('resend')
  c.advance(540000)
  await c.press('retry-code')
  const [first,second,replay]=c.requests
  assert.notEqual(first.key,second.key)
  assert.equal(second.key,replay.key)
  c.advance(60000)
  await c.verify()
  assert.equal(c.checks.length,0)
  assert.equal(c.requests.length,3)
  await c.press('resend')
  assert.notEqual(c.requests[3].key,replay.key)
  await c.verify()
  assert.equal(c.checks[0].body.id,c.requests[3].id)
})

test('rejected input returns to login, throttled resend retains the accepted challenge, denied CSRF clears it',async()=>{
  const c=await client()
  c.drop(()=>reply({code:'INVALID'},422))
  await c.request()
  assert.equal(c.app.dataset.view,'login')
  await c.request()
  c.advance(60000)
  c.drop(()=>reply({code:'LIMIT'},429))
  await c.press('resend')
  await c.verify()
  assert.equal(c.checks[0].body.id,c.requests[1].id)
  c.hide()
  await c.press('resume')
  c.drop()
  await c.request()
  c.drop(()=>reply({code:'DENIED'},403))
  await c.press('retry-code')
  assert.equal(c.app.dataset.view,'offline')
  await c.press('retry')
  assert.equal(c.app.dataset.view,'login')
  assert.equal(c.requests.length,5)
})

test('changing account, leaving, another tab or expiry drops the outstanding request without sending mail',async()=>{
  for(const mode of ['back','pagehide','changed','expired']){
    const c=await client()
    c.drop()
    await c.request()
    if(mode==='back')await c.press('back')
    else if(mode==='expired'){c.advance(600000);await c.press('retry-code')}
    else{
      if(mode==='pagehide')c.events.pagehide()
      else c.events.message({data:'changed'})
      await c.press('resume')
    }
    assert.equal(c.app.dataset.view,'login')
    assert.equal(c.requests.length,1)
    await c.request('next@example.test')
    assert.notEqual(c.requests[0].key,c.requests[1].key)
    assert.equal(c.requests[1].body.email,'next@example.test')
  }
})

test('reauthentication retry stays with the original operation and binding, and sign-out forgets it',async()=>{
  for(const action of ['retry','cover','exit','cancel']){
    const c=await client()
    await c.request()
    await c.verify()
    await c.press('settings')
    await c.press('exit-all')
    c.drop()
    await c.request()
    const original=c.requests[1]
    assert.equal(original.body.reauth,true)
    if(action==='exit'||action==='cancel'){
      await c.press(action)
      c.hide()
      await c.press('resume')
      assert.equal(c.app.dataset.view,'login')
      assert.equal(c.requests.length,2)
      continue
    }
    if(action==='cover'){c.hide();await c.press('resume')}
    await c.press('retry-code')
    const replay=c.requests[2]
    assert.equal(replay.key,original.key)
    assert.deepEqual(replay.body,original.body)
    assert.ok(original.headers['X-SA-Display'])
    assert.equal(replay.headers['X-SA-Display'],original.headers['X-SA-Display'])
    await c.verify()
    assert.equal(c.checks[1].path,action==='cover'?'/me/v1/privacy/unlock':'/me/v1/auth/reauth')
    assert.equal(c.app.dataset.view,'exit-all')
  }
})
