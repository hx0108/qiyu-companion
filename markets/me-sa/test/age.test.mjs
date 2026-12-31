import test from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,sign} from 'node:crypto'
import {ageAt,createAgeGate,syntheticAgeSource} from '../src/age.mjs'

const clock=Date.parse('2026-12-26T21:00:00.000Z')
const lab={minimum:18,leap:'REVIEW'}
test('Age · Riyadh day boundary, stricter rule and invalid or missing evidence',()=>{
  const birthday='2008-12-27'
  assert.equal(ageAt(birthday,clock-1,lab),'MINOR')
  assert.equal(ageAt(birthday,clock,lab),'VERIFIED')
  assert.equal(ageAt('2008-12-28',clock,{...lab,minimum:16}),'MINOR')
  assert.equal(ageAt(birthday,clock,{...lab,minimum:21}),'MINOR')
  assert.equal(ageAt('2005-12-27',clock,{...lab,minimum:21}),'VERIFIED')
  for(const invalid of ['2027-01-01','2008-02-30','2007-02-29','1900-02-29','2000-13-01','2000-12-00',
    '0000-01-01','2001-2-3','2000-01-01T00:00:00Z',null,{},undefined])assert.equal(ageAt(invalid,clock,lab),'REVIEW')
  for(const missing of [null,undefined,{}, {minimum:'18',leap:'REVIEW'},{minimum:18,leap:'unknown'}])
    assert.equal(ageAt('2000-02-29',clock,missing),'REVIEW')
  assert.equal(ageAt('2000-02-29',NaN,lab),'REVIEW')
})
test('Age · leap-day ambiguity stays in review until a calendar policy resolves it',()=>{
  const day=Date.parse('2026-02-27T21:00:00Z')
  assert.equal(ageAt('2008-02-29',day-1,lab),'MINOR')
  assert.equal(ageAt('2008-02-29',day,lab),'REVIEW')
  assert.equal(ageAt('2008-02-29',day,{...lab,leap:'FEB28'}),'VERIFIED')
  assert.equal(ageAt('2008-02-29',day,{...lab,leap:'MAR01'}),'MINOR')
  assert.equal(ageAt('2008-02-29',day+86400000,lab),'VERIFIED')
  assert.equal(ageAt('2004-02-29',Date.parse('2024-02-28T21:00:00Z'),{...lab,minimum:20}),'VERIFIED')
})
test('Age · fixed synthetic cases only, no arbitrary date or self-declared eligibility',async()=>{
  const gate=createAgeGate(syntheticAgeSource(),()=>clock)
  for(const [sample,expected] of [['fixture-adult','VERIFIED'],['fixture-unknown','REVIEW'],['fixture-minor','MINOR']]){
    const consume=await gate(sample)
    assert.deepEqual(consume(),{age:expected})
    assert.throws(()=>consume(),/AGE_USED/)
  }
  for(const x of ['VERIFIED','2000-01-01',{},'other','',undefined])await assert.rejects(gate(x),/SYNTHETIC_ONLY/)
})
test('Age · the verifier rejects a signed answer from the wrong check, issuer, market or policy, plus expiry and surplus data',async()=>{
  const {privateKey,publicKey}=generateKeyPairSync('ed25519')
  const issue=claims=>({claims,signature:sign(null,Buffer.from(JSON.stringify(claims)),privateKey).toString('base64url')})
  const allow=q=>({...q,decision:'VERIFIED'})
  const check=async(fn,t=clock)=>{
    let now=clock
    const gate=createAgeGate({publicKey,attest:fn},()=>now)
    const consume=await gate('fixture-adult')
    now=t
    return consume()
  }
  const closed={age:'REVIEW',unavailable:true}
  const valid=q=>issue(allow(q))
  assert.deepEqual(await check(valid),{age:'VERIFIED'})
  for(const patch of [{aud:'CN'},{iss:'other'},{policy:'other'},{nonce:'other'},{transaction:'other'},
    {expires:clock+60001},{issued:clock+10},{decision:'YES'},{birth:'1990-01-01'}]){
    assert.deepEqual(await check(q=>issue({...allow(q),...patch})),closed)
  }
  assert.deepEqual(await check(valid,clock-1),closed)
  assert.deepEqual(await check(valid,clock+60000),closed)
  assert.deepEqual(await check(()=>{throw Error('test service down')}),closed)
  assert.deepEqual(await check(()=>null),closed)
  assert.deepEqual(await check(q=>({...valid(q),signature:'invalid'})),closed)
  const other=syntheticAgeSource()
  assert.deepEqual(await check(q=>other.attest(q,'fixture-adult')),closed)
  let previous
  assert.deepEqual(await check(q=>{previous=valid(q);return previous}),{age:'VERIFIED'})
  assert.deepEqual(await check(()=>previous),closed)
  assert.deepEqual(await check(q=>{
    const answer=issue({...q,decision:'MINOR'})
    answer.claims.decision='VERIFIED'
    return answer
  }),closed)
})
