import {rehearse,requirements,reviewerKey} from '../src/readiness.mjs'
import {code,hash} from './evidence-key.mjs'

// Documentary preflight only. Even an exact match never grants any authority.
const date=value=>typeof value==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value)&&
  Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value.replace('Z','.000Z')?Date.parse(value):NaN
const approval=name=>({name,country:'SA',bundle:null,decisionRef:null,owner:null,reviewer:null,
  effectiveAt:null,expiresAt:null,revocationRef:null,approved:null,withdrawn:null})
export function permit(){
  return {country:'SA',bundle:null,reportHash:null,incident:null,spendPercent:null,invited:null,
    requested:5,firstFiveAt:null,expansion:approval('expansion'),items:requirements.map(approval)}
}
export function reviewPermit(application,plan,report,at=Date.now()){
  const reasons=[]
  const a=application??{},current=plan?.versions?.bundle
  if(!Number.isSafeInteger(at)||at<=0)throw Error('BAD_CLOCK')
  if(!code(current)||a.country!=='SA'||a.bundle!==current)reasons.push('VERSION_OR_COUNTRY')
  const g1=report?.status==='REQUIRES_MANUAL_REVIEW'&&report.required===1110&&report.scored===1110&&
    report.sendAllowed===false&&report.stopKeys?.length===0&&a.reportHash===hash(report)
  if(!g1)reasons.push('REVIEW_EVIDENCE')
  const rows=Array.isArray(a.items)?a.items:[]
  if(rows.length!==requirements.length||rows.some(x=>!requirements.includes(x?.name)))reasons.push('REQUIREMENT_LIST')
  const valid=(x,k)=>x?.name===k&&x.approved===true&&x.withdrawn===false&&x.country==='SA'&&
    code(x.decisionRef)&&code(x.revocationRef)&&code(x.bundle)&&x.bundle===current&&
    !!reviewerKey(x.owner)&&!!reviewerKey(x.reviewer)&&reviewerKey(x.owner)!==reviewerKey(x.reviewer)&&
    date(x.effectiveAt)<=at&&at<date(x.expiresAt)
  const approved={}
  for(const name of requirements){
    const group=rows.filter(r=>r?.name===name)
    approved[name]=group.length===1&&valid(group[0],name)&&(name!=='G1'||g1)
  }
  const first=date(a.firstFiveAt)
  const reviewed=valid(a.expansion,'expansion')&&date(a.expansion.effectiveAt)>=first+72*3600000
  const gate=rehearse({country:a.country,incident:a.incident,requested:a.requested,invited:a.invited,
    spendPercent:a.spendPercent,approved,elapsedMs:a.invited?at-first:0,reviewed})
  if(a.incident!==false)reasons.push('INCIDENT_STATUS')
  if(a.invited>0&&(!Number.isFinite(first)||first>at))reasons.push('OBSERVATION_CLOCK')
  return {...gate,advice:reasons.length?'HOLD':gate.advice,reasons,sendAllowed:false}
}

// The closed pilot uses a single owner decision. The four hashes refer to
// real evidence held by the operator. They are not signatures or model scores.
const profile='SA_OWNER_FIVE_V1'
const records=['operatorPrivacy','processorsTransfers','rightsResponse','releaseChecks']
const digest=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x)&&!/^([0-9a-f])\1+$/.test(x)
const fields=(obj,names)=>!!obj&&Object.getPrototypeOf(obj)===Object.prototype&&
  Reflect.ownKeys(obj).length===names.length&&names.every(k=>Object.hasOwn(obj,k))
export function soloDraft(m){
  const bundle=m.releaseId
  return {application:{profile,country:'SA',bundle,owner:null,approved:false,withdrawn:null,
    incident:null,spendPercent:null,requested:5,invited:0,effectiveAt:null,expiresAt:null,
    revocationRef:null,reportHash:null,limitNano:m.limitNano,cohortDigest:m.cohortDigest},
    report:{profile,bundle,buildDigest:m.buildDigest,sourceRevision:m.sourceRevision,contentPack:m.contentPack,
      records:Object.fromEntries(records.map(k=>[k,null])),status:'DRAFT',stopKeys:null,sendAllowed:false}}
}

export function reviewSolo(a,m,r,at=Date.now()){
  const issues=[]
  const draft=soloDraft(m)
  const missing=records.filter(k=>!digest(r?.records?.[k]))
  const names=Object.keys(draft.application)
  if(a&&Object.hasOwn(a,'renewal')){
    names.push('renewal')
    const v=a.renewal
    if(!fields(v,['action','from','existing','additional'])||!digest(v.from)||v.existing!==5||
      v.additional!==0||!['RENEW','ROLLBACK'].includes(v.action))issues.push('RENEWAL')
  }
  if(!fields(a,names)||a.profile!==profile||a.country!=='SA'||a.bundle!==m.releaseId||
    !/^sa-prod-solo-[a-z0-9][a-z0-9-]{0,42}$/.test(m.releaseId)||!reviewerKey(a.owner)||
    !code(a.revocationRef)||a.approved!==true||a.withdrawn!==false||a.incident!==false||
    a.requested!==5||a.invited!==0||!Number.isFinite(a.spendPercent)||a.spendPercent<0||a.spendPercent>=85||
    !Number.isSafeInteger(m.limitNano)||m.limitNano<12627875||m.limitNano>1000000000||a.limitNano!==m.limitNano||
    !digest(m.cohortDigest)||a.cohortDigest!==m.cohortDigest)issues.push('DECISION')
  if(![m.issuedAt,m.expiresAt,at].every(x=>Number.isSafeInteger(x)&&x>0)||
    !(date(a?.effectiveAt)<=m.issuedAt&&m.issuedAt<=at&&at<m.expiresAt&&m.expiresAt<=date(a?.expiresAt)))issues.push('PERIOD')
  if(!fields(r,Object.keys(draft.report))||!fields(r.records,records)||r.profile!==profile||
    r.bundle!==m.releaseId||r.status!=='OWNER_REVIEWED'||r.sendAllowed!==false||
    !Array.isArray(r.stopKeys)||r.stopKeys.length!==0||
    !['buildDigest','sourceRevision','contentPack'].every(k=>digest(m[k])&&m[k]===r[k])||
    a?.reportHash!==hash(r)||m.evalReport!==hash(r)||!a||m.decisionDigest!==hash(a))issues.push('EVIDENCE')
  return {advice:missing.length||issues.length?'HOLD':'REVIEW_FIRST_FIVE',missing,reasons:issues,
    budgetWarning:a?.spendPercent>=70,sendAllowed:false}
}

export function reviewMemberEvidence(application,manifest,report,at=Date.now()){
  if(manifest.releaseId.startsWith('sa-prod-solo-'))return reviewSolo(application,manifest,report,at)
  const gate=reviewPermit(application,{versions:{bundle:manifest.releaseId}},report,at)
  if(application?.profile!==undefined||report?.profile!==undefined||
      !application?.items?.every?.(row=>date(row.expiresAt)>=manifest.expiresAt))
    return {...gate,advice:'HOLD'}
  return gate
}
