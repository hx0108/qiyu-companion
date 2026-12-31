import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {canonicalEmail,registeredEmailIndex,createRegisteredIdentity,provisionRegisteredIdentity} from '../src/registered-identity.mjs'
import {createIdentity} from '../src/identity.mjs'
import {deliverVerification} from '../src/verification-mail.mjs'

test('ME-02 · registered addresses preserve recipient tags and dots and handle international domains',()=>{
  assert.equal(canonicalEmail('Noor.M+Garden@ExAmple.org'),'noor.m+garden@example.org')
  const arabic=canonicalEmail('mail@مثال.السعودية')
  assert.match(arabic,/^mail@xn--[a-z0-9-]+\.xn--[a-z0-9-]+$/)
  assert.equal(canonicalEmail(arabic),arabic)
  const longest='a'.repeat(64)+'@'+'b'.repeat(63)+'.'+'c'.repeat(63)+'.'+'d'.repeat(61)
  assert.equal(canonicalEmail(longest),longest)
  assert.throws(()=>canonicalEmail(longest+'d'),/INVALID/)
})

test('ME-02 · reject malformed, synthetic, ambiguous and multi-recipient forms before lookup',()=>{
  for(const address of [null,{},'a','x@example.invalid','guest1@EXAMPLE.INVALID','a@localhost','x@127.0.0.1',
    'x@bad.test','a@-example.org','a@bad-.org','@example.org','a..b@example.org','.x@example.org',
    'x.@example.org','x@example..org','x@example.org.','a@b@example.org','n <n@example.org>',
    'a@example.org,b@example.org','a@example.org\n','a@example.org\r\nBcc:b@example.org','a@example.org/path',
    'a@example.org:443','a@example.org%00','a@exa\u202Emple.org','a'.repeat(65)+'@example.org',
    'a@'+'b'.repeat(64)+'.org'])assert.throws(()=>canonicalEmail(address),/INVALID/)
})

test('ME-01 · the account index is specific to market, site, key and exact canonical mailbox',()=>{
  const secret=randomBytes(32),realm=randomUUID(),email='One+work@example.org'
  const index=registeredEmailIndex(secret,email,realm)
  assert.match(index,/^[a-f0-9]{64}$/)
  assert.equal(registeredEmailIndex(secret,email.toUpperCase(),realm),index)
  assert.notEqual(registeredEmailIndex(secret,'one@example.org',realm),index)
  assert.notEqual(registeredEmailIndex(secret,email,randomUUID()),index)
  assert.notEqual(registeredEmailIndex(randomBytes(32),email,realm),index)
  assert.throws(()=>registeredEmailIndex(Buffer.alloc(8),email,realm),/REGISTRATION_BINDING/)
  assert.throws(()=>registeredEmailIndex(secret,email,'SA'),/REGISTRATION_BINDING/)
})

test('ME-02 · empty or repeated invitations, sixth address and unbound runtime fail without storage access',async()=>{
  const secret=randomBytes(32),first='one@example.org'
  const config={secret,emails:[first],expires:Date.now()+86400000,batch:'SA-01'}
  const admin={connect:()=>{throw Error('UNEXPECTED_WRITE')}}
  for(const bad of [{emails:[]},{emails:[first,first.toUpperCase()]},{emails:[first,'unknown@example.invalid']},
    {emails:Array.from({length:6},(_,i)=>'user'+i+'@example.org')},{batch:first},{expires:0},{expires:null}]){
    await assert.rejects(provisionRegisteredIdentity({...config,admin,...bad}),/REGISTRATION_COHORT|INVALID/)
  }
  await assert.rejects(createRegisteredIdentity({stores:{},secret,realm:randomUUID()}),/REGISTRATION_BINDING/)
  await assert.rejects(createRegisteredIdentity({secret,realm:randomUUID(),deliver:()=>{},mailbox:()=>{}}),/REGISTRATION_BINDING/)
})

test('ME-01 · existing test-only entry points keep rejecting non-fixture identities',async()=>{
  const auth=createIdentity({stores:{},secret:randomBytes(32),deliver:()=>{},canonicalEmail})
  const email='one@example.org'
  await assert.rejects(auth.invite(email),/SYNTHETIC_ONLY/)
  await assert.rejects(auth.challenge(email),/SYNTHETIC_ONLY/)
  await assert.rejects(deliverVerification({id:randomUUID(),to:email,code:'000111',locale:'en'},async()=>{}),/SYNTHETIC_ONLY/)
})
