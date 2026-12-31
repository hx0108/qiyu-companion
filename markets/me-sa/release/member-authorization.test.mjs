import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID,generateKeyPairSync,sign} from 'node:crypto'
import {authenticateMember} from './member-authorization.mjs'
import {sha} from './manifest.mjs'

const now=Date.now()
function example(){
  const binding={market:'SA',environment:'PRODUCTION',domain:'me.qualisense.top',issuer:'https://me.qualisense.top',
    project:'sa-prod-1',keyDomain:'sa-prod-2',bucket:'BUNDLED',realm:randomUUID(),listenPort:17446,dbPort:5432,
    certificate:sha('test-cert'),credentials:sha('test-keys')}
  const installed={sourceRevision:sha('source'),buildDigest:sha('installed')}
  const manifest={...installed,market:'SA',environment:'PRODUCTION',releaseId:'sa-prod-001',schemaVersion:14,
    providerSet:['resend','gpt-6-luna'],policyVersion:'SA-18-v1',contentPack:sha('approved'),evalReport:sha('evaluation'),
    bindingDigest:sha(JSON.stringify(binding)),decisionDigest:sha('permit'),cohortDigest:sha('cohort'),limitNano:12627875,
    issuedAt:now-1,expiresAt:now+60000}
  const pair=()=>generateKeyPairSync('ed25519')
  const legal=pair(),release=pair()
  const pub=pair=>pair.publicKey.export({format:'pem',type:'spki'})
  function signed(m=manifest){
    const data=Buffer.from(JSON.stringify(m))
    const approval=pair=>({key:pub(pair),signature:sign(null,data,pair.privateKey)})
    return {binding,installed,data,legal:approval(legal),release:approval(release),now}
  }
  return {signed,manifest}
}
test('Saudi deployment needs two independent signatures and the exact installed release',()=>{
  const {signed}=example(),good=signed()
  const result=authenticateMember(good)
  assert.equal(result.releaseDigest,sha(good.data))
  for(const invalid of [{legal:good.release},{release:good.legal},{legal:null},
    {legal:{...good.legal,signature:good.release.signature}},{data:Buffer.concat([good.data,Buffer.from(' ')])},
    {now:now-2},{now:now+60000},{installed:{...good.installed,buildDigest:sha('drift')}},
    {binding:{...good.binding,realm:randomUUID()}}])assert.throws(()=>authenticateMember({...good,...invalid}))
})
test('signed configuration still cannot enable staging, public assets, another host or provider, or skip the review evidence',()=>{
  const {signed,manifest}=example()
  for(const patch of [{environment:'STAGING'},{market:'CN'},{providerSet:['resend']},{providerSet:['gpt-6-luna','resend','extra']},
    {evalReport:'incomplete'},{decisionDigest:null},{cohortDigest:null},{ageSource:true},{schemaVersion:13},
    {limitNano:0},{limitNano:1.1},{releaseId:'sa-stg-1'}])assert.throws(()=>authenticateMember(signed({...manifest,...patch})))
  for(const patch of [{domain:'qualisense.top'},{issuer:'https://qualisense.top'},{project:'sa-stg-1'},{keyDomain:'cn-live'},
    {market:'CN'},{environment:'LOCAL_SYNTHETIC'},{bucket:'cn-assets'},{dbPort:443},{listenPort:5432},{credentials:null}]){
    const binding={...signed().binding,...patch}
    assert.throws(()=>authenticateMember({...signed({...manifest,bindingDigest:sha(JSON.stringify(binding))}),binding}))
  }
})
