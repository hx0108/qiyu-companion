// UI regression on the isolated member contract. No device binding or member data in storage.
import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {runInNewContext} from 'node:vm'

async function setup(verify=true){
  const calls=[],events={},fields={email:{value:'nada@example.test'},code:{value:'123456'}}
  const app={dataset:{},querySelectorAll:()=>[],querySelector:s=>fields[s.match(/^\[name="(\w+)"\]$/)?.[1]],
    addEventListener:(k,fn)=>events[k]=fn,setAttribute(){},removeAttribute(){}}
  const document={querySelector:()=>app,documentElement:{dataset:{}},addEventListener:(k,fn)=>events['document:'+k]=fn}
  const history={state:{},replaceState(data){this.state=data}}
  const ctx={app,document,history,performance,AbortSignal,crypto:{randomUUID},setInterval(){},setTimeout,clearTimeout,
    window:{addEventListener(){}},navigator:{onLine:true},location:{pathname:'/en'}}
  const room=randomUUID()
  ctx.fetch=async path=>{
    calls.push(path)
    const body={
      '/me/v1/bootstrap':{market:'SA',csrf:randomUUID(),stories:true},
      '/me/v1/auth/email-challenges':{id:randomUUID(),expires:Date.now()+600000},
      '/me/v1/auth/email-sessions':{market:'SA',csrf:randomUUID(),display:randomUUID()},
      '/me/v1/state':{age:'DECLARED',consent:true,persona_version:1,personas:[{template:'nada'}],threads:[{id:room,mode:'NO_MEMORY'}],turns:[]},
      '/me/v1/privacy/lock':{locked:true},
      '/me/v1/stories':{stories:[{storyKey:'star',revision:1,title:'Atlas',summary:'A sheet'}],role:'nada',live:false,
        remaining:5,settings:{revision:1,mode:'guided',replyLang:'auto'},consent:{allowed:false}},
      '/me/v1/story-roots':{lines:[]}
    }[path]
    assert.ok(body,path)
    return {ok:true,status:path.endsWith('sessions')?201:200,json:async()=>body}
  }
  const settle=()=>new Promise(resolve=>setImmediate(resolve))
  const press=async key=>{
    events.click({target:{closest:()=>({type:'button',dataset:{do:key}})}})
    await settle()
  }
  const source=async file=>(await readFile(new URL('../web/'+file+'.mjs',import.meta.url),'utf8')).replace(/^export /gm,'')
  runInNewContext('(()=>{'+await source('story')+'})()\n;'+await source('member'),ctx)
  await settle()
  await press('request')
  if(verify)await press('verify')
  return {app,calls,document,events,history,press,settle}
}

test('SA · returning from the mailbox goes directly to code entry without sending a second email',async()=>{
  const {app,document,events,calls,settle}=await setup(false)
  assert.equal(app.dataset.view,'code')
  document.hidden=true
  events['document:visibilitychange']()
  assert.doesNotMatch(app.innerHTML,/example.test|123456|Screen hidden|Show screen|data-do="resume"/i)
  document.hidden=false
  events['document:visibilitychange']()
  await settle()
  assert.equal(app.dataset.view,'code')
  assert.equal(calls.filter(p=>p.endsWith('/auth/email-challenges')).length,1)
  assert.ok(!calls.some(p=>p.endsWith('/auth/email-sessions')||p.endsWith('/privacy/unlock')))
})

test('SA · signed-in chat has one central story action. Opening the library reads its own catalogue',async()=>{
  const {app,calls,press}=await setup()
  assert.equal(app.dataset.view,'chat')
  assert.equal((app.innerHTML.match(/data-do="b2-open"/g)||[]).length,1)
  assert.match(app.innerHTML,/<nav[^>]*>.*People.*Chat.*Stories.*Library.*Me.*<\/nav>/s)
  assert.doesNotMatch(app.innerHTML,/data-do="language"/)
  assert.equal(calls.at(-1),'/me/v1/state')
  await press('b2-library')
  assert.match(app.innerHTML,/data-st-page="library"/)
  assert.ok(calls.includes('/me/v1/stories'))
  assert.ok(calls.includes('/me/v1/story-roots'))
})

test('SA · removing the manual shortcut never suppresses the server lock or exposes an unlock shortcut',async()=>{
  const {app,document,events,history,calls,press,settle}=await setup()
  await press('preferences')
  assert.match(app.innerHTML,/role="switch" aria-checked="true"/)
  await press('hideToggle')
  assert.doesNotMatch(app.innerHTML,/data-do="hide"/)
  await press('night')
  assert.equal(document.documentElement.dataset.theme,'dark')
  assert.doesNotMatch(JSON.stringify(history.state),/nada|example.test|123456|csrf|display|[0-9a-f]{8}-/i)
  document.hidden=true
  events['document:visibilitychange']()
  await settle()
  assert.ok(calls.includes('/me/v1/privacy/lock'))
  assert.equal(app.dataset.view,'concealed')
  assert.doesNotMatch(app.innerHTML,/nada|film|storyText|data-do="hide"|Show screen|Screen hidden|data-do="resume"/i)
  document.hidden=false
  events['document:visibilitychange']()
  await settle()
  assert.equal(app.dataset.view,'login')
  assert.match(app.innerHTML,/Return safely/)
  assert.equal(calls.filter(p=>p==='/me/v1/privacy/lock').length,1)
  assert.equal(calls.filter(p=>p==='/me/v1/auth/email-challenges').length,1)
  assert.equal(calls.at(-1),'/me/v1/bootstrap')
})

test('SA · the conversation picker retains the member’s own rooms, appearance and account links',async()=>{
  const {app,calls,press}=await setup()
  await press('people')
  assert.match(app.innerHTML,/data-do="rooms"/)
  await press('rooms')
  assert.equal(app.dataset.view,'rooms')
  assert.doesNotMatch(app.innerHTML,/role="dialog"/)
  assert.match(app.innerHTML,/data-do="room-0"/)
  assert.equal((app.innerHTML.match(/data-do="b2-open"/g)||[]).length,1)
  await press('preferences')
  assert.match(app.innerHTML,/data-do="settings"/)
  await press('hideToggle')
  await press('close')
  await press('room-0')
  assert.equal(app.dataset.view,'chat')
  assert.doesNotMatch(app.innerHTML,/data-do="hide"/)
  assert.equal(calls.at(-1),'/me/v1/state')
})
