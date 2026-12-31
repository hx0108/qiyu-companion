import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import {manifestDigest,restartReview} from '../src/restart.mjs'

const evidence=Object.fromEntries(['release','rollback','rootCause','policy','ledger','backup','receipts','isolation','onCall','observation']
  .map(k=>[k,createHash('sha256').update(k).digest('hex')]))

test('T09 · each reviewed document is bound to its purpose, independent of field order',()=>{
  const digest=manifestDigest(evidence)
  assert.equal(manifestDigest(Object.fromEntries(Object.entries(evidence).reverse())),digest)
  assert.notEqual(manifestDigest({...evidence,release:evidence.rollback,rollback:evidence.release}),digest)
  for(const key of Object.keys(evidence)){
    const {[key]:omitted,...rest}=evidence
    assert.throws(()=>manifestDigest(rest),/MANIFEST/)
    assert.notEqual(manifestDigest({...rest,[key]:'0'.repeat(64)}),digest)
  }
})

test('T09 · signatures, clocks, missing files and free text cannot be supplied through the evidence map',async()=>{
  let calls=0
  const actor=restartReview({query:()=>{calls++;throw Error('UNEXPECTED_DATABASE_CALL')}})
  for(const bad of [null,[],Object.create(evidence),{...evidence,actor:'sa_release_review'},
    {...evidence,now:0},{...evidence,approved:true},{...evidence,onCall:'text'},{...evidence,policy:[evidence.policy]}]){
    await assert.rejects(actor.request('INCIDENT',bad),/MANIFEST/)
    await assert.rejects(actor.report(randomUUID(),bad),/MANIFEST/)
    await assert.rejects(actor.decide(randomUUID(),bad,'APPROVE'),/MANIFEST/)
  }
  assert.equal(calls,0)
})
