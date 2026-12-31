import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {verificationEmail,deliverVerification,networkSource} from '../src/verification-mail.mjs'

test('ME-13 · both languages isolate six digits and keep private information out of mail previews',()=>{
  for(const locale of ['ar-SA','en']){
    const msg=verificationEmail(locale,'012345')
    assert.match(msg.html,locale==='ar-SA'?/dir="rtl"/:/dir="ltr"/)
    assert.match(msg.html,/<bdi dir="ltr">012345<\/bdi>/)
    assert.ok(msg.text.includes('\u2066012345\u2069'))
    assert.ok(!/012345|@|http|chat|companion|دردشة|رفيقة/i.test(msg.subject+msg.preview))
    assert.ok(!/https?:|<img|<a |<script|<form/i.test(msg.html))
    assert.ok(msg.subject&&msg.preview&&msg.text.includes('10'))
  }
  for(const locale of ['ar','zh','en\r\nBcc:',''])assert.throws(()=>verificationEmail(locale,'123456'))
  for(const code of [123456,'123456\n','<img>','\u200f123456','12345','1234567'])assert.throws(()=>verificationEmail('en',code))
})
test('ME-02 · canonicalize trusted socket addresses, including mapped IPv4, without using client headers',()=>{
  assert.equal(networkSource('::ffff:192.0.2.1'),networkSource('192.0.2.1'))
  assert.equal(networkSource('::FFFF:c000:201'),networkSource('192.0.2.1'))
  assert.equal(networkSource('2001:db8::1'),networkSource('2001:0DB8:0000:0:0:0:0:1'))
  assert.notEqual(networkSource('2001:db8::1'),networkSource('2001:db8::2'))
  for(const x of ['unknown','127.0.0.1, 192.0.2.1','127.0.0.1:443','fe80::1%1','',null])assert.throws(()=>networkSource(x))
})
test('ME-02 · malformed, delayed and mismatched mail responses never imply acceptance or trigger retries',async()=>{
  const id=randomUUID(),input={to:'guest1@example.invalid',id,locale:'en',code:'012345'}
  let calls=0
  const deliver=send=>deliverVerification(input,async (envelope,signal)=>{
    calls++
    assert.deepEqual(Object.keys(envelope).sort(),['id','message','to'])
    return send(envelope,signal)
  },100)
  for(const result of [{id,state:'ACCEPTED'},{id,state:'REJECTED'},{id,state:'BOUNCED'}]){
    assert.equal(await deliver(()=>result),result.state)
  }
  for(const wrong of [undefined,null,{}, {id:randomUUID(),state:'ACCEPTED'},{id,state:'ACCEPTED',extra:true},{id,state:'DELIVERED'}]){
    assert.equal(await deliver(()=>wrong),'UNKNOWN')
  }
  assert.equal(await deliver(()=>{throw Error('sensitive transport details')}),'UNKNOWN')
  let stopped=false
  assert.equal(await deliver((_,signal)=>new Promise(()=>signal.addEventListener('abort',()=>{stopped=true}))),'UNKNOWN')
  assert.ok(stopped)
  assert.equal(calls,11)
  for(const to of ['person@example.com','guest1@example.invalid\r\nBcc:more','guest1@example.invalid\n']){
    await assert.rejects(deliverVerification({...input,to},()=>{calls++}))
  }
  assert.equal(calls,11)
})
