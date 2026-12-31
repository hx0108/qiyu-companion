import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {verificationEmail} from '../src/verification-mail.mjs'
import {cohortMailbox,isCohortMailbox} from '../src/resend-mail.mjs'

const db={},signal=new AbortController().signal
const sample={id:randomUUID(),to:'guest1@example.invalid',message:verificationEmail('en','123456')}
const response=()=>Response.json({id:randomUUID()})
const tag=()=>[{name:'sa_delivery',value:randomBytes(24).toString('hex')}]
const feedback={prepare:tag,bind:()=>true}

test('no provider fallback, real recipient, edited payload or cross-site mailbox',async()=>{
  let calls=0
  for(const option of [null,undefined,globalThis.fetch])assert.throws(()=>cohortMailbox(db,feedback,option),/MAIL_CONFIG/)
  const send=cohortMailbox(db,feedback,async()=>{calls++;return response()})
  assert.ok(isCohortMailbox(send,db))
  assert.throws(()=>isCohortMailbox(send,{}),/MAIL_SITE/)
  for(const patch of [{to:'guest6@example.invalid'},{to:'recipient@example.org'},{cc:sample.to},
    {message:{...sample.message,subject:'changed'}},{id:'invalid'}]){
    await assert.rejects(send({...sample,...patch},signal),/SYNTHETIC_ONLY/)
  }
  assert.equal((await send(sample,AbortSignal.abort())).state,'UNKNOWN')
  assert.equal(calls,0)
})
test('a provider receipt cannot enable a code without local correlation, no automatic retry',async()=>{
  let calls=0
  for(const failed of [{prepare:()=>{throw Error('unbound')}},{bind:()=>false},{bind:()=>{throw Error('mismatched')}}]){
    const send=cohortMailbox(db,{...feedback,...failed},async()=>{calls++;return response()})
    assert.deepEqual(await send(sample,signal),{id:sample.id,state:'UNKNOWN'})
  }
  assert.equal(calls,2)
})
