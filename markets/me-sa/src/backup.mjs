// Offline SA lab only. Never export chat text or credentials in a recovery checkpoint.
// A verified checkpoint authorizes a quarantine exercise, never service resumption.
import {createHash,randomUUID,sign,verify} from 'node:crypto'
import {idValid} from './content.mjs'
import {one} from './data.mjs'

function requireValue(ok,code='INVALID_LEDGER'){if(!ok)throw Error(code)}
const sha=data=>createHash('sha256').update(data).digest('hex')
const stamp=n=>Number.isSafeInteger(n)&&n>0
const hex=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x)
function exact(value,names){
  return value&&Object.getPrototypeOf(value)===Object.prototype&&Object.keys(value).length===names.length&&
    names.every(name=>Object.hasOwn(value,name))
}
function rows(items,keys,identity,extra=()=>true){
  requireValue(Array.isArray(items))
  const seen=new Set()
  for(const value of items){
    requireValue(exact(value,keys)&&keys.every(k=>k==='hash'?hex(value[k]):k==='scope'||idValid(value[k]))&&extra(value))
    const id=identity(value)
    requireValue(!seen.has(id))
    seen.add(id)
  }
}
function validate(value){
  requireValue(exact(value,['realm','cursor','requests','accounts','turns','assets'])&&idValid(value.realm)&&
    typeof value.cursor==='string'&&/^(0|[1-9][0-9]{0,18})$/.test(value.cursor))
  rows(value.requests,['owner','request','scope','target'],v=>v.owner+v.request,
    v=>['message','thread','preference','account'].includes(v.scope)&&(v.scope!=='account'||v.target===v.owner))
  rows(value.accounts,['owner'],v=>v.owner)
  rows(value.turns,['owner','id','hash'],v=>v.owner+v.id)
  rows(value.assets,['owner','id','source','hash'],v=>v.owner+v.id)
  return value
}
export const watermark=value=>sha(JSON.stringify(validate(value)))
const signed=(payload,key)=>{
  requireValue(key?.asymmetricKeyType==='ed25519','SIGNING_KEY')
  const data=JSON.stringify(payload)
  return {data,signature:sign(null,Buffer.from(data),key)}
}
const read=(envelope,key)=>{
  requireValue(key?.asymmetricKeyType==='ed25519'&&typeof envelope?.data==='string'&&
    Buffer.isBuffer(envelope.signature)&&envelope.signature.length===64&&
    verify(null,Buffer.from(envelope.data),key,envelope.signature),'SIGNATURE')
  return JSON.parse(envelope.data)
}
export function sealBackup({bytes,privateKey,realm,now}){
  requireValue(Buffer.isBuffer(bytes)&&bytes.subarray(0,5).toString()==='PGDMP'&&idValid(realm)&&stamp(now),'ARCHIVE')
  return signed({kind:'SA_SYNTHETIC_PG16_V13',id:randomUUID(),realm,at:now,hash:sha(bytes)},privateKey)
}
export function checkpoint({inventory,archive,privateKey,now}){
  requireValue(stamp(now)&&validate(inventory).realm===JSON.parse(archive.data).realm,'BINDING')
  return signed({kind:'SA_SYNTHETIC_REPLAY_V1',archive:sha(archive.data),at:now,inventory},privateKey)
}
export function openBackup({bytes,archive,sheet,publicKey,expected,realm,now}){
  const a=read(archive,publicKey),s=read(sheet,publicKey)
  requireValue(exact(a,['kind','id','realm','at','hash'])&&a.kind==='SA_SYNTHETIC_PG16_V13'&&
    idValid(a.id)&&a.realm===realm&&Buffer.isBuffer(bytes)&&a.hash===sha(bytes),'ARCHIVE')
  requireValue(exact(s,['kind','archive','at','inventory'])&&s.kind==='SA_SYNTHETIC_REPLAY_V1'&&
    s.archive===sha(archive.data)&&s.inventory?.realm===realm,'BINDING')
  requireValue([a.at,s.at,now].every(stamp)&&a.at<=s.at&&s.at<=now&&now-a.at<30*86400000&&now-s.at<60000,'EXPIRED')
  requireValue(hex(expected)&&watermark(s.inventory)===expected,'STALE_LEDGER')
  return {inventory:s.inventory,at:now,releaseAllowed:false}
}

// A single statement observes all committed obligations and current versions at the same snapshot.
// The BACKUP obligation survives cleanup of an account's older scope-specific jobs.
export async function readInventory(client,at){
  requireValue(stamp(at),'CLOCK')
  const row=await one(client,`with tasks as (
    select owner,request_id as request,scope,subject as target,count(*) as n,
      count(distinct destination) as destinations,bool_and(created<=$1) as timely
    from sa.erase_outbox group by owner,request_id,scope,subject
  ), requested as (
    select owner,id as request,scope,target from sa.deletion_jobs
    union all select owner,id,'account',owner from sa.receipts
  ), alive as (
    select a.owner from sa.accounts a join sa.members m using(owner)
    where m.active and a.status='OPEN'
  )
  select realm_id as realm,current_database()='qiyu_sa_lab' and market='SA' and stage='SYNTHETIC' and
    revision=2 and current_setting('server_version_num')::int between 160000 and 169999 and
    to_regclass('sa.mail_attempts') is not null and
    to_regclass('sa.activity_windows') is not null and
    to_regclass('sa.restart_cases') is not null and to_regclass('sa.restart_leases') is not null and
    to_regclass('sa.rights_limits') is not null and to_regprocedure('sa.exchange_receipt(text,text,bigint)') is not null and
    to_regclass('sa.login_site') is not null and to_regprocedure('sa.activate_login(text,text,text[])') is not null and
    exists(select from pg_trigger where tgrelid=to_regclass('sa.switches') and tgname='on_switch'
      and tgfoid=to_regprocedure('sa.guard_switch()') and tgenabled='O') and
    exists(select from pg_trigger where tgrelid=to_regclass('sa.accounts') and tgname='on_activity_stop' and tgenabled='O') and
    exists(select from pg_constraint where conrelid=to_regclass('sa.accounts') and conname='explicit_nickname' and convalidated) as valid,
    not exists(select from tasks where n<>5 or destinations<>5 or not timely) and
    not exists(select owner,request,scope,target from requested except select owner,request,scope,target from tasks) and
    not exists(select from tasks t where not exists(
       select from requested r where r.owner=t.owner and (r.scope='account' or
       (r.request=t.request and r.scope=t.scope and r.target=t.target)))) and
    not exists(select from sa.erase_outbox q where not exists(
       select from sa.erase_events e where e.item=q.item and e.stage='WAITING')) as complete,
    coalesce((select max(seq) from sa.erase_events),0)::text as cursor,
    array(select json_build_object('owner',owner,'request',request,'scope',scope,'target',target)
      from tasks order by owner,request) as requests,
    array(select json_build_object('owner',owner) from alive order by owner) as accounts,
    array(select json_build_object('owner',owner,'id',id,'hash',
       encode(sha256(convert_to(jsonb_build_array(thread,created,expires,body,reply)::text,'UTF8')),'hex'))
       from sa.turns join alive using(owner)
       where state='COMMITTED' and not erased and body is not null and expires>$1 order by owner,id) as turns,
    -- A restored ACTIVE item is always PAUSED. Hash its intended quarantine state for repeatable replay.
    array(select json_build_object('owner',owner,'id',id,'source',source,'hash',
       encode(sha256(convert_to(jsonb_build_array(dimension,value,
         case when state='ACTIVE' then 'PAUSED' else state end,version)::text,'UTF8')),'hex'))
       from sa.assets join alive using(owner) where state in ('ACTIVE','PAUSED','CONFLICT') order by owner,id) as assets
    from sa.realm`,[at])
  requireValue(row?.valid,'STORE_MISMATCH')
  requireValue(row.complete,'LEDGER_GAP')
  const {realm,cursor,requests,accounts,turns,assets}=row
  return validate({realm,cursor,requests,accounts,turns,assets})
}
