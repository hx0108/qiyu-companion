import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {Webhook} from 'svix'
import {verifyResendEvent} from '../src/resend-feedback.mjs'

const secret='whsec_'+randomBytes(32).toString('base64')
const id=randomUUID(),tag=randomBytes(24).toString('hex')
const data={email_id:id,from:'Qiyu <verify@auth.me.qualisense.top>',tags:{sa_delivery:tag},
  to:['recipient@example.invalid'],subject:'Private content',bounce:{message:'Private detail'}}
function signed(type='email.bounced',fields={},offset=0){
  const body=Buffer.from(JSON.stringify({type,data:{...data,...fields}},null,2))
  const key='msg_'+randomBytes(10).toString('hex'),stamp=new Date(Date.now()+offset)
  return [body,{'svix-id':key,'svix-timestamp':String(Math.floor(+stamp/1000)),
    'svix-signature':new Webhook(secret).sign(key,stamp,body.toString())}]
}
const verify=(...args)=>verifyResendEvent(secret,...args)
test('verified event projects only two opaque digests and a permitted state',()=>{
  for(const state of ['BOUNCED','FAILED','SUPPRESSED','COMPLAINED','DELIVERED']){
    const event=verify(...signed('email.'+state.toLowerCase()))
    assert.deepEqual(Object.keys(event).sort(),['messageKey','state','tagKey'])
    assert.equal(event.state,state)
    assert.match(event.messageKey,/^[a-f0-9]{64}$/)
    assert.match(event.tagKey,/^[a-f0-9]{64}$/)
    assert.ok(!JSON.stringify(event).includes(tag))
    assert.deepEqual(verify(...signed('email.'+state.toLowerCase(),{from:'verify@auth.me.qualisense.top'})),event)
  }
})
test('raw bytes, signature headers, secret and time must agree before trusting fields',()=>{
  const [body,headers]=signed()
  assert.throws(()=>verify(Buffer.from(JSON.stringify(JSON.parse(body))),headers),/SIGNATURE/)
  assert.throws(()=>verifyResendEvent('whsec_'+randomBytes(32).toString('base64'),body,headers),/SIGNATURE/)
  for(const name of Object.keys(headers)){
    assert.throws(()=>verify(body,{...headers,[name]:undefined}),/SIGNATURE/)
    assert.throws(()=>verify(body,{...headers,[name]:[headers[name],headers[name]]}),/SIGNATURE/)
  }
  for(const late of [-360000,360000])assert.throws(()=>verify(...signed('email.bounced',{},late)),/SIGNATURE/)
  assert.throws(()=>verifyResendEvent('re_'+randomUUID(),body,headers),/CONFIG/)
  assert.throws(()=>verify(Buffer.alloc(65537),headers),/BODY/)
  assert.throws(()=>verify(Buffer.from([255]),headers),/BODY/)
  assert.equal(verify(body,{...headers,'svix-signature':'v1,AAAA '+headers['svix-signature']}).state,'BOUNCED')
})
test('unrelated signed traffic cannot change authentication, even with a matching address',()=>{
  for(const type of ['email.sent','email.delivery_delayed','email.opened','email.received','constructor'])
    assert.equal(verify(...signed(type)),null)
  for(const fields of [{from:'Other <verify@auth.me.qualisense.top.example.org>'},{tags:{}},{tags:{sa_delivery:id}}])
    assert.equal(verify(...signed('email.bounced',fields)),null)
  assert.throws(()=>verify(...signed('email.failed',{email_id:'bad'})),/EVENT/)
})
