import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp,readdir,readFile,unlink,rmdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {verificationEmail} from '../src/verification-mail.mjs'
import {ownerTrial,claimGrant,resendPost} from '../src/resend-owner.mjs'

test('the key is sent once, only to the fixed HTTPS endpoint without redirects',async()=>{
  const key='re_'+randomUUID(),url='https://api.resend.com/emails'
  const options={method:'POST',redirect:'error',headers:{}}
  assert.throws(()=>resendPost('not-a-key'),/OWNER_KEY/)
  let calls=0
  const post=resendPost(key,async(target,init)=>{
    calls++
    assert.equal(target,url)
    assert.ok(init.headers.Authorization==='Bearer '+key)
    return Response.json({id:randomUUID()})
  })
  assert.throws(()=>post('https://example.org',options),/OWNER_TRANSPORT/)
  assert.throws(()=>post(url,{...options,redirect:'follow'}),/OWNER_TRANSPORT/)
  assert.throws(()=>post(url,{...options,method:'GET'}),/OWNER_TRANSPORT/)
  await post(url,options)
  assert.throws(()=>post(url,options),/OWNER_TRANSPORT/)
  assert.equal(calls,1)
  assert.deepEqual(options.headers,{})
})

const recipient='owner+sa@example.org'
const sample=(locale='en')=>({id:randomUUID(),to:'guest1@example.invalid',message:verificationEmail(locale,'042916')})
const make=(post,changes={})=>ownerTrial({recipient,post,claim:async()=>true,...changes})
const ok=()=>Response.json({id:randomUUID()})
const signal=new AbortController().signal

for(const locale of ['ar-SA','en'])test('Resend uses the approved sender and one fixed recipient for '+locale,async()=>{
  let calls=0,seen
  const trial=make(async(url,options)=>{calls++;seen={url,options};return ok()})
  const mail=sample(locale)
  assert.equal(trial.alias(recipient.toUpperCase()),mail.to)
  for(const value of [mail.to,'other@example.org',recipient+',x@example.org',null])assert.throws(()=>trial.alias(value),/OWNER_ADDRESS/)
  const [a,b]=await Promise.all([trial.mailbox(mail,signal),trial.mailbox(sample(),signal)])
  assert.deepEqual(a,{id:mail.id,state:'ACCEPTED'})
  assert.equal(b.state,'REJECTED')
  assert.equal(calls,1)
  assert.equal(seen.url,'https://api.resend.com/emails')
  const {method,headers,redirect,body}=seen.options
  assert.equal(method,'POST')
  assert.equal(redirect,'error')
  assert.deepEqual(JSON.parse(body),{from:'Qiyu <verify@auth.me.qualisense.top>',to:[recipient],
    subject:mail.message.subject,html:mail.message.html,text:mail.message.text})
  assert.ok(headers['Idempotency-Key']&&!JSON.stringify(seen).includes(mail.id))
  assert.ok(!JSON.stringify(trial).includes(recipient))
})

test('no request or grant consumption before an exact template or after cancellation',async()=>{
  let calls=0
  const trial=make(()=>{calls++},{claim:()=>{calls++;return true}})
  const mail=sample()
  for(const changes of [{id:'bad'},{to:'guest2@example.invalid'},{to:recipient},{bcc:recipient},
    {message:{...mail.message,text:'invalid'}},{message:{...mail.message,html:'other'}}]){
    await assert.rejects(trial.mailbox({...mail,...changes},signal),/OWNER_MESSAGE/)
  }
  for(const address of ['','guest1@example.invalid','X <x@example.org>','a@example.org\r\nBcc:y@z.org',
    'a@example.org,b@example.org','..bad@example.org','a@localhost','owner@a..org',null]){
    assert.throws(()=>make(ok,{recipient:address}),/OWNER_ADDRESS/)
  }
  assert.equal((await trial.mailbox(mail,AbortSignal.abort())).state,'UNKNOWN')
  assert.equal(calls,0)
})

test('refusal, malformed success, ambiguous status and timeout never issue a working code or retry',async()=>{
  for(const [reply,state] of [
    [()=>Response.json({message:recipient},{status:403}),'REJECTED'],
    [()=>new Response(null,{status:429}),'REJECTED'],
    [()=>Response.json({id:'wrong'}),'UNKNOWN'],
    [()=>new Response('invalid'),'UNKNOWN'],
    [()=>Response.json({id:randomUUID()},{status:409}),'UNKNOWN'],
    [()=>new Response(null,{status:503}),'UNKNOWN'],
    [()=>{throw Error(recipient)},'UNKNOWN']
  ]){
    let count=0
    const trial=make(async()=>{count++;return reply()})
    const m=sample()
    assert.deepEqual(await trial.mailbox(m,signal),{id:m.id,state})
    assert.equal((await trial.mailbox(sample(),signal)).state,'REJECTED')
    assert.equal(count,1)
  }
  const abort=new AbortController()
  const delayed=make(async()=>{abort.abort();return ok()})
  assert.equal((await delayed.mailbox(sample(),abort.signal)).state,'UNKNOWN')
  let called=false
  const used=make(async()=>{called=true;return ok()},{claim:async()=>false})
  assert.equal((await used.mailbox(sample(),signal)).state,'REJECTED')
  assert.equal(called,false)
})

test('a durable exclusive reservation survives restart and stores no recipient, key or OTP',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sa-mail-quota-'))
  const path=join(dir,'used')
  try{
    const results=await Promise.all(Array.from({length:10},()=>claimGrant(path)))
    assert.equal(results.filter(Boolean).length,1)
    assert.equal(await claimGrant(path),false)
    assert.deepEqual(await readdir(dir),['used'])
    assert.equal((await readFile(path)).length,0)
  }finally{await unlink(path);await rmdir(dir)}
})
