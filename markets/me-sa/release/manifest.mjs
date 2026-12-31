// Deployment metadata only. The trust mount belongs to the operator, never to the build.
import {createHash,createPublicKey,verify} from 'node:crypto'
import {readdir,readFile,lstat} from 'node:fs/promises'
import {join} from 'node:path'
import {isSaudiSiteHost} from './site-host.mjs'

export function insist(ok,code){if(!ok)throw Error(code)}
export const sha=value=>createHash('sha256').update(value).digest('hex')
const digest=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x)
const tag=x=>typeof x==='string'&&/^sa-stg-[a-z0-9][a-z0-9-]{1,47}$/.test(x)
function fields(obj,names){
  return obj&&Object.getPrototypeOf(obj)===Object.prototype&&Object.keys(obj).length===names.length&&names.every(k=>Object.hasOwn(obj,k))
}
const bindingKeys=['market','environment','realm','domain','issuer','project','keyDomain','bucket',
  'dbPort','assetPort','listenPort','dbCA','assetCA']
export function bindings(b){
  insist(fields(b,bindingKeys)&&b.market==='SA'&&b.environment==='STAGING'&&
    typeof b.realm==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(b.realm),'BINDING')
  const site=b.domain,ports=[b.dbPort,b.assetPort,b.listenPort]
  insist(isSaudiSiteHost(site)&&b.issuer==='https://'+site,'DOMAIN')
  insist([b.project,b.keyDomain,b.bucket].every(tag)&&ports.every(p=>Number.isSafeInteger(p)&&p>=1024&&p<=65535)&&
    new Set(ports).size===3&&digest(b.dbCA)&&digest(b.assetCA),'BINDING')
  return b
}
export function seal(b){
  bindings(b)
  return sha(JSON.stringify(bindingKeys.map(k=>[k,b[k]])))
}
export function verifyPeriod(m,now){
  insist([now,m.issuedAt,m.expiresAt].every(t=>Number.isSafeInteger(t)&&t>0)&&
    m.issuedAt<=now&&now<m.expiresAt,'PERIOD')
}
export function authenticate({data,signature,key,binding,installed,now}){
  const root=createPublicKey(key)
  insist(root.asymmetricKeyType==='ed25519'&&signature.length===64&&verify(null,data,root,signature),'SIGNATURE')
  const manifest=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(data))
  const m=manifest
  insist(fields(m,['market','environment','releaseId','sourceRevision','buildDigest','schemaVersion','policyVersion',
    'providerSet','contentPack','evalReport','bindingDigest','issuedAt','expiresAt'])&&
    m.market==='SA'&&m.environment==='STAGING'&&tag(m.releaseId)&&digest(m.sourceRevision)&&
    m.schemaVersion===1&&m.policyVersion==='restricted-1'&&m.contentPack==='disabled'&&
    Array.isArray(m.providerSet)&&m.providerSet.length===0&&m.evalReport==='incomplete','RELEASE')
  insist(digest(installed)&&installed===m.buildDigest,'ARTIFACT')
  insist(m.bindingDigest===seal(binding),'BINDING')
  verifyPeriod(m,now)
  return Object.freeze(m)
}
export async function readRegular(file,maxBytes){
  const s=await lstat(file)
  insist(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.size>0&&s.size<=maxBytes,'FILE')
  return readFile(file)
}
// The signed tree includes all installed dependencies. No sidecar, mutable config or secret lives here.
export async function fingerprint(root){
  const entries=[]
  async function walk(dir,prefix){
    for(const name of (await readdir(dir)).sort()){
      const path=join(dir,name)
      const stat=await lstat(path)
      insist(!stat.isSymbolicLink()&&/^[A-Za-z0-9._@-]+$/.test(name),'UNSAFE_ENTRY')
      if(stat.isDirectory())await walk(path,prefix+name+'/')
      else entries.push([prefix+name,sha(await readRegular(path,4*1024*1024))])
    }
  }
  await walk(root,'')
  return {buildDigest:sha(JSON.stringify(entries)),entries}
}
