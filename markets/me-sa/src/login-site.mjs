// The isolated harness injects the site profile through a private channel. No environment fallback.
import {createHash,createHmac} from 'node:crypto'
import {localRealm} from './isolation.mjs'
import {emailIndex} from './identity.mjs'
import {idValid} from './content.mjs'
import {one} from './data.mjs'

const bindings=new WeakMap()
export function attachLoginSite(stores,descriptor,secret){
  if(!Buffer.isBuffer(secret)||secret.length!==32||!idValid(descriptor?.realm)||
    !['market','environment','issuer','audience','database'].every(k=>Object.hasOwn(descriptor,k)&&descriptor[k]===localRealm[k])||
    Object.keys(descriptor).length!==6||bindings.has(stores))throw Error('LOGIN_BINDING')
  const {market,environment,issuer,audience,database,realm}=descriptor
  const derive=purpose=>createHmac('sha256',secret)
    .update(JSON.stringify(['sa-site-v1',market,environment,issuer,audience,database,realm,purpose])).digest()
  const identity=derive('identity'),proof=derive('provision').toString('hex')
  const cohort=Array.from({length:5},(_,i)=>emailIndex(identity,'guest'+(i+1)+'@example.invalid'))
  const cohortProof=createHash('sha256').update(cohort.join('|')).digest('hex')
  bindings.set(stores,{realm,identity,proof,cohort,display:derive('display'),csrf:derive('csrf').toString('hex')})
  return {realm,proof,cohortProof}
}
export async function activateLogin(stores,realm,mode,{freshOnly=false}={}){
  const site=bindings.get(stores)
  if(!site||site.realm!==realm)throw Error('LOGIN_BINDING')
  const result=await one(stores.ops,'select sa.activate_login($1,$2,$3) as status',[site.proof,mode,site.cohort])
  if(freshOnly&&result?.status!=='INITIALIZED')throw Error('LOGIN_BINDING')
  if(!['INITIALIZED','ATTACHED'].includes(result?.status))throw Error('LOGIN_BINDING')
  return {secret:site.identity,displayKey:site.display,csrf:site.csrf}
}
