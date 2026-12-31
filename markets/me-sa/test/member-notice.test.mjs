import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {runInNewContext} from 'node:vm'
import {randomUUID} from 'node:crypto'
import {notices,decision,noticesFor,validateDecision} from '../src/consent.mjs'

// In-memory test fixture only. Never imported by a running application.
const fixture=Object.freeze({version:'SA-PILOT-1',operator:'<QA & TEST>',contact:'notice@example.invalid',
  ar:'نص للاختبار فقط.',en:'Test notice only. <tag>'})
const source=(await readFile(new URL('../web/member.mjs',import.meta.url),'utf8')).replace(/^export /gm,'')
const settle=()=>new Promise(resolve=>setImmediate(resolve))

test('the production consent catalogue is bound to the displayed policy, locale and purpose',()=>{
  assert.equal(noticesFor(null),notices)
  const pilot=noticesFor(fixture)
  for(const purpose of Object.keys(notices))for(const locale of ['ar-SA','en']){
    const {version,notice,text}=pilot[purpose][locale]
    assert.equal(version,fixture.version)
    assert.match(notice,/^[a-f0-9]{64}$/)
    assert.doesNotMatch(text,/local trial|sample messages|تجربة محلية|الرسائل التجريبية/)
    for(const allowed of [true,false]){
      const choice={purpose,version,notice,locale,allowed,expected:0}
      validateDecision(choice,pilot)
      assert.throws(()=>validateDecision(choice),/VERSION/)
      assert.throws(()=>validateDecision(decision(purpose,allowed,0,locale),pilot),/VERSION/)
      assert.throws(()=>validateDecision({...choice,locale:locale==='en'?'ar-SA':'en'},pilot),/VERSION/)
      assert.throws(()=>validateDecision(choice,noticesFor({...fixture,operator:'Test changed'})),/VERSION/)
      const field=locale==='en'?'en':'ar'
      assert.throws(()=>validateDecision(choice,noticesFor({...fixture,[field]:fixture[field]+'!'})),/VERSION/)
    }
  }
  for(const field of Object.keys(fixture))assert.throws(()=>noticesFor({...fixture,[field]:''}))
})

async function page(bootstrap){
  const app={dataset:{},setAttribute(){},removeAttribute(){},querySelectorAll:()=>[],
    querySelector(query){return query==='[name="email"]'?{value:'test@example.invalid'}:
      query==='[name="code"]'?{value:'123456'}:null},
    addEventListener(event,cb){events[event]=cb}}
  const events={},paths=[]
  async function fetch(path){
    paths.push(path)
    const data={
      '/me/v1/bootstrap':{market:'SA',csrf:randomUUID(),...bootstrap},
      '/me/v1/auth/email-challenges':{id:randomUUID(),expires:Date.now()+600000},
      '/me/v1/auth/email-sessions':{market:'SA',csrf:randomUUID(),display:randomUUID()},
      '/me/v1/state':{age:'DECLARED',consent:false}
    }
    return {status:path.endsWith('email-sessions')?201:200,ok:true,json:async()=>data[path]}
  }
  runInNewContext(source,{document:{documentElement:{},querySelector:()=>app,addEventListener(){}},
    window:{addEventListener(){}},crypto:{randomUUID},fetch,AbortSignal,performance,setInterval(){}})
  await settle()
  return {app,paths,async press(key){
    assert.ok(app.innerHTML.includes('data-do="'+key+'"'))
    const button={dataset:{do:key}}
    if(['request','verify'].includes(key))events.submit({preventDefault(){},submitter:button})
    else events.click({target:{closest:()=>button}})
    await settle()
  }}
}

test('both languages show the operator, distinct accounts and processors before email. Chat remains optional after login',async()=>{
  const {app,paths,press}=await page({notices:noticesFor(fixture),disclosure:fixture})
  for(const language of ['ar','en']){
    if(language==='en')await press('language')
    const first=app.innerHTML.split('<input name="email"')[0]
    assert.ok(first.length<app.innerHTML.length)
    for(const token of ['&lt;QA &amp; TEST&gt;',fixture.contact,'Resend','OpenAI','<details',fixture.version,
      ...(language==='ar'?['السعودية','الولايات المتحدة','مستقل',fixture.ar]:
        ['Saudi Arabia','United States','separate','Test notice only. &lt;tag&gt;'])])
      assert.ok(first.includes(token),token)
    assert.doesNotMatch(first,/<QA|<tag>/)
  }
  assert.deepEqual(paths,['/me/v1/bootstrap'])
  await press('request')
  await press('verify')
  assert.equal(app.dataset.view,'consent')
  for(const token of ['OpenAI','withdraw','Not now','Agree to chat',fixture.contact,fixture.version])
    assert.ok(app.innerHTML.includes(token),token)
  assert.doesNotMatch(app.innerHTML,/lab-3|sample messages/)
  assert.ok(!paths.includes('/me/v1/consents'))
})

test('missing or inconsistent pilot evidence never renders the collection form and does not break lab mode',async()=>{
  const pilot=noticesFor(fixture)
  for(const payload of [{notices:pilot},{disclosure:fixture,notices},{disclosure:{...fixture,contact:''},notices:pilot}]){
    const {app,paths}=await page(payload)
    assert.doesNotMatch(app.innerHTML,/name="email"|data-do="request"/)
    assert.match(app.innerHTML,/data-do="help"/)
    assert.equal(paths.length,1)
  }
  const {app}=await page({notices})
  assert.match(app.innerHTML,/name="email"/)
  assert.doesNotMatch(app.innerHTML,/notice@example.invalid/)
})
