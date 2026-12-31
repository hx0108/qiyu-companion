// Current member handlers, no browser storage and no external transport.
import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {runInNewContext} from 'node:vm'

const settle=()=>new Promise(resolve=>setImmediate(resolve))
const source=async file=>(await readFile(new URL('../web/'+file+'.mjs',import.meta.url),'utf8')).replace(/^export /gm,'')
async function signedIn(stories){
  const events={},fields={email:{value:'nada@example.test'},code:{value:'123456'}},sent=[]
  const listen=(type,fn)=>events[type]=fn
  const app={dataset:{},querySelectorAll:()=>[],querySelector:s=>fields[s.match(/^\[name="(\w+)"\]$/)?.[1]],
    addEventListener:listen,setAttribute(){},removeAttribute(){},focus(){}}
  const document={querySelector:()=>app,documentElement:{},addEventListener:listen}
  const ctx={document,performance,AbortSignal,crypto:{randomUUID},setInterval(){},setTimeout,clearTimeout,
    window:{addEventListener:listen},navigator:{onLine:true}}
  let resume
  ctx.fetch=async(path,options)=>{
    sent.push([path,options])
    if(path.endsWith('/stories'))await new Promise(resolve=>resume=resolve)
    const data={
      '/me/v1/bootstrap':{market:'SA',csrf:randomUUID(),stories},
      '/me/v1/auth/email-challenges':{id:randomUUID(),expires:Date.now()+600000},
      '/me/v1/auth/email-sessions':{market:'SA',csrf:randomUUID(),display:randomUUID()},
      '/me/v1/state':{age:'DECLARED',consent:true,persona_version:1,personas:[{template:'nada'}],threads:[{id:randomUUID(),mode:'NO_MEMORY'}],turns:[]},
      '/me/v1/stories':{stories:[{storyKey:'star',revision:1,title:'HIDDEN <tag>',summary:'Hidden preview'}],
        role:'nada',live:false,remaining:5,settings:{revision:1,mode:'guided',replyLang:'auto'},consent:{allowed:false}},
      '/me/v1/story-roots':{lines:[]},
      '/me/v1/privacy/lock':{locked:true}
    }[path]
    assert.ok(data)
    return {ok:true,status:path.endsWith('sessions')?201:200,json:async()=>data}
  }
  if(stories)runInNewContext('(()=>{'+await source('story')+'})()',ctx)
  runInNewContext(await source('member'),ctx)
  const press=async key=>{
    const button={dataset:{do:key}}
    events.click({target:{closest:()=>button}})
    await settle()
  }
  await settle()
  await press('request')
  await press('verify')
  assert.equal(app.dataset.view,'chat')
  return {app,sent,press,finish:async()=>{resume();await settle()}}
}

test('B1 neither offers nor loads the extension, including a synthetic direct action',async()=>{
  const {app,sent,press}=await signedIn(false)
  assert.doesNotMatch(app.innerHTML,/data-do="b2-open"/)
  await press('b2-open')
  assert.ok(!sent.some(([url])=>url.includes('stori')))
})

test('B2 reads the catalogue only on demand, through the current display, and escapes titles',async()=>{
  const {app,sent,press,finish}=await signedIn(true)
  assert.match(app.innerHTML,/data-do="b2-open"/)
  assert.equal(sent.at(-1)[0],'/me/v1/state')
  await press('b2-open')
  const [path,{headers}]=sent.at(-1)
  assert.equal(path,'/me/v1/stories')
  assert.equal(headers['X-SA-Locale'],'ar-SA')
  assert.equal(headers['X-SA-Display'],sent.find(([url])=>url.endsWith('/state'))[1].headers['X-SA-Display'])
  await finish()
  assert.match(app.innerHTML,/HIDDEN &lt;tag&gt;/)
  assert.doesNotMatch(app.innerHTML,/<tag>/)
})

test('a late B2 response cannot repaint the private screen after Hide',async()=>{
  const {app,press,finish}=await signedIn(true)
  await press('b2-open')
  await press('hide')
  await finish()
  assert.equal(app.dataset.view,'login')
  assert.match(app.innerHTML,/name="email"/)
  assert.doesNotMatch(app.innerHTML,/HIDDEN|preview|b2-|data-do="resume"|الشاشة مخفية/i)
})

test('B2 download admits only the retained story projection while B1 rejects it',async()=>{
  const {b2,base}=runInNewContext(await source('story')+'\n'+await source('member')+
    '\n;({b2:globalThis.qiyuB2({app:{addEventListener(){}},uuid,roles}),base:exportCopy})',{})
  const item={id:randomUUID(),rootId:randomUUID(),storyKey:'shop',role:'leen',status:'active',
    expires:Date.now()+3600000,alias:'Raindrop',lines:[{who:'me',text:'A synthetic line.'}]}
  const input={version:'me-sa-v1',cutoff:Date.now(),personas:[],turns:[],preferences:[],candidates:[],consents:[],rights:[],
    manifest:{chat:'included',complaints:'separate_review',risk:'separate_review',story:'included'},stories:[item]}
  assert.equal(base(input),undefined)
  assert.equal(b2.exportCopy(input,base).stories[0],item)
  assert.equal(b2.exportCopy({...input,stories:[{...item,instructions:'internal'}]},base),undefined)
  assert.equal(b2.exportCopy({...input,stories:[{...item,lines:[{who:'me',text:'x',metadata:{}}]}]},base),undefined)
  assert.equal(b2.exportCopy({...input,stories:[{...item,role:'non-member'}]},base),undefined)
})
