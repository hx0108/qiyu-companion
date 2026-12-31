import {one} from './data.mjs'
import {idValid} from './content.mjs'
import {requireThat as check} from './identity.mjs'

// The member endpoint accepts only the displayed impact plus explicit consent.
// Keep the original lab command shape and idempotency fingerprint unchanged.
export function confirmedImpact(scope,id,body){
  check(body&&Object.getPrototypeOf(body)===Object.prototype&&body.confirmed===true,'CONFIRM')
  const {version,count,preferences}=body
  const keys=['scope','id','version','count','preferences','confirmed']
  check(Object.keys(body).length===keys.length&&keys.every(k=>Object.hasOwn(body,k))&&
    ['thread','message'].includes(scope)&&idValid(id)&&body.scope===scope&&body.id===id&&
    typeof version==='string'&&/^[a-f0-9]{64}$/.test(version)&&
    [count,preferences].every(n=>Number.isSafeInteger(n)&&n>=0))
  return {scope,id,version,count,preferences}
}

export async function recordJob(c,scope,time,target){
  return one(c,'insert into sa.deletion_jobs(owner,created,scope,target) values(sa.actor(),$1,$2,$3) returning id as job',[time,scope,target])
}
export async function snapshot(c,account,scope,id,time,digest){
  check(['thread','message'].includes(scope) && idValid(id),'NOT_FOUND')
  if(scope==='thread')check(await one(c,'select id from sa.threads where owner=sa.actor() and id=$1 and not erased',[id]),'NOT_FOUND')
  // For thread erasure the source ID still links a retained preference after its chat expires.
  // Only count readable turns. Never select expired text or expose expired IDs in the preview.
  const rows=(await c.query(`select t.id,t.expires>$2 as readable,a.id as asset,a.version from sa.turns t
    left join sa.assets a on a.owner=t.owner and a.source=t.id and a.state<>'DELETED'
    where t.owner=sa.actor() and t.`+(scope==='thread'?'thread':'id')+`=$1 and t.state='COMMITTED' and not t.erased and ($3 or t.expires>$2)
    order by t.ordinal`,[id,time,scope==='thread'])).rows
  check(rows.length||scope==='thread','NOT_FOUND')
  const dependencies=[account.owner,account.epoch,scope,id,rows]
  if(scope==='thread'){
    // Admission and completion share the account lock. Lock unfinished rows too
    // so a concurrent recovery sweep cannot change them during confirmation.
    const pending=(await c.query(`select id,state from sa.turns where owner=sa.actor() and thread=$1
      and not erased and state in ('RESERVED','DISPATCHED','UNKNOWN') order by ordinal for update`,[id])).rows
    if(pending.length)dependencies.push(pending)
  }
  return {preview:{scope,id,version:digest(dependencies),
    count:rows.filter(x=>x.readable).length,preferences:rows.filter(x=>x.asset).length},sources:rows.map(x=>x.id)}
}

export async function erase(c,account,b,time,digest){
  const {preview,sources}=await snapshot(c,account,b.scope,b.id,time,digest)
  check(preview.version===b.version && preview.count===b.count && preview.preferences===b.preferences,'IMPACT')
  if(b.scope==='thread'){
    await c.query(`update sa.threads set erased=true,paused=true,
      temp_instance=null,temp_family=null,temp_setting=null,temp_until=null where owner=sa.actor() and id=$1`,[b.id])
    // Invalidate before commit. Late completions may record provider usage but
    // cannot deliver text, earn a user debit or create a preference candidate.
    await c.query(`update sa.turns set state='CANCELLED' where owner=sa.actor() and thread=$1
      and state in ('RESERVED','DISPATCHED','UNKNOWN')`,[b.id])
    await c.query(`update sa.turns set body=null,reply=null,eligible=null,evidence=null,erased=true,blocked=true,digest=''
      where owner=sa.actor() and thread=$1 and state<>'COMMITTED' and not erased`,[b.id])
  }
  await c.query(`update sa.turns set body=null,reply=null,eligible=null,evidence=null,erased=true,blocked=true,digest=''
    where owner=sa.actor() and id=any($1::uuid[])`,[sources])
  await c.query("update sa.assets set state='DELETED',value='',version=version+1 where owner=sa.actor() and source=any($1::uuid[])",[sources])
  await c.query("delete from sa.candidates where owner=sa.actor() and source=any($1::uuid[])",[sources])
  return recordJob(c,b.scope,time,b.id)
}
