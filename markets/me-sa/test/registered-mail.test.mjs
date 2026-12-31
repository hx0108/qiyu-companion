import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {createRegisteredMailbox} from '../src/registered-mail.mjs'
import {canonicalEmail} from '../src/registered-identity.mjs'
import {verificationEmail} from '../src/verification-mail.mjs'

const address='Noor+account@example.org'
const sample=(locale='en',to=address)=>({id:randomUUID(),to,message:verificationEmail(locale,'042917')})
const signal=new AbortController().signal
const tag=()=>[{name:'sa_delivery',value:randomBytes(24).toString('hex')}]
const ok=()=>Response.json({id:randomUUID()})
const make=(post,overrides={})=>createRegisteredMailbox({feedback:{prepare:tag,bind:()=>true,...overrides},post})
const unknown=mail=>({id:mail.id,state:'UNKNOWN'})

test('no credential lookup, default network or alternate recipient configuration',async()=>{
  const feedback={prepare:tag,bind:()=>true}
  for(const config of [undefined,null,{post:ok},{feedback},{feedback,post:globalThis.fetch},{feedback,post:ok,grant:'unused'},
    {feedback:{prepare:tag},post:ok},{feedback,post:ok,recipient:address}]){
    assert.throws(()=>createRegisteredMailbox(config),/MAIL_CONFIG/)
  }
  let calls=0
  const send=make(()=>{calls++;return ok()},{prepare:()=>{calls++;return tag()}})
  const mail=sample()
  for(const patch of [{id:'invalid'},{to:'guest1@example.invalid'},{to:'x@example.org,other@example.org'},
    {cc:address},{message:{...mail.message,html:'edited'}},{message:{...mail.message,subject:'edited'}},
    {message:{...mail.message,preview:'edited'}},{message:{...mail.message,text:'edited'}}]){
    await assert.rejects(send({...mail,...patch},signal),/INVALID/)
  }
  assert.deepEqual(await send(mail,AbortSignal.abort()),unknown(mail))
  assert.equal(calls,0)
})

test('explicit per-request delivery preserves the exact Arabic and English templates without exposing account identifiers',async()=>{
  const out=[],refs=[],tags=new Map()
  const send=make(async(url,options)=>{
    const receipt=randomUUID()
    out.push({url,options,receipt})
    return Response.json({id:receipt})
  },{prepare:id=>{const result=tag();tags.set(id,result);return result},bind:(id,receipt)=>{refs.push([id,receipt]);return true}})
  for(const item of [sample(),sample('ar-SA','operator@مثال.السعودية'),sample()]){
    const result=await send(item,signal)
    assert.deepEqual(result,{id:item.id,state:'ACCEPTED'})
    const {url,options,receipt}=out.at(-1)
    assert.equal(url,'https://api.resend.com/emails')
    assert.equal(options.method,'POST')
    assert.equal(options.redirect,'error')
    assert.equal(options.signal,signal)
    assert.deepEqual(Object.keys(options.headers).sort(),['Content-Type','Idempotency-Key'])
    const {subject,text,html}=item.message
    assert.deepEqual(JSON.parse(options.body),{from:'Qiyu <verify@auth.me.qualisense.top>',to:[canonicalEmail(item.to)],
      subject,text,html,tags:tags.get(item.id)})
    assert.ok(!JSON.stringify(options).includes(item.id))
    assert.deepEqual(refs.at(-1),[item.id,receipt])
  }
  assert.equal(new Set(out.map(x=>x.options.headers['Idempotency-Key'])).size,3)
})

test('concurrent duplicates, later retries and mutation during reservation cannot cause another delivery',async()=>{
  const reserved=new Set(),barrier=Promise.withResolvers()
  const original=sample()
  let calls=0,body
  const send=make(async(_,request)=>{calls++;body=request.body;return ok()},{prepare:async id=>{
    if(reserved.has(id))throw Error('DELIVERY_BINDING')
    reserved.add(id)
    await barrier.promise
    return tag()
  }})
  const item=structuredClone(original)
  const first=send(item,signal),second=send(original,signal)
  item.message.subject='edited'
  item.to='other@example.org'
  barrier.resolve()
  assert.deepEqual(await first,{id:original.id,state:'ACCEPTED'})
  assert.deepEqual(await second,unknown(original))
  assert.deepEqual(await send(original,signal),unknown(original))
  assert.equal(calls,1)
  assert.deepEqual(JSON.parse(body).to,[canonicalEmail(address)])
  assert.equal(JSON.parse(body).subject,original.message.subject)
})

test('invalid correlation, provider failure and timeout never enable login or trigger a retry',async()=>{
  const mail=sample()
  let calls=0
  const post=async()=>{calls++;return ok()}
  for(const value of [undefined,[],tag().concat(tag()),[{name:'secret',value:'x'}],[{...tag()[0],extra:true}]])
    assert.deepEqual(await make(post,{prepare:()=>value})(mail,signal),unknown(mail))
  assert.equal(calls,0)
  for(const bind of [()=>false,()=>{throw Error(address)}]){
    assert.deepEqual(await make(post,{bind})(mail,signal),unknown(mail))
  }
  assert.equal(calls,2)
  for(const status of [401,403,408,409,503]){
    const send=make(()=>new Response('',{status}))
    assert.deepEqual(await send(mail,signal),{id:mail.id,state:[401,403].includes(status)?'REJECTED':'UNKNOWN'})
  }
  for(const bad of [()=>Response.json({id:'bad'}),()=>{throw Error(address)},()=>new Response('bad json')])
    assert.deepEqual(await make(bad)(mail,signal),unknown(mail))
  const ctl=new AbortController()
  const late=make(post,{bind:()=>{ctl.abort();return true}})
  assert.deepEqual(await late(mail,ctl.signal),unknown(mail))
  assert.equal(calls,3)
})
