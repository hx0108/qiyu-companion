import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash,generateKeyPairSync,randomBytes,sign} from 'node:crypto'
import {createAgeGate,syntheticAgeSource} from '../src/age.mjs'
import {createAgeProvider,isAgeProvider,isAgeReference} from '../src/age-provider.mjs'
import {saApplicationHost} from '../src/site-host.mjs'

const {publicKey,privateKey}=generateKeyPairSync('ed25519')
const audience='https://'+saApplicationHost,issuer='https://age.provider.test',policy='sa-pilot-18-v4'
const issue=(claims,key=privateKey)=>({claims,signature:sign(null,Buffer.from(JSON.stringify(claims)),key).toString('base64url')})
const cfg={issuer,audience,policy,publicKey,attest:q=>issue({...q,decision:'VERIFIED'})}
const reference=()=>randomBytes(32).toString('base64url')
const closed={age:'REVIEW',unavailable:true}

test('independent age origin, Saudi audience, policy and pinned public key are required',()=>{
  const source=createAgeProvider(cfg)
  assert.ok(isAgeProvider(source)&&Object.isFrozen(source))
  assert.equal(isAgeProvider({...source}),false)
  assert.equal(isAgeProvider(syntheticAgeSource()),false)
  for(const patch of [{issuer:'http://age.provider.test'},{issuer:issuer+'/'},{issuer:issuer+'/check'},
    {issuer:'https://user@age.provider.test'},{issuer:'sa-local-check'},{issuer:audience},
    {issuer:'https://www.qualisense.top'},{audience:'ME-SA-SYNTHETIC'},{audience:audience+'/'},
    {audience:issuer},{policy:''},{policy:'SA-LAB-18-REVIEW-v1'},{policy:'review\nnew'},
    {publicKey:privateKey},{publicKey:{type:'public',asymmetricKeyType:'ed25519'}},
    {publicKey:generateKeyPairSync('ed448').publicKey},{attest:undefined},{override:true}]){
    assert.throws(()=>createAgeProvider({...cfg,...patch}),/AGE_PROVIDER_CONFIG/)
  }
})

test('browser assertions or lab fixtures cannot replace an opaque proof reference',async()=>{
  const ref=reference()
  let calls=0
  const check=createAgeGate(createAgeProvider({...cfg,attest:q=>{calls++;return cfg.attest(q)}}))
  assert.ok(isAgeReference(ref))
  for(const value of ['fixture-adult','fixture-minor','fixture-unknown','VERIFIED','2000-02-01',true,
    {decision:'VERIFIED'},{reference:ref},null,ref+'=',ref.slice(0,42),ref.slice(0,42)+'!']){
    assert.equal(isAgeReference(value),false)
    await assert.rejects(check(value),/AGE_REFERENCE/)
  }
  assert.equal(calls,0)
  await assert.rejects(createAgeGate(syntheticAgeSource())(ref),/SYNTHETIC_ONLY/)
})

test('only a signed minimal decision reaches the caller, once within the 60 second window',async()=>{
  for(const decision of ['VERIFIED','REVIEW','MINOR']){
    const ref=reference()
    let challenge,received=false,now=1800000000000
    const source=createAgeProvider({...cfg,attest:(q,reference,{signal})=>{
      challenge=q
      received=signal instanceof AbortSignal&&!signal.aborted&&reference===ref&&Object.isFrozen(q)
      return issue({...q,decision})
    }})
    const consume=await createAgeGate(source,()=>now)(ref)
    assert.ok(received)
    assert.deepEqual(Object.keys(challenge).sort(),['aud','expires','iss','issued','nonce','policy','referenceDigest','transaction'])
    assert.ok(challenge.aud===audience&&challenge.iss===issuer&&challenge.policy===policy)
    assert.ok(challenge.referenceDigest===createHash('sha256').update(ref).digest('base64url'))
    assert.ok(!JSON.stringify(challenge).includes(ref))
    assert.equal(challenge.issued,now)
    assert.equal(challenge.expires,now+60000)
    now+=59999
    assert.deepEqual(consume(),{age:decision})
    assert.throws(()=>consume(),/AGE_USED/)
  }
})

test('replayed proof, unrelated transaction, padded payload, failed signer or clock reversal close to review',async()=>{
  const attempt=async(attest,advance=0)=>{
    let now=1800000000000
    const consume=await createAgeGate(createAgeProvider({...cfg,attest}),()=>now)(reference())
    now+=advance
    const result=consume()
    assert.throws(()=>consume(),/AGE_USED/)
    return result
  }
  for(const patch of [{iss:'sa-local-check'},{aud:'ME-SA-SYNTHETIC'},{policy:'other-policy'},{nonce:reference()},
    {referenceDigest:reference()},{transaction:'other'},{expires:1800000060001},{decision:'ADULT'},{personalData:'fixture'}]){
    assert.deepEqual(await attempt(q=>issue({...q,decision:'VERIFIED',...patch})),closed)
  }
  const other=generateKeyPairSync('ed25519')
  assert.deepEqual(await attempt(q=>issue({...q,decision:'VERIFIED'},other.privateKey)),closed)
  assert.deepEqual(await attempt(()=>{throw Error('unavailable')}),closed)
  assert.deepEqual(await attempt(cfg.attest,60000),closed)
  assert.deepEqual(await attempt(cfg.attest,-1),closed)
  let previous
  assert.deepEqual(await attempt(q=>{previous=cfg.attest(q);return previous}),{age:'VERIFIED'})
  assert.deepEqual(await attempt(()=>previous),closed)
})
