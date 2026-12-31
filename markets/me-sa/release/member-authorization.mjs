// Independent legal and release authorities sign the same bytes. Public keys and
// the machine's binding come from the operator, never from the signed payload.
import {createPublicKey,verify} from 'node:crypto'
import {types} from 'node:util'
import {sha,insist,verifyPeriod} from './manifest.mjs'
import {memberSocketPort,validateMemberIngress} from './member-socket.mjs'
import {saApplicationHost} from '../src/site-host.mjs'
import {pilotDisclosure,publicDisclosure,publicPolicy,validDisclosure} from '../src/pilot-disclosure.mjs'

const digest=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value)
const tag=value=>typeof value==='string'&&/^sa-prod-[a-z0-9][a-z0-9-]{0,47}$/.test(value)
const exact=(o,fields)=>o&&Object.getPrototypeOf(o)===Object.prototype&&
  Reflect.ownKeys(o).length===fields.length&&fields.every(k=>{
    const d=Object.getOwnPropertyDescriptor(o,k)
    return d?.enumerable&&Object.hasOwn(d,'value')
  })
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value)

function check(data,approval){
  const key=createPublicKey(approval.key)
  insist(key.asymmetricKeyType==='ed25519'&&Buffer.isBuffer(approval.signature)&&approval.signature.length===64&&
    verify(null,data,key,approval.signature),'MEMBER_SIGNATURE')
  return key
}
export function authenticateMember({data,legal,release,binding:b,installed,now}){
  insist(Buffer.isBuffer(data)&&data.length<=4096,'MEMBER_DATA')
  insist(!check(data,legal).equals(check(data,release)),'MEMBER_SIGNERS')
  const m=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(data))
  insist(data.equals(Buffer.from(JSON.stringify(m)))&&exact(m,['market','environment','releaseId','sourceRevision',
    'buildDigest','schemaVersion','providerSet','policyVersion','contentPack','evalReport','bindingDigest',
    'decisionDigest','cohortDigest','limitNano','issuedAt','expiresAt'])&&
    m.market==='SA'&&m.environment==='PRODUCTION'&&tag(m.releaseId)&&m.schemaVersion===(m.releaseId.startsWith('sa-prod-public-story-')?15:14)&&
    m.policyVersion==='SA-18-v1'&&JSON.stringify(m.providerSet)==='["resend","gpt-6-luna"]'&&
    [m.contentPack,m.evalReport,m.decisionDigest,m.cohortDigest,m.sourceRevision,m.buildDigest].every(digest)&&
    Number.isSafeInteger(m.limitNano)&&m.limitNano>=12627875,'MEMBER_MANIFEST')
  insist(installed.buildDigest===m.buildDigest&&installed.sourceRevision===m.sourceRevision,'MEMBER_BUILD')
  const fields=['market','environment','domain','issuer','project','keyDomain','bucket','realm','listenPort',
    'dbPort','certificate','credentials']
  insist(!types.isProxy(b),'MEMBER_BINDING')
  const activated=b&&Object.hasOwn(b,'ingress')
  if(activated)fields.push('ingress')
  insist(exact(b,fields)&&b.market==='SA'&&b.environment==='PRODUCTION'&&b.domain===saApplicationHost&&
    b.issuer==='https://'+saApplicationHost&&tag(b.project)&&tag(b.keyDomain)&&b.bucket==='BUNDLED'&&uuid(b.realm)&&
    [b.dbPort,b.listenPort].every(p=>Number.isInteger(p)&&p>=1024&&p<=65535)&&b.dbPort!==b.listenPort&&
    digest(b.certificate)&&digest(b.credentials)&&(!activated||b.listenPort===memberSocketPort),'MEMBER_BINDING')
  const ingress=activated?validateMemberIngress(b.ingress):null
  const publicRegistration=m.releaseId.startsWith('sa-prod-public-')
  if(publicRegistration){
    insist(activated&&m.limitNano<=publicPolicy.maxNanoUSD&&validDisclosure(pilotDisclosure)&&
      m.contentPack===sha(JSON.stringify(publicDisclosure))&&m.cohortDigest===sha(JSON.stringify(publicPolicy)),
      'PUBLIC_POLICY')
  }
  // The signed release ID fixes the pilot profile. Never infer it from missing evidence.
  if(m.releaseId.startsWith('sa-prod-solo-')){
    insist(activated&&m.limitNano<=1000000000&&validDisclosure(pilotDisclosure)&&
      m.contentPack===sha(JSON.stringify(pilotDisclosure)),'MEMBER_DISCLOSURE')
  }
  insist(sha(JSON.stringify(b))===m.bindingDigest,'MEMBER_BINDING')
  verifyPeriod(m,now)
  const result={realm:b.realm,releaseDigest:sha(data),cohortDigest:m.cohortDigest,limitNano:m.limitNano,expiresAt:m.expiresAt}
  if(activated)result.ingress=ingress
  if(publicRegistration)result.publicRegistration=true
  if(m.schemaVersion===15)result.stories=true
  return Object.freeze(result)
}
