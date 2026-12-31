// Explicit, site-bound identity service. Not installed by the demo, owner launcher, or public routes.
// A trusted provisioning client supplies the initial invitations. The runtime cannot add addresses.
import {createHmac} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {domainToASCII} from 'node:url'
import {one,transaction,verifyStores} from './data.mjs'
import {productionMemberBinding} from './member-site.mjs'
import {identityEngine,requireThat} from './identity.mjs'
import {submitVerification} from './verification-mail.mjs'
import {idValid} from './content.mjs'

// Product policy: single ASCII dot-atom mailbox, case-insensitive identity, IDNA domain.
// Preserve dots and plus tags. Never infer provider-specific aliases, accept headers or silently trim.
export function canonicalEmail(value){
  requireThat(typeof value==='string'&&value.length<=320)
  const parts=value.split('@'),[local,host]=parts
  requireThat(parts.length===2&&local.length<=64&&/^[a-zA-Z0-9!#$%&'*+\/=?^_\x60{|}~-]+(?:\.[a-zA-Z0-9!#$%&'*+\/=?^_\x60{|}~-]+)*$/.test(local))
  requireThat(host.length<=253&&/^[\p{L}\p{N}\p{M}.-]+$/u.test(host))
  const domain=domainToASCII(host).toLowerCase(),labels=domain.split('.')
  requireThat(labels.length>=2&&labels.every(x=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(x))&&
    /[a-z]/.test(labels.at(-1))&&!['invalid','localhost','local','test','example'].includes(labels.at(-1)))
  const normalized=local.toLowerCase()+'@'+domain
  requireThat(normalized.length<=254)
  return normalized
}
function binding(ok){requireThat(ok,'REGISTRATION_BINDING')}
function siteKey(secret,realm){
  binding(Buffer.isBuffer(secret)&&secret.length===32&&idValid(realm))
  return createHmac('sha256',secret).update('SA:registered:v1:'+realm.toLowerCase()).digest()
}
const mac=(key,purpose,value)=>createHmac('sha256',key).update(JSON.stringify([purpose,value])).digest('hex')
export const registeredEmailIndex=(secret,email,realm)=>mac(siteKey(secret,realm),'email',canonicalEmail(email))

// One transaction, no plaintext in SQL parameters or rows. Reattachment has no path to this code.
export async function provisionRegisteredIdentity({admin,secret,emails,batch,expires,now=Date.now}){
  binding(Buffer.isBuffer(secret)&&secret.length===32&&typeof now==='function'&&typeof admin?.connect==='function')
  requireThat(Array.isArray(emails)&&emails.length>=1&&emails.length<=5&&typeof batch==='string'&&
    /^SA-[A-Z0-9-]{1,40}$/.test(batch)&&Number.isSafeInteger(expires)&&expires>now(),'REGISTRATION_COHORT')
  const recipients=Array.from(emails,canonicalEmail)
  requireThat(new Set(recipients).size===recipients.length,'REGISTRATION_COHORT')
  const migration=await readFile(new URL('../db/registered-identity.sql',import.meta.url),'utf8')
  return transaction(admin,null,async c=>{
    const site=await one(c,"select realm_id from sa.realm where current_database()='qiyu_sa_lab' and market='SA' and stage='SYNTHETIC' and revision=2")
    binding(site)
    const realm=site.realm_id,key=siteKey(secret,realm)
    await c.query(migration)
    await c.query('insert into sa.registered_site(realm_id,proof) values($1,$2)',[realm,mac(key,'site','attach')])
    await c.query('insert into sa.invites(email_key,batch,expires) select recipient,$2,$3 from unnest($1::text[]) recipient',
      [recipients.map(email=>mac(key,'email',email)),batch,expires])
    return {realm}
  })
}

export async function createRegisteredIdentity(options){
  const {stores,secret,realm,mailbox,now=Date.now,trackDelivery}=options??{}
  binding(options&&Object.keys(options).every(k=>['stores','secret','realm','mailbox','now','trackDelivery'].includes(k))&&
    typeof stores?.identity?.query==='function'&&typeof mailbox==='function'&&typeof now==='function'&&
    (trackDelivery===undefined||typeof trackDelivery==='function'))
  const key=siteKey(secret,realm)
  const site=productionMemberBinding(stores)
  binding(site?site.realm===realm:await verifyStores(stores)===realm)
  const role=await one(stores.identity,"select not has_table_privilege(current_user,'sa.invites','INSERT') and to_regclass('sa.registered_site') is not null as ready")
  binding(role?.ready)
  const attach=c=>one(c,'select sa.activate_registered($1) as result',[mac(key,'site','attach')])
  if(site){
    await transaction(stores.ops,null,async c=>{
      await c.query('set transaction read only')
      binding((await attach(c))?.result==='ATTACHED')
    })
  }else binding(['INITIALIZED','ATTACHED'].includes((await attach(stores.ops))?.result))
  const canRegister=site?async c=>(await one(c,'select sa.member_ready() as ok'))?.ok===true:undefined
  const {invite:unused,...session}=identityEngine({stores,secret:key,now,mailbox,trackDelivery},
    {canonical:canonicalEmail,mac,send:submitVerification,canRegister,publicRegistration:site?.publicRegistration===true})
  return Object.freeze(session)
}
