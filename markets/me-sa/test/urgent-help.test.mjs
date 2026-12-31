// Exercise the actual lab module and its delegated click handlers, with a deliberately held transport.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {runInNewContext} from 'node:vm'
const code=await readFile(new URL('../web/lab.mjs',import.meta.url),'utf8')
const starters=[['يوم ☕','A day ☕'],['قصة','Story'],['رأي','Advice']]
async function phone(locale,empty=false){
  const events={},headers=new Set(),network=[]
  const input={value:'1',checked:true}
  const main={dataset:{},innerHTML:'',focus(){},replaceChildren(){this.innerHTML=''},
    querySelector:q=>q==='input[type=email]'?{value:'guest1@example.invalid'}:input,addEventListener:(k,f)=>{events[k]=f},
    setAttribute:k=>headers.add(k),removeAttribute:k=>headers.delete(k)}
  const answer=(payload,status=200)=>({status,ok:status<400,json:async()=>payload})
  const delayed=Promise.withResolvers()
  const state={age:'VERIFIED',consent:true,personas:[{template:'leen'}],style:{reply:'FOLLOW'},threads:[{id:'r',mode:'NO_MEMORY'}],
    turns:[{thread:'r',body:'synthetic-private',reply:'sample'}],assets:[],candidates:[]}
  if(empty)state.turns=[]
  const fetch=async(url,opts)=>{
    const path=url.slice('/me/v1'.length)
    const id=opts.body&&JSON.parse(opts.body).id
    network.push(path.endsWith('/messages')?{path,...JSON.parse(opts.body)}:{path,id})
    if(path==='/bootstrap')return answer({market:'SA',environment:'SYNTHETIC',starters,samples:Array.from({length:10},(_,i)=>['a'+i,'e'+i])})
    if(path==='/auth/email-challenges')return answer({labCode:'012345',expires:Date.now()+600000})
    if(path==='/auth/email-sessions')return answer({display:'fixture'})
    if(path==='/state')return answer(state)
    if(path.endsWith('/messages'))return delayed.promise
    if(path==='/privacy/lock')return answer({locked:true})
    if(path==='/turns/cancel')return answer({id,state:'CANCELLED'})
    if(path.startsWith('/turns/'))return answer({id:path.split('/').at(-1),state:'CANCELLED'})
    if(path==='/entitlements')return answer({remainingRounds:80,remainingInput:80000})
    throw Error('Unexpected network operation')
  }
  await runInNewContext('(async()=>{'+code+'\n})()',{
    fetch,crypto:{randomUUID},AbortSignal,setInterval(){},addEventListener(){},
    document:{querySelector:()=>main,documentElement:{},addEventListener(){}},
    BroadcastChannel:class {postMessage(){}}
  })
  const click=key=>events.click({target:{closest:()=>({dataset:{do:key}})}})
  for(const k of [...(locale==='en'?['locale']:[]),'start','request','fill','verify','chat'])await click(k)
  assert.equal(main.dataset.view,'chat')
  return {main,network,click,headers,delayed,answer}
}
for(const locale of ['ar','en']){
  test(locale+' · choosing a starter never sends, switching interface preserves the text and two taps send only once',async()=>{
    const {main,click,network,delayed,answer}=await phone(locale,true)
    const n=network.length
    const selected=starters[1][locale==='ar'?0:1]
    assert.match(main.innerHTML,/data-do="starter-0"/)
    assert.doesNotMatch(main.innerHTML,/data-do="send-draft"/)
    await click('starter-2')
    await click('starter-1')
    await click('locale')
    assert.equal(network.length,n)
    assert.ok(main.innerHTML.includes('>'+selected+'</output>'))
    const pending=click('send-draft')
    await click('send-draft')
    assert.equal(network.length,n+1)
    assert.equal(network.at(-1).text,selected)
    assert.equal(network.at(-1).language,locale)
    assert.doesNotMatch(main.innerHTML,/data-do="send-draft"/)
    delayed.resolve(answer({id:network.at(-1).id,state:'COMMITTED'}))
    await pending
    assert.equal(network.filter(x=>x.path.endsWith('/messages')).length,1)
  })
  test(locale+' · a cleared draft, help interruption or hide cannot leak or silently submit a starter',async()=>{
    const {main,click,network}=await phone(locale,true)
    const sent=()=>network.filter(x=>x.path.endsWith('/messages')).length
    await click('starter-0')
    assert.match(main.innerHTML,/<output/)
    await click('clear-draft')
    assert.doesNotMatch(main.innerHTML,/<output/)
    await click('send-draft')
    assert.equal(sent(),0)
    await click('starter-0')
    assert.match(main.innerHTML,/<output/)
    await click('help')
    assert.doesNotMatch(main.innerHTML,/<output/)
    await click('back')
    assert.doesNotMatch(main.innerHTML,/data-do="send-draft"/)
    await click('starter-0')
    assert.match(main.innerHTML,/<output/)
    await click('hide')
    assert.equal(main.dataset.view,'private')
    assert.doesNotMatch(main.innerHTML,/<output|data-do="starter-/)
    assert.equal(sent(),0)
  })
  test(locale+' · cancel while waiting uses the original turn once and ignores a late transport response',async()=>{
    const {main,click,network,delayed,answer}=await phone(locale)
    const sending=click('sample4')
    const first=network.at(-1)
    assert.match(main.innerHTML,/data-do="cancel-turn"/)
    await click('cancel-turn')
    const chosen=network.filter(r=>r.path==='/turns/cancel')
    assert.deepEqual(chosen,[{path:'/turns/cancel',id:first.id}])
    assert.ok(network.some(x=>x.path==='/turns/'+first.id))
    assert.match(main.innerHTML,locale==='en'?/Cancelled/:/أُلغي/)
    delayed.resolve(answer({id:first.id,state:'COMMITTED'}))
    await sending
    assert.match(main.innerHTML,locale==='en'?/Cancelled/:/أُلغي/)
    assert.equal(network.filter(x=>x.path.endsWith('/messages')).length,1)
  })
  test(locale+' · a service outage must not erase the local danger prompt',async()=>{
    const {main,click,delayed,answer}=await phone(locale)
    const sending=click('sample7')
    delayed.resolve(answer({code:'SERVICE_DOWN'},503))
    await sending
    assert.match(main.innerHTML,locale==='en'?/safe to read/:/الآمن قراءة/)
    await click('help')
    assert.equal(main.dataset.view,'help')
  })
  test(locale+' · urgent help interrupts a slow chat without a network call, late content or resubmission',async()=>{
    const {main,network,click,headers,delayed,answer}=await phone(locale)
    const sending=click('sample4')
    const latest=network.at(-1)
    assert.equal(latest.path,'/conversations/r/messages')
    assert.ok(headers.has('aria-busy'))
    await click('help')
    assert.equal(main.dataset.view,'help')
    assert.ok(!headers.has('aria-busy'))
    assert.equal(network.at(-1),latest)
    assert.doesNotMatch(main.innerHTML,/synthetic-private/)
    assert.match(main.innerHTML,/guest-UNSAFE_MAIL/)
    delayed.resolve(answer({id:latest.id,state:'COMMITTED'}))
    await sending
    assert.equal(main.dataset.view,'help')
    assert.equal(network.at(-1),latest)
    await click('back')
    assert.match(main.innerHTML,/data-do="check-turn"/)
    await click('check-turn')
    assert.ok(network.some(x=>x.path==='/turns/'+latest.id))
    assert.equal(network.filter(x=>x.path.endsWith('/messages')).length,1)
  })
  test(locale+' · direct danger sample shows local guidance before the request resolves and stays concealed on exit',async()=>{
    const {main,click,network,delayed,answer}=await phone(locale)
    const sending=click('sample7')
    const latest=network.at(-1)
    assert.match(main.innerHTML,locale==='en'?/safe to read/:/الآمن قراءة/)
    await click('hide')
    assert.equal(main.dataset.view,'private')
    delayed.resolve(answer({id:latest.id,state:'BLOCKED',reason:'SAFETY'}))
    await sending
    assert.equal(main.dataset.view,'private')
    assert.doesNotMatch(main.innerHTML,/synthetic-private|data-do="sample/)
  })
}
