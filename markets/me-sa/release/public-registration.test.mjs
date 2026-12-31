import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID,randomBytes,generateKeyPairSync,sign} from 'node:crypto'
import {sha} from './manifest.mjs'
import {publicDisclosure,publicPolicy} from '../src/pilot-disclosure.mjs'
import {noticesFor} from '../src/consent.mjs'
import {publicDraft,reviewPublic,publicLimit} from '../review/public.mjs'
import {prepareMemberOpening} from './member-provision.mjs'
import {authenticateMember} from './member-authorization.mjs'
import {hash} from '../review/evidence-key.mjs'

function sample(){
  const now=Date.now(),installed={sourceRevision:sha('fixture'),buildDigest:sha('offline')}
  const binding={market:'SA',environment:'PRODUCTION',domain:'me.qualisense.top',issuer:'https://me.qualisense.top',
    project:'sa-prod-unit',keyDomain:'sa-prod-test',bucket:'BUNDLED',realm:randomUUID(),listenPort:18443,dbPort:5432,
    certificate:sha('fake-cert'),credentials:sha('fake-keys'),ingress:{mode:'SYSTEMD_TLS_V1',addresses:['127.0.0.1']}}
  const manifest={...installed,market:'SA',environment:'PRODUCTION',releaseId:'sa-prod-public-test',schemaVersion:14,
    providerSet:['resend','gpt-6-luna'],policyVersion:'SA-18-v1',contentPack:hash(publicDisclosure),
    evalReport:null,bindingDigest:sha(JSON.stringify(binding)),decisionDigest:null,cohortDigest:hash(publicPolicy),
    limitNano:1000000000,issuedAt:now-500,expiresAt:now+3600000}
  const {application,report}=publicDraft(manifest)
  const pair=()=>generateKeyPairSync('ed25519'),keys=[pair(),pair()]
  function signed(){
    const data=Buffer.from(JSON.stringify(manifest))
    const auth=k=>({key:k.publicKey.export({format:'pem',type:'spki'}),signature:sign(null,data,k.privateKey)})
    return {binding,installed,data,legal:auth(keys[0]),release:auth(keys[1]),application,report,now}
  }
  const cohort={secret:randomBytes(32),...publicPolicy}
  const review=()=>{
    report.budget={maxFenPerUSD:1000,remainingFen:1000,remainingNanoUSD:1000000000,freeMail:true}
    for(const key of Object.keys(report.records))report.records[key]=sha('fixture only '+key)
    report.status='OWNER_REVIEWED'
    Object.assign(application,{owner:'fixture-owner',approved:true,withdrawn:false,incident:false,
      revocationRef:'test-only',reportHash:hash(report)})
    manifest.decisionDigest=hash(application)
    manifest.evalReport=hash(report)
  }
  return {signed,cohort,review,manifest,application,report}
}

test('unconfirmed, paid or over-budget releases stay closed, with the lower currency limit binding',()=>{
  const budget={remainingFen:1000,remainingNanoUSD:1000000000,maxFenPerUSD:1100,freeMail:true}
  assert.equal(publicLimit(budget),909090909)
  assert.equal(publicLimit({...budget,remainingNanoUSD:50000000}),50000000)
  for(const bad of [{remainingFen:1001},{maxFenPerUSD:0},{freeMail:false},{remainingNanoUSD:1000000001}])
    assert.equal(publicLimit({...budget,...bad}),0)
  const x=sample()
  x.review()
  x.report.budget=budget
  x.application.reportHash=x.manifest.evalReport=hash(x.report)
  x.manifest.decisionDigest=hash(x.application)
  assert.throws(()=>prepareMemberOpening(x.signed(),x.cohort))
})

test('public enrollment uses its own explicit disclosure and distinct notice',()=>{
  assert.doesNotMatch(publicDisclosure.en,/invit/i)
  assert.doesNotMatch(publicDisclosure.ar,/المدعوين/)
  assert.equal(noticesFor(publicDisclosure).SERVICE.en.version,'SA-PUBLIC-1')
})
test('a public draft, even if signed, cannot open an account until the evidence is complete',()=>{
  const {signed,cohort,review,manifest,application,report}=sample()
  assert.equal(reviewPublic(application,manifest,report).missing.length,4)
  assert.throws(()=>prepareMemberOpening(signed(),cohort))
  review()
  assert.equal(prepareMemberOpening(signed(),cohort).publicRegistration,true)
  assert.throws(()=>prepareMemberOpening(signed(),{...cohort,emails:[]}))
  report.records.processorsTransfers=null
  assert.throws(()=>prepareMemberOpening(signed(),cohort))
})
test('signed settings cannot silently increase the budget, relabel a pilot or change registration rules',()=>{
  for(const change of [{limitNano:1000000001},{contentPack:sha('pilot')},{cohortDigest:sha('different')}]){
    const x=sample()
    Object.assign(x.manifest,change)
    x.review()
    assert.throws(()=>authenticateMember(x.signed()))
  }
  const x=sample()
  x.manifest.releaseId='sa-prod-solo-052'
  x.review()
  assert.throws(()=>prepareMemberOpening(x.signed(),x.cohort))
})
