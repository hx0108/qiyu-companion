// A server-side, explicitly configured trust boundary. No HTTP client, key loading or default issuer.
// The provider must redeem the opaque proof only once and bind it to the requesting user's flow.
// A provider reference is not an age assertion, a subject identifier or a browser-supplied decision.
import {createHash,KeyObject} from 'node:crypto'
import {saApplicationHost} from './site-host.mjs'

const providers=new WeakMap()
const fields=['issuer','audience','policy','publicKey','attest']
function providerOrigin(value){
  if(typeof value!=='string'||value.length>270)return false
  const url=URL.parse(value)
  return url?.protocol==='https:'&&url.origin===value&&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(url.hostname)&&
    !/(^|\.)(?:qualisense\.top|localhost|local)$/.test(url.hostname)
}
export function isAgeReference(value){
  return typeof value==='string'&&/^[A-Za-z0-9_-]{43}$/.test(value)&&Buffer.from(value,'base64url').toString('base64url')===value
}
export function createAgeProvider(config){
  if(!config||Object.getPrototypeOf(config)!==Object.prototype||
    Object.keys(config).length!==fields.length||!fields.every(key=>Object.hasOwn(config,key)))throw Error('AGE_PROVIDER_CONFIG')
  const {issuer,audience,policy,publicKey,attest}=config
  if(!providerOrigin(issuer)||audience!=='https://'+saApplicationHost||issuer===audience||
    typeof policy!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(policy)||/^sa-lab-/i.test(policy)||
    !(publicKey instanceof KeyObject)||publicKey.type!=='public'||publicKey.asymmetricKeyType!=='ed25519'||
    typeof attest!=='function')throw Error('AGE_PROVIDER_CONFIG')
  const source=Object.freeze({})
  providers.set(source,Object.freeze({publicKey,attest,challenge(reference){
    if(!isAgeReference(reference))throw Error('AGE_REFERENCE')
    return {iss:issuer,aud:audience,policy,referenceDigest:createHash('sha256').update(reference).digest('base64url')}
  }}))
  return source
}

export const isAgeProvider=source=>providers.has(source)
export const ageProviderProfile=source=>providers.get(source)
