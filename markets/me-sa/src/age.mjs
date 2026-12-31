// SA age assurance. Test dates stay inside the synthetic issuer only.
// No real vendor keys, IDs, dates of birth, documents or biometrics arrive via the HTTP interface.
import {generateKeyPairSync,randomBytes,randomUUID,sign,verify} from 'node:crypto'
import {serviceDay} from './policy.mjs'
import {ageProviderProfile} from './age-provider.mjs'

const leap=y=>y%4===0&&(y%100!==0||y%400===0)
const cases=new Set(['fixture-adult','fixture-minor','fixture-unknown'])
const labPolicy=Object.freeze({minimum:18,leap:'REVIEW'})
const decisions=['VERIFIED','MINOR','REVIEW']
const closed=()=>({age:'REVIEW',unavailable:true})
const lifetime=60_000
const encode=x=>Buffer.from(JSON.stringify(x))

export function ageAt(birth,at,policy){
  if(!Number.isSafeInteger(at)||at<0||at>253402289999999||
    !Number.isInteger(policy?.minimum)||policy.minimum<1||policy.minimum>150||
    !['FEB28','MAR01','REVIEW'].includes(policy.leap)||
    typeof birth!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(birth))return 'REVIEW'
  const [year,m,d]=birth.split('-').map(Number)
  const days=[0,31,leap(year)?29:28,31,30,31,30,31,31,30,31,30,31]
  const day=serviceDay(at)
  if(year<1||m<1||m>12||d<1||d>days[m]||birth>day)return 'REVIEW'
  const eligibleYear=year+Math.max(18,policy.minimum)
  const current=Number(day.slice(0,4))
  if(current!==eligibleYear)return current<eligibleYear?'MINOR':'VERIFIED'
  const date=day.slice(5)
  if(m===2&&d===29&&!leap(current)&&date==='02-28'){
    if(policy.leap==='REVIEW')return 'REVIEW'
    return policy.leap==='FEB28'?'VERIFIED':'MINOR'
  }
  return date>=birth.slice(5)?'VERIFIED':'MINOR'
}

export function syntheticAgeSource(){
  const {privateKey,publicKey}=generateKeyPairSync('ed25519')
  return Object.freeze({
    publicKey,
    attest(q,sample){
      const birth=sample==='fixture-adult'?'1992-03-08':sample==='fixture-minor'?serviceDay(q.issued):null
      const claims={...q,decision:ageAt(birth,q.issued,labPolicy)}
      return {claims,signature:sign(null,encode(claims),privateKey).toString('base64url')}
    }
  })
}

// The account, session and pending status remain in the caller's transaction context.
// Each attempt has a fresh challenge and a single-use completion function checked under the final lock.
export function createAgeGate(source,now=Date.now){
  const provider=ageProviderProfile(source)
  const {publicKey,attest}=provider??source??{}
  if(publicKey?.type!=='public'||publicKey.asymmetricKeyType!=='ed25519'||typeof attest!=='function')
    throw Error('AGE_SOURCE_REQUIRED')
  return async sample=>{
    if(!provider&&!cases.has(sample))throw Error('SYNTHETIC_ONLY')
    const profile=provider?provider.challenge(sample):{iss:'sa-local-check',aud:'ME-SA-SYNTHETIC',policy:'SA-LAB-18-REVIEW-v1'}
    const issued=now()
    if(!Number.isSafeInteger(issued)||issued<0||!Number.isSafeInteger(issued+lifetime))throw Error('CLOCK')
    const challenge=Object.freeze({...profile,
      transaction:randomUUID(),nonce:randomBytes(32).toString('base64url'),issued,expires:issued+lifetime})
    let receipt,timer,consumed=false
    const controller=new AbortController()
    try{
      const timeout=new Promise(resolve=>{
        timer=setTimeout(()=>{controller.abort();resolve(null)},lifetime)
      })
      receipt=structuredClone(await Promise.race([attest(challenge,sample,{signal:controller.signal}),timeout]))
    }catch{
      // Distinguish an unavailable verifier from a signed request for review.
      receipt=null
    }finally{clearTimeout(timer)}
    return ()=>{
      if(consumed)throw Error('AGE_USED')
      consumed=true
      const at=now()
      if(!Number.isSafeInteger(at)||at<issued||at>=challenge.expires||!receipt||
        Object.keys(receipt).length!==2)return closed()
      const {claims,signature}=receipt
      if(!claims||Object.getPrototypeOf(claims)!==Object.prototype||
        Object.keys(claims).length!==Object.keys(challenge).length+1||
        !Object.entries(challenge).every(([k,v])=>Object.hasOwn(claims,k)&&claims[k]===v)||
        !decisions.includes(claims.decision)||typeof signature!=='string'||!/^[\w-]{86}$/.test(signature))return closed()
      const sig=Buffer.from(signature,'base64url')
      if(sig.toString('base64url')!==signature||!verify(null,encode(claims),publicKey,sig))return closed()
      return {age:claims.decision}
    }
  }
}
