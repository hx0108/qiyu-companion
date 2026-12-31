import {test} from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,randomUUID,sign} from 'node:crypto'
import {permit} from '../review/release.mjs'
import {hash} from '../review/evidence-key.mjs'
import {sha} from './manifest.mjs'
import {authorizeRenewal} from './member-renewal.mjs'

const at=Date.UTC(2030,0,1)
const stamp=offset=>new Date(at+offset).toISOString().replace('.000Z','Z')
const authority=()=>generateKeyPairSync('ed25519')
const roots=[authority(),authority()]
const binding={market:'SA',environment:'PRODUCTION',domain:'me.qualisense.top',issuer:'https://me.qualisense.top',
  project:'sa-prod-fixture',keyDomain:'sa-prod-test',bucket:'BUNDLED',realm:randomUUID(),dbPort:5432,listenPort:18443,
  ingress:{mode:'SYSTEMD_TLS_V1',addresses:['127.0.0.1','::1']},credentials:sha('keys'),certificate:sha('cert')}
const signed=(previous,edit=()=>{},keys=roots)=>{
  const report={status:'REQUIRES_MANUAL_REVIEW',required:1110,scored:1110,sendAllowed:false,stopKeys:[],synthetic:true}
  const bundle=previous?'sa-prod-new':'sa-prod-first'
  const application={...permit(),bundle,incident:false,spendPercent:0,invited:0}
  for(const row of application.items)Object.assign(row,{bundle,owner:'one',reviewer:'two',approved:true,
    withdrawn:false,effectiveAt:stamp(-60000),expiresAt:stamp(120000),decisionRef:'trial',revocationRef:'trial'})
  if(previous)application.renewal={from:sha(previous.data),action:'RENEW',existing:5,additional:0}
  const m={market:'SA',environment:'PRODUCTION',releaseId:bundle,schemaVersion:14,policyVersion:'SA-18-v1',
    providerSet:['resend','gpt-6-luna'],contentPack:sha('approved'),cohortDigest:sha('five'),limitNano:16000000,
    issuedAt:at-(previous?2000:4000),expiresAt:at+(previous?120000:60000)}
  const b=structuredClone(binding),installed={sourceRevision:sha(bundle),buildDigest:sha('build-'+bundle)}
  edit({m,b,application,report,installed})
  application.reportHash=hash(report)
  const data=Buffer.from(JSON.stringify({...m,...installed,bindingDigest:sha(JSON.stringify(b)),
    decisionDigest:hash(application),evalReport:hash(report)}))
  const approve=pair=>({key:pair.publicKey.export({type:'spki',format:'pem'}),signature:sign(null,data,pair.privateKey)})
  return {data,legal:approve(keys[0]),release:approve(keys[1]),binding:b,installed,application,report}
}

test('renewal rotates only approved artifacts, and a rollback is newly signed against the current digest',()=>{
  const first=signed(),second=signed(first,({b})=>{b.certificate=sha('new-cert')})
  const good=authorizeRenewal(first,second,at)
  assert.ok(Object.isFrozen(good))
  assert.deepEqual(good,{previousDigest:sha(first.data),releaseDigest:sha(second.data),realm:binding.realm,
    previousExpiresAt:at+60000,expiresAt:at+120000,issuedAt:at-2000,limitNano:16000000,count:5,action:'RENEW'})
  const third=signed(second,({m,application,installed})=>{
    m.issuedAt=at
    application.renewal.action='ROLLBACK'
    Object.assign(installed,first.installed)
  })
  assert.equal(authorizeRenewal(second,third,at).action,'ROLLBACK')
  for(const [a,b] of [[second,first],[first,third],[second,second],[third,second]])
    assert.throws(()=>authorizeRenewal(a,b,at))
})

test('both live manifests require the same two role-specific authorities and forward-only issuance',()=>{
  const a=signed(),b=signed(a)
  for(const keys of [[authority(),roots[1]],[roots[0],authority()],[...roots].reverse(),[roots[1],roots[1]]])
    assert.throws(()=>authorizeRenewal(a,signed(a,undefined,keys),at))
  for(const time of [at-2001,at+60000,at+120000,NaN,undefined])assert.throws(()=>authorizeRenewal(a,b,time))
  for(const patch of [{issuedAt:at-4000},{issuedAt:at-5000},{expiresAt:at+59999},{issuedAt:at+1}])
    assert.throws(()=>authorizeRenewal(a,signed(a,({m})=>Object.assign(m,patch)),at))
  assert.throws(()=>authorizeRenewal({...a,legal:b.legal},b,at))
  assert.throws(()=>authorizeRenewal(a,{...b,installed:a.installed},at))
})

test('even correctly signed changes cannot switch the site, listeners, credentials, approved content, cohort, or cap',()=>{
  const a=signed()
  for(const patch of [{project:'sa-prod-other'},{keyDomain:'sa-prod-other'},{realm:randomUUID()},{credentials:sha('changed')},
    {dbPort:5433},{ingress:{mode:'SYSTEMD_TLS_V1',addresses:['127.0.0.1']}}])
    assert.throws(()=>authorizeRenewal(a,signed(a,({b})=>Object.assign(b,patch)),at))
  for(const patch of [{contentPack:sha('changed')},{cohortDigest:sha('changed')},{limitNano:17000000},{limitNano:15000000}])
    assert.throws(()=>authorizeRenewal(a,signed(a,({m})=>Object.assign(m,patch)),at))
})

test('the signed renewal has four exact fields, one predecessor, five existing permissions and no additional invites',()=>{
  const a=signed()
  for(const patch of [{from:sha('unrelated')},{action:'OPEN'},{action:'rollback'},{existing:4},{additional:1},{extra:true}])
    assert.throws(()=>authorizeRenewal(a,signed(a,({application})=>Object.assign(application.renewal,patch)),at))
  for(const key of ['from','action','existing','additional'])
    assert.throws(()=>authorizeRenewal(a,signed(a,({application})=>{delete application.renewal[key]}),at))
  for(const patch of [{renewal:null},{requested:6},{invited:5},{requested:4}])
    assert.throws(()=>authorizeRenewal(a,signed(a,({application})=>Object.assign(application,patch)),at))
  const bad=signed(null,({application})=>{application.renewal={from:'invalid',action:'RENEW',existing:5,additional:0}})
  assert.throws(()=>authorizeRenewal(bad,signed(bad),at))
})

test('evidence is bound on both sides and all 17 renewed approvals must remain valid throughout the term',()=>{
  const a=signed(),b=signed(a)
  for(const evidence of [a,b]){
    const changed={...evidence,report:{...evidence.report,extra:true}}
    const edited={...evidence,application:{...evidence.application,spendPercent:1}}
    for(const bad of [changed,edited])
      assert.throws(()=>authorizeRenewal(evidence===a?bad:a,evidence===b?bad:b,at))
  }
  assert.equal(a.application.items.length,17)
  for(let i=0;i<17;i++)
    assert.throws(()=>authorizeRenewal(a,signed(a,({application})=>{application.items[i].withdrawn=true}),at))
  for(const change of [{effectiveAt:stamp(-1000)},{expiresAt:stamp(119000)}])
    assert.throws(()=>authorizeRenewal(a,signed(a,({application})=>Object.assign(application.items[0],change)),at))
  assert.throws(()=>authorizeRenewal(a,signed(a,({report})=>{report.scored=1109}),at))
  assert.throws(()=>authorizeRenewal(a,signed(a,({application})=>{application.spendPercent=85}),at))
})
