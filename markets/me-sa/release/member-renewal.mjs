// Offline only. The caller must compare previousDigest to the live row inside
// the same transaction as the update. No invitations or budget grants here.
import {createPublicKey} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {authenticateMember} from './member-authorization.mjs'
import {insist} from './manifest.mjs'
import {reviewMemberEvidence} from '../review/release.mjs'
import {hash} from '../review/evidence-key.mjs'

function signer({key,signature}){
  return {key:createPublicKey(key).export({type:'spki',format:'pem'}),signature}
}

// Review the same plain JSON that the signatures bind, including the prior count.
function evidence(value,digest){
  const record=JSON.parse(JSON.stringify(value))
  insist(isDeepStrictEqual(record,value)&&hash(record)===digest,'MEMBER_PREFLIGHT')
  return record
}

function check(input,at,from){
  const {data,binding,installed}=input
  const legal=signer(input.legal),release=signer(input.release)
  const approved=authenticateMember({data,binding,installed,legal,release,now:at})
  const m=JSON.parse(data)
  const a=evidence(input.application,m.decisionDigest),report=evidence(input.report,m.evalReport)
  const gate=reviewMemberEvidence(a,m,report,at)
  insist(a.invited===0&&a.requested===5&&gate.advice==='REVIEW_FIRST_FIVE'&&!gate.missing.length&&
    (a.profile||a.items.every(item=>Date.parse(item.expiresAt)>=m.expiresAt&&
      (!from||Date.parse(item.effectiveAt)<=m.issuedAt))),'MEMBER_PREFLIGHT')

  // invited/requested describe the original cohort, never current participation.
  if(from||Object.hasOwn(a,'renewal')){
    const r=a.renewal
    insist(r&&typeof r.from==='string'&&/^[a-f0-9]{64}$/.test(r.from)&&(!from||r.from===from)&&
      ['RENEW','ROLLBACK'].includes(r.action)&&isDeepStrictEqual(r,{
        from:r.from,action:r.action,existing:5,additional:0
      }),'MEMBER_RENEWAL')
  }
  const {certificate,...site}=binding
  return {...approved,site,legal:legal.key,release:release.key,content:m.contentPack,
    profile:a.profile,issuedAt:m.issuedAt,count:a.requested,action:a.renewal?.action}
}

export function authorizeRenewal(previous,next,at){
  const old=check(previous,at)
  const current=check(next,at,old.releaseDigest)
  insist(old.legal===current.legal&&old.release===current.release,'MEMBER_SIGNERS')
  insist(current.releaseDigest!==old.releaseDigest&&current.issuedAt>old.issuedAt&&
    current.expiresAt>=old.expiresAt,'MEMBER_PERIOD')
  insist(current.profile===old.profile&&isDeepStrictEqual(current.site,old.site)&&current.cohortDigest===old.cohortDigest&&
    current.limitNano===old.limitNano&&current.content===old.content&&current.count===old.count,'MEMBER_SCOPE')
  return Object.freeze({previousDigest:old.releaseDigest,releaseDigest:current.releaseDigest,
    realm:old.realm,previousExpiresAt:old.expiresAt,expiresAt:current.expiresAt,issuedAt:current.issuedAt,
    limitNano:old.limitNano,count:old.count,action:current.action})
}
