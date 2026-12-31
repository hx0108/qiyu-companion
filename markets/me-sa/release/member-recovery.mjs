// Offline operator process only. Contains opaque owner IDs. No email keys, sessions or grants.
// A signed, separately stored CURRENT erasure checkpoint is required at recovery time.
// It is not a system backup or an authorization to start the application.
import {createCipheriv,createDecipheriv,randomBytes,sign,verify} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {sha} from './manifest.mjs'

const day=86400000,maxBytes=32*1024*1024
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(x)
const hex=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x)
const size=x=>Number.isSafeInteger(x)&&x>=0
const decimal=x=>typeof x==='string'&&/^(0|[1-9]\d{0,18})$/.test(x)
const text=(x,max)=>typeof x==='string'&&x.length>0&&!x.includes('\0')&&x.length<=max
const keys=(obj,s)=>obj&&Object.getPrototypeOf(obj)===Object.prototype&&
  Object.keys(obj).length===s.split(' ').length&&s.split(' ').every(name=>Object.hasOwn(obj,name))
const assert=(ok,code='MEMBER_COPY_INVALID')=>{if(!ok)throw Error(code)}
const keyOk=k=>Buffer.isBuffer(k)&&k.length===32
const turnKey=t=>t.owner+'/'+t.id
const fingerprint=r=>sha(JSON.stringify(r))
const header='realm release cluster at cursor cost'
const rows=(items,key,valid)=>{
  assert(Array.isArray(items))
  const seen=new Set()
  for(const item of items){
    assert(valid(item)&&!seen.has(key(item)))
    seen.add(key(item))
  }
  return seen
}

function common(p){
  assert(uuid(p.realm)&&hex(p.release)&&hex(p.cluster)&&size(p.at)&&p.at>0&&decimal(p.cursor))
  const c=p.cost
  assert(keys(c,'attempts charged observed held')&&size(c.attempts)&&size(c.charged)&&c.charged<=c.attempts&&
    decimal(c.observed)&&decimal(c.held)&&BigInt(c.held)===BigInt(c.attempts-c.charged)*12627875n)
  const members=rows(p.owners,x=>x,uuid)
  rows(p.requests,r=>r.owner+'/'+r.request,r=>keys(r,'owner request scope target')&&
    uuid(r.owner)&&uuid(r.target)&&uuid(r.request)&&['message','thread','account','preference'].includes(r.scope)&&
    (r.scope!=='account'||r.target===r.owner))
  assert(BigInt(p.cursor)>=5n*BigInt(p.requests.length))
  return members
}

function validateCopy(p){
  assert(keys(p,header+' owners turns assets requests'))
  const members=common(p)
  const turns=rows(p.turns,turnKey,r=>keys(r,'owner id thread created expires body reply mode')&&members.has(r.owner)&&
    uuid(r.id)&&uuid(r.thread)&&size(r.created)&&size(r.expires)&&r.created<=p.at&&p.at<r.expires&&
    r.expires-r.created<=30*day&&text(r.body,8192)&&text(r.reply,16384)&&['MANUAL','NO_MEMORY'].includes(r.mode))
  rows(p.assets,turnKey,r=>keys(r,'owner id source version dimension value')&&uuid(r.id)&&uuid(r.source)&&
    members.has(r.owner)&&turns.has(r.owner+'/'+r.source)&&size(r.version)&&r.version>0&&text(r.dimension,100)&&text(r.value,4000))
  return p
}

function seal(kind,value,key,signer){
  assert(keyOk(key)&&signer?.type==='private'&&signer.asymmetricKeyType==='ed25519','MEMBER_COPY_KEY')
  const clear=Buffer.from(JSON.stringify(value))
  try{
    assert(clear.length<=maxBytes,'MEMBER_COPY_SIZE')
    const iv=randomBytes(12),label=Buffer.from('SA14-'+kind+'-1')
    const cipher=createCipheriv('aes-256-gcm',key,iv)
    cipher.setAAD(label)
    const ciphertext=Buffer.concat([iv,cipher.update(clear),cipher.final(),cipher.getAuthTag()])
    return Buffer.concat([sign(null,Buffer.concat([label,ciphertext]),signer),ciphertext])
  }finally{clear.fill(0)}
}

function unpack(kind,bytes,key,trust){
  assert(keyOk(key)&&trust?.type==='public'&&trust.asymmetricKeyType==='ed25519'&&Buffer.isBuffer(bytes)&&
    bytes.length>92&&bytes.length<=maxBytes+92,'MEMBER_COPY_KEY')
  const label=Buffer.from('SA14-'+kind+'-1')
  assert(verify(null,Buffer.concat([label,bytes.subarray(64)]),trust,bytes.subarray(0,64)),'MEMBER_COPY_SIGNATURE')
  let clear
  try{
    const cipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(64,76))
    cipher.setAAD(label)
    cipher.setAuthTag(bytes.subarray(-16))
    clear=cipher.update(bytes.subarray(76,-16))
    cipher.final()
    return JSON.parse(clear.toString('utf8'))
  }catch{throw Error('MEMBER_COPY_OPEN')}
  finally{clear?.fill(0)}
}

export function sealMemberCopy(source,key,signer){
  return seal('copy',validateCopy(source),key,signer)
}

export function sealMemberLedger(current,copy,key,signer){
  validateCopy(current)
  const compact=({owner,id,...rest})=>({owner,id,hash:fingerprint({owner,id,...rest})})
  const ledger=seal('ledger',{...current,copy:sha(copy),
    turns:current.turns.map(compact),assets:current.assets.map(compact)},key,signer)
  // Pin this on the independent ledger store, never read a head from the backup location.
  return {ledger,head:sha(ledger)}
}

export function memberReplayPlan({copy,ledger,head,realm,release,archiveKey,ledgerKey,archivePublic,ledgerPublic},now=Date.now()){
  assert(size(now)&&hex(head)&&Buffer.isBuffer(ledger)&&ledger.length<=maxBytes+92&&sha(ledger)===head,'MEMBER_LEDGER_STALE')
  assert(keyOk(archiveKey)&&keyOk(ledgerKey)&&!archiveKey.equals(ledgerKey)&&
    archivePublic?.type==='public'&&ledgerPublic?.type==='public'&&!archivePublic.equals(ledgerPublic),'MEMBER_KEY_SEPARATION')
  const source=validateCopy(unpack('copy',copy,archiveKey,archivePublic))
  const live=unpack('ledger',ledger,ledgerKey,ledgerPublic)
  assert(keys(live,header+' owners turns assets requests copy')&&live.copy===sha(copy)&&live.realm===realm&&
    live.release===release&&source.realm===realm&&source.release===release&&live.cluster===source.cluster,'MEMBER_BINDING')
  const allowed=common(live)
  assert(source.at<=live.at&&live.at<=now&&now-source.at<30*day&&now-live.at<60000,'MEMBER_EXPIRED')
  assert(BigInt(live.cursor)>=BigInt(source.cursor)&&live.cost.attempts>=source.cost.attempts&&
    live.cost.charged>=source.cost.charged&&BigInt(live.cost.observed)>=BigInt(source.cost.observed),'MEMBER_REGRESSION')
  const deny=new Set(live.requests.map(r=>[r.owner,r.scope,r.target].join('/')))
  const pending=new Set(live.requests.map(fingerprint))
  for(const r of source.requests)assert(pending.has(fingerprint(r))||deny.has(r.owner+'/account/'+r.owner),'MEMBER_LEDGER_GAP')
  const ids=new Set(source.owners.filter(o=>allowed.has(o)&&!deny.has(o+'/account/'+o)))
  const index=list=>{
    rows(list,turnKey,r=>keys(r,'owner id hash')&&allowed.has(r.owner)&&uuid(r.id)&&hex(r.hash))
    return new Map(list.map(r=>[turnKey(r),r.hash]))
  }
  const t=index(live.turns),a=index(live.assets)
  const matches=(map,r)=>map.get(turnKey(r))===fingerprint({owner:r.owner,id:r.id,...r})
  const turns=source.turns.filter(r=>ids.has(r.owner)&&r.expires>now&&matches(t,r)&&
    !deny.has(r.owner+'/message/'+r.id)&&!deny.has(r.owner+'/thread/'+r.thread))
  const sources=new Set(turns.filter(r=>r.mode==='MANUAL').map(turnKey))
  const assets=source.assets.filter(r=>sources.has(r.owner+'/'+r.source)&&matches(a,r)&&
    !deny.has(r.owner+'/preference/'+r.id))
  return {realm,head,releaseAllowed:false,owners:[...ids],turns,assets,cost:live.cost,
    cutoff:live.at,expires:source.at+30*day,cursor:live.cursor,cluster:live.cluster}
}

// Use a fresh operator connection. No site transport or application credentials accepted.
export async function readMemberSnapshot(pool,{realm,releaseDigest}){
  assert(uuid(realm)&&hex(releaseDigest),'MEMBER_SOURCE_BINDING')
  const sql=await readFile(new URL('member-recovery-read.sql',import.meta.url),'utf8')
  const client=await pool.connect()
  let complete=false
  try{
    await client.query('begin isolation level repeatable read read only')
    await client.query("set local search_path=pg_catalog; set local statement_timeout='10s'; set local lock_timeout='1s'")
    const {rows}=await client.query(sql,[realm,releaseDigest])
    assert(rows.length===1&&rows[0].valid,'MEMBER_SOURCE_BINDING')
    const {complete:ledgerOK,balanced,valid,...row}=rows[0]
    assert(ledgerOK,'MEMBER_LEDGER_GAP')
    assert(balanced,'MEMBER_BUDGET_MISMATCH')
    row.at=Number(row.at)
    validateCopy(row)
    await client.query('commit')
    complete=true
    return row
  }finally{
    // Discard any connection which might still have an open transaction.
    client.release(!complete)
  }
}

export async function restoreMemberQuarantine(sql,input){
  const script=await readFile(new URL('member-recovery-write.sql',import.meta.url),'utf8')
  const plan=memberReplayPlan(input)
  // psql COPY from stdin only. The envelope cannot supply SQL, identifiers or server paths.
  const payload=Buffer.from(JSON.stringify(plan))
  try{
    assert(payload.length<=maxBytes,'MEMBER_COPY_SIZE')
    assert(script.split('__COPY_DATA__').length===2)
    const result=await sql(script.replace('__COPY_DATA__',payload.toString('base64')))
    assert(result==='MEMBER_QUARANTINE_HELD','MEMBER_RESTORE_NOT_CONFIRMED')
    return {owners:plan.owners.length,turns:plan.turns.length,assets:plan.assets.length,
      charges:plan.cost.attempts,releaseAllowed:false}
  }finally{payload.fill(0)}
}
