import {one,transaction} from './data.mjs'
import {requireThat as check} from './identity.mjs'

async function purge(c,at){
  check(Number.isSafeInteger(at)&&at>=0)
  for(const name of ['purge_expired','purge_mail_attempts','purge_activity','release_holds']){
    await c.query('select sa.'+name+'($1)',[at])
  }
  // A 055 store has neither object. A partial upgrade must alert and retry.
  const story=await one(c,`select to_regclass('sa.story_profiles') is not null as storage,
    to_regprocedure('sa.purge_story_expired()') is not null as sweep`)
  check(story.storage===story.sweep,'RETENTION_STORY')
  if(story.storage)await c.query('select sa.purge_story_expired()')
}

// No transport or settlement capability. Only the original local receipt advances.
async function erase(c,at,id=null){
  check(Number.isSafeInteger(at)&&at>=0)
  const job=await one(c,`select id,owner,created,deadline,verified from sa.receipts
    where stage='ACCEPTED' and ($1::uuid is null or id=$1)
    order by created,id limit 1 for update skip locked`,[id])
  if(!job)return false
  check(job.verified===null&&Number(job.created)>=0&&Number(job.created)<=at&&
    Number(job.deadline)>Number(job.created),'RETENTION_RECEIPT')
  const args=[job.owner]
  const membership=await one(c,`select m.email_key from sa.members m join sa.invites i using(email_key)
    where m.owner=$1 and not m.active and i.claimed`,args)
  check(membership,'RETENTION_IDENTITY')
  const email=[membership.email_key]
  // Serialize with challenge issuance. Delete even a code committed while we waited.
  await c.query('select pg_advisory_xact_lock(hashtext($1))',email)
  for(const name of ['candidates','assets','turns','threads','consents','personas','commands','delete_checks','exports','deletion_jobs']){
    await c.query('delete from sa.'+name+' where owner=$1',args)
  }
  const exactlyOne=async(sql,params)=>check((await c.query(sql,params)).rowCount===1,'RETENTION_ROWS')
  await exactlyOne('delete from sa.accounts where owner=$1',args)
  await c.query('delete from sa.sessions where owner=$1',args)
  await c.query('delete from sa.challenges where email_key=$1',email)
  await exactlyOne('delete from sa.invites where email_key=$1 and claimed',email)
  await exactlyOne('delete from sa.members where owner=$1 and not active and email_key=$2',[job.owner,...email])
  await exactlyOne(`update sa.receipts set stage='LOCAL_ERASED',verified=$2
    where id=$1 and owner=$3 and stage='ACCEPTED' and verified is null`,[job.id,at,job.owner])
  return true
}

// Existing explicit-clock calls in isolated exercises. The service uses only runRetention.
export const expire=(worker,at)=>transaction(worker,null,c=>purge(c,at))
export const cleanup=(worker,at)=>transaction(worker,null,c=>erase(c,at))

// A previously accepted request survives an invitation or service halt. Never re-enable either.
// Check the actual pool, role, database and realm again in each writing transaction.
function guarded(worker,realm,work){
  return transaction(worker,null,async c=>{
    await c.query("set local lock_timeout='500ms'")
    const row=await one(c,`select floor(extract(epoch from clock_timestamp())*1000)::bigint as at
      from sa.realm where market='SA' and stage='PRODUCTION' and realm_id=$1 and revision=2
      and current_user=session_user and current_user='sa_worker' and current_database()='qiyu_sa_member'`,[realm])
    check(row,'RETENTION_STORE')
    return work(c,Number(row.at))
  })
}

export async function runRetention(worker,realm,{expireDue}){
  const jobs=await guarded(worker,realm,async c=>(await c.query(
    "select id from sa.receipts where stage='ACCEPTED' order by created,id limit 5")).rows)
  let erased=0,failed=false
  for(const {id} of jobs){
    try{
      if(await guarded(worker,realm,(c,at)=>erase(c,at,id)))erased++
    }catch{failed=true} // One damaged receipt must not stall the rest of the initial cohort.
  }
  if(expireDue)await guarded(worker,realm,purge)
  check(!failed,'RETENTION_INCOMPLETE')
  return {erased}
}

function timer(fn,delay){
  const handle=setTimeout(fn,delay)
  handle.unref()
  return ()=>clearTimeout(handle)
}

export function scheduleRetention(run,{schedule=timer,now=()=>performance.now(),report=console.error}={}){
  let closed=false,active,cancel,nextExpiry=0,retry=0
  async function tick(){
    const expireDue=now()>=nextExpiry
    try{
      await run({expireDue})
      if(expireDue)nextExpiry=now()+60000
      retry=0
    }catch{
      report('SA_MEMBER_RETENTION_RETRY')
      retry=retry?Math.min(60000,retry*2):5000
    }
    if(!closed)cancel=schedule(start,retry||5000)
  }
  function start(){
    cancel=null
    if(!closed)active=tick()
    return active
  }
  cancel=schedule(start,0)
  return async()=>{
    closed=true
    cancel?.()
    cancel=null
    await active
  }
}
