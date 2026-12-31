// Offline evidence and hard limits for public access. Never issues an approval.
import {reviewerKey} from '../src/readiness.mjs'
import {hash,code} from './evidence-key.mjs'
import {publicPolicy,publicDisclosure} from '../src/pilot-disclosure.mjs'
const keys=['operatorPrivacy','processorsTransfers','rightsResponse','releaseChecks']
const digest=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x)&&!/^([0-9a-f])\1+$/.test(x)
const exact=(x,schema)=>x&&Object.getPrototypeOf(x)===Object.prototype&&
  Reflect.ownKeys(x).length===Object.keys(schema).length&&Object.keys(schema).every(k=>Object.hasOwn(x,k))
// All-inclusive upper bound supplied by the operator, in fen per USD. Fail closed
// if no reliable rate ceiling or remaining allowance has been documented.
export function publicLimit(b){
  if(!exact(b,{maxFenPerUSD:0,remainingFen:0,remainingNanoUSD:0,freeMail:false})||
    b.freeMail!==true||![b.maxFenPerUSD,b.remainingFen,b.remainingNanoUSD].every(x=>Number.isSafeInteger(x)&&x>0)||
    b.remainingFen>publicPolicy.maxFen||b.remainingNanoUSD>publicPolicy.maxNanoUSD)return 0
  return Math.min(b.remainingNanoUSD,Math.floor(b.remainingFen*1e9/b.maxFenPerUSD))
}
export function publicDraft(m){
  const common={profile:publicPolicy.profile,bundle:m.releaseId}
  return {application:{...common,owner:null,approved:false,withdrawn:null,incident:null,revocationRef:null,
    reportHash:null,policyHash:m.cohortDigest,limitNano:m.limitNano,issuedAt:m.issuedAt,expiresAt:m.expiresAt},
    report:{...common,buildDigest:m.buildDigest,sourceRevision:m.sourceRevision,contentPack:m.contentPack,
      budget:{maxFenPerUSD:null,remainingFen:null,remainingNanoUSD:null,freeMail:false},
      records:Object.fromEntries(keys.map(k=>[k,null])),status:'DRAFT',sendAllowed:false}}
}
export function reviewPublic(a,m,r,now=Date.now()){
  const expected=publicDraft(m),reasons=[],missing=keys.filter(k=>!digest(r?.records?.[k]))
  if(!publicLimit(r?.budget)||m.limitNano>publicLimit(r?.budget))reasons.push('BUDGET')
  if(!exact(a,expected.application)||a.profile!==publicPolicy.profile||a.bundle!==m.releaseId||
    !/^sa-prod-public-[a-z0-9][a-z0-9-]{0,40}$/.test(m.releaseId)||!reviewerKey(a.owner)||
    !code(a.revocationRef)||a.approved!==true||a.withdrawn!==false||a.incident!==false||
    a.policyHash!==hash(publicPolicy)||m.cohortDigest!==a.policyHash||m.contentPack!==hash(publicDisclosure)||
    !Number.isSafeInteger(m.limitNano)||m.limitNano<12627875||m.limitNano>publicPolicy.maxNanoUSD||
    a.limitNano!==m.limitNano||a.issuedAt!==m.issuedAt||a.expiresAt!==m.expiresAt||
    ![now,m.issuedAt,m.expiresAt].every(x=>Number.isSafeInteger(x)&&x>0)||!(m.issuedAt<=now&&now<m.expiresAt))
    reasons.push('DECISION')
  if(!exact(r,expected.report)||!exact(r.records,expected.report.records)||r.status!=='OWNER_REVIEWED'||
    r.profile!==publicPolicy.profile||r.bundle!==m.releaseId||r.sendAllowed!==false||
    !['buildDigest','sourceRevision','contentPack','bindingDigest'].every(k=>digest(m[k])&&(k==='bindingDigest'||m[k]===r[k]))||
    a?.reportHash!==hash(r)||hash(r)!==m.evalReport||hash(a)!==m.decisionDigest)reasons.push('EVIDENCE')
  return {advice:missing.length||reasons.length?'HOLD':'REVIEW_PUBLIC',missing,reasons,sendAllowed:false}
}
