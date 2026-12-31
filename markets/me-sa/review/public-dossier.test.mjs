import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {materialDraft,materialFiles} from './public-dossier.mjs'
import {publicPolicy,publicDisclosure} from '../src/pilot-disclosure.mjs'
import {hash} from './evidence-key.mjs'
import {reviewPublic,publicLimit} from './public.mjs'

const fixture=()=>({
  manifest:{releaseId:'sa-prod-public-055',cohortDigest:hash(publicPolicy),contentPack:hash(publicDisclosure),
    buildDigest:hash('build'),sourceRevision:hash('sources'),limitNano:null,bindingDigest:null,issuedAt:null,
    expiresAt:null,decisionDigest:null,evalReport:null},
  docs:Object.fromEntries(Object.keys(materialFiles).map(k=>[k,Buffer.from('# '+k+'\nDocument')]))
})
test('Four source files bind independent byte hashes, never grant approval or money',()=>{
  const {manifest,docs}=fixture(),{manifest:m,application:a,report:r}=materialDraft(manifest,docs)
  assert.equal(Object.keys(r.records).length,4)
  assert.equal(r.records.rightsResponse,createHash('sha256').update(docs.rightsResponse).digest('hex'))
  assert.equal(hash(r),m.evalReport)
  assert.equal(hash(a),m.decisionDigest)
  assert.equal(a.reportHash,hash(r))
  assert.equal(a.approved,false)
  assert.equal(r.status,'DRAFT')
  assert.equal(publicLimit(r.budget),0)
  assert.deepEqual(reviewPublic(a,m,r),{advice:'HOLD',missing:[],reasons:['BUDGET','DECISION','EVIDENCE'],sendAllowed:false})
})
test('Changing a material invalidates the report and application digests',()=>{
  const {manifest,docs}=fixture(),first=materialDraft(manifest,docs)
  docs.processorsTransfers=Buffer.from('# processorsTransfers\nUpdated')
  const next=materialDraft(manifest,docs)
  assert.notEqual(first.manifest.evalReport,next.manifest.evalReport)
  assert.notEqual(first.manifest.decisionDigest,next.manifest.decisionDigest)
})
test('Missing, duplicate or blank records, the pilot and a signed manifest are all refused',()=>{
  for(const change of [x=>delete x.docs.rightsResponse,x=>x.docs.rightsResponse=Buffer.from('  '),
    x=>x.docs.rightsResponse=x.docs.releaseChecks,x=>x.manifest.releaseId='sa-prod-solo-052',
    x=>x.manifest.bindingDigest=hash('real')]){
    const x=fixture()
    change(x)
    assert.throws(()=>materialDraft(x.manifest,x.docs))
  }
})
