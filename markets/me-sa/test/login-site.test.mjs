import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {localRealm} from '../src/isolation.mjs'
import {attachLoginSite,activateLogin} from '../src/login-site.mjs'
import {emailIndex} from '../src/identity.mjs'

test('C5 only an explicit isolated SA test profile can be attached',async()=>{
  const seed=randomBytes(32),profile={...localRealm,realm:randomUUID()},stores={}
  for(const key of Object.keys(profile)){
    assert.throws(()=>attachLoginSite(stores,{...profile,[key]:'different'},seed),/LOGIN_BINDING/)
  }
  for(const other of [undefined,null,Buffer.alloc(16),'not-a-seed']){
    assert.throws(()=>attachLoginSite(stores,profile,other),/LOGIN_BINDING/)
  }
  assert.throws(()=>attachLoginSite(stores,{...profile,legacy:true},seed),/LOGIN_BINDING/)
  await assert.rejects(activateLogin(stores,profile.realm,'MAIL'),/LOGIN_BINDING/)
  attachLoginSite(stores,profile,seed)
  assert.throws(()=>attachLoginSite(stores,profile,seed),/LOGIN_BINDING/)
  await assert.rejects(activateLogin(stores,randomUUID(),'MAIL'),/LOGIN_BINDING/)
  assert.equal(Object.keys(stores).length,0)
})

test('C5 email, page, CSRF and provision commitments remain distinct and follow the site across processes',async()=>{
  async function create(seed,realm){
    const stores={ops:{query:async()=>({rows:[{status:'ATTACHED'}]})}}
    const {proof,cohortProof}=attachLoginSite(stores,{...localRealm,realm},seed)
    const {secret,displayKey,csrf}=await activateLogin(stores,realm,'MAIL')
    const index=emailIndex(secret,'guest1@example.invalid')
    assert.ok(index===emailIndex(secret,'GUEST1@example.invalid'))
    const values=[proof,cohortProof,csrf,secret.toString('hex'),displayKey.toString('hex'),index]
    assert.equal(new Set(values).size,values.length)
    return values
  }
  const key=randomBytes(32),realm=randomUUID()
  const a=await create(key,realm),b=await create(key,realm)
  assert.ok(a.every((x,i)=>x===b[i]))
  for(const other of [await create(key,randomUUID()),await create(randomBytes(32),realm)]){
    assert.ok(other.every(x=>!a.includes(x)))
  }
})

test('C5 only explicit acceptance by the bound store can start the inbox',async()=>{
  const realm=randomUUID()
  for(const rows of [[],[{}],[{status:'UNKNOWN'}]]){
    const stores={ops:{query:async()=>({rows})}}
    attachLoginSite(stores,{...localRealm,realm},randomBytes(32))
    await assert.rejects(activateLogin(stores,realm,'MAIL'),/LOGIN_BINDING/)
  }
})
