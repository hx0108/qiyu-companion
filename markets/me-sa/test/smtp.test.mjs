import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {simpleParser} from 'mailparser'
import {composeSynthetic,createLocalSubmission} from '../src/smtp-submission.mjs'
import {verificationEmail} from '../src/verification-mail.mjs'

const fixture=(locale='en')=>({id:randomUUID(),to:'guest1@example.invalid',message:verificationEmail(locale,'074190')})
for(const locale of ['en','ar-SA'])test('SMTP '+locale+' carries the exact two templates and separates the login identifier',async()=>{
  const letter=fixture(locale),reference=randomUUID()
  const bytes=await composeSynthetic(letter,reference)
  const mail=await simpleParser(bytes)
  assert.equal(mail.headers.get('content-type').value,'multipart/alternative')
  assert.equal(mail.messageId,'<'+reference+'@sa.example.invalid>')
  assert.equal(mail.headers.get('content-language'),locale)
  assert.equal(mail.subject,letter.message.subject)
  assert.equal(mail.text.trimEnd(),letter.message.text)
  assert.equal(mail.html.trimEnd(),letter.message.html)
  assert.equal(mail.from.value[0].address,'verify@sa.example.invalid')
  assert.equal(mail.to.value[0].address,letter.to)
  assert.ok(!bytes.includes(letter.id))
  assert.ok(!mail.subject.includes('074190'))
  assert.ok(!mail.headers.has('x-verification-code'))
  assert.equal(mail.attachments.length,0)
})
test('SMTP blocks extra recipients, injected headers, altered templates and login ids reused as message ids',async()=>{
  const good=fixture()
  for(const patch of [{to:'guest6@example.invalid'},{to:'guest1@example.com'},{to:good.to+'\r\nBcc: x'},
    {cc:good.to},{id:'bad'},{message:{...good.message,subject:'other'}},{message:{...good.message,html:'<img>'}},
    {message:{...good.message,text:fixture('ar-SA').message.text}},{message:{...good.message,attachments:[]}}]){
    await assert.rejects(composeSynthetic({...good,...patch},randomUUID()),/SYNTHETIC_ONLY/)
  }
  for(const bad of [good.id,null,'invalid'])await assert.rejects(composeSynthetic(good,bad),/SYNTHETIC_ONLY/)
})
test('SMTP cannot configure a remote host, insecure TLS or reuse a cancelled request',async()=>{
  const profile={port:2500,ca:'test',pass:randomBytes(32).toString('hex')}
  for(const extras of [{host:'example.com'},{port:0},{port:465},{ca:''},{pass:''},{rejectUnauthorized:false}]){
    assert.throws(()=>createLocalSubmission({...profile,...extras}),/LOCAL_ONLY/)
  }
  const submit=createLocalSubmission(profile)
  assert.equal(await submit(fixture(),AbortSignal.abort(),randomUUID()),'UNKNOWN')
})
