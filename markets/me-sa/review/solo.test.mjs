import test from 'node:test'
import assert from 'node:assert/strict'
import {hash} from './evidence-key.mjs'
import {soloDraft,reviewSolo,reviewMemberEvidence,reviewPermit,permit} from './release.mjs'
import {validDisclosure,pilotDisclosure} from '../src/pilot-disclosure.mjs'

const now=Date.now(),tag='sa-prod-solo-052',time=offset=>new Date(now+offset).toISOString().split('.')[0]+'Z'
function input(){
  const m={releaseId:tag,buildDigest:hash('build'),sourceRevision:hash('src'),contentPack:hash('notice'),
    issuedAt:now-1000,expiresAt:now+60000,limitNano:20000000,cohortDigest:hash('5')}
  const {application:a,report:r}=soloDraft(m)
  Object.assign(a,{owner:'operator01',approved:true,withdrawn:false,incident:false,spendPercent:0,
    effectiveAt:time(-10000),expiresAt:time(120000),revocationRef:'rev1'})
  for(const k of Object.keys(r.records))r.records[k]=hash('local-test-'+k)
  Object.assign(r,{stopKeys:[],status:'OWNER_REVIEWED'})
  a.reportHash=hash(r)
  m.evalReport=hash(r)
  m.decisionDigest=hash(a)
  return {m,a,r}
}
test('one accountable owner may review the initial five only, without synthetic G1 scores',()=>{
  const {a,r,m}=input()
  const result=reviewMemberEvidence(a,m,r,now)
  assert.equal(result.advice,'REVIEW_FIRST_FIVE')
  assert.equal(result.sendAllowed,false)
  assert.deepEqual(result.missing,[])
  assert.equal(Object.keys(r.records).length,4)
  assert.equal(permit().items.length,17)
  assert.equal(reviewPermit(a,{versions:{bundle:tag}},r,now).advice,'HOLD')
  assert.equal(reviewMemberEvidence(a,{...m,releaseId:'sa-prod-050'},r,now).advice,'HOLD')
  assert.equal(reviewMemberEvidence(permit(),m,r,now).advice,'HOLD')
})
test('draft, stale, revoked, over budget or expanded pilot remains closed even after re-hashing',()=>{
  const {m}=input(),blank=soloDraft(m)
  assert.equal(reviewSolo(blank.application,m,blank.report,now).advice,'HOLD')
  for(const patch of [{country:'AE'},{profile:null},{owner:''},{invited:1},{requested:6},{requested:1},
    {incident:true},{withdrawn:true},{approved:false},{spendPercent:85},{spendPercent:-1},{revocationRef:null},
    {effectiveAt:time(1e4)},{expiresAt:time(3e4)},{limitNano:8},{cohortDigest:hash('new')},{items:[]} ]){
    const {m,a,r}=input()
    Object.assign(a,patch)
    m.decisionDigest=hash(a)
    assert.equal(reviewMemberEvidence(a,m,r,now).advice,'HOLD',JSON.stringify(patch))
  }
})
test('reports must match real candidate, notice and evidence groups, with no severe open issue',()=>{
  for(const patch of [{buildDigest:hash('drift')},{sourceRevision:null},{bundle:'sa-prod-solo-other'},
    {contentPack:hash('old')},{synthetic:true},{scored:1110},{stopKeys:['unsafe']},{sendAllowed:true},
    {status:'DRAFT'},{records:{}},...Object.keys(input().r.records).map(k=>({records:{...input().r.records,[k]:null}}))]){
    const {m,a,r}=input()
    Object.assign(r,patch)
    a.reportHash=m.evalReport=hash(r)
    m.decisionDigest=hash(a)
    assert.equal(reviewMemberEvidence(a,m,r,now).advice,'HOLD')
  }
  const {a,m,r}=input()
  for(const k of ['decisionDigest','evalReport'])assert.equal(reviewMemberEvidence(a,{...m,[k]:hash('bad')},r,now).advice,'HOLD')
})
test('a missing notice or test contacts are not publishable',()=>{
  assert.equal(validDisclosure(null),false)
  assert.equal(validDisclosure({version:'SA-PILOT-1',operator:'Placeholder',contact:'support@example.org',ar:'نص',en:'test'}),false)
  assert.equal(validDisclosure(pilotDisclosure),true)
})
test('the owner pilot cannot sign an unbounded cost or raise the conservative dollar ceiling',()=>{
  const {m,a,r}=input()
  m.limitNano=a.limitNano=1000000001
  m.decisionDigest=hash(a)
  assert.equal(reviewMemberEvidence(a,m,r,now).advice,'HOLD')
})
