import {one,transaction} from '../data.mjs'
import {requireThat as check} from '../identity.mjs'
import {ageEligible,serviceDay} from '../policy.mjs'
import {createStories,emptyProfile,syncExpiry,suspendLines} from './service.mjs'
import {privateCounters} from '../turns.mjs'

// No approved member-site activation exists. Build only against the isolated post-014 lab.
export async function storyReady(pool){
  const row=await one(pool,`select current_database()='qiyu_sa_lab' and current_user='sa_app'
    and exists(select from sa.realm where market='SA' and stage='SYNTHETIC' and revision=2)
    and (select count(*) from pg_class where oid in (to_regclass('sa.story_profiles'),to_regclass('sa.story_quota'))
      and relrowsecurity and relforcerowsecurity)=2 as ready`)
  check(row?.ready,'SITE_CONFIG')
}

// Called only by the synthetic member host. An ordinary sweep cannot abandon
// a live lease. At boot the host has exclusive ownership of this data folder.
export async function sweepProfile(pool,owner,at,exclusiveBoot=false){
  check(Number.isSafeInteger(at)&&at>0&&typeof exclusiveBoot==='boolean','SITE_CONFIG')
  return transaction(pool,owner,async c=>{
    await storyReady(c)
    if(!await one(c,'select owner from sa.accounts where owner=sa.actor() for update'))return
    const row=await one(c,'select payload from sa.story_profiles where owner=sa.actor() for update')
    if(row){
      const p=row.payload,before=JSON.stringify(p)
      syncExpiry(p,at,exclusiveBoot)
      if(JSON.stringify(p)!==before)
        await c.query('update sa.story_profiles set payload=$1 where owner=sa.actor()',[p])
    }
    // Keep every committed row. Supplier reconciliation lives outside this user quota.
    await c.query('delete from sa.story_quota where owner=sa.actor() and not charged and (deadline<=$1 or $2::boolean)',[at,exclusiveBoot])
  })
}

export async function storyExport(c,cutoff,at){
  const row=await one(c,'select payload,touched from sa.story_profiles where owner=sa.actor()')
  return (row?.payload.lines??[]).filter(x=>x.expires>at&&x.created<=cutoff).map(r=>({
    id:r.id,storyKey:r.storyKey,rootId:r.rootId,status:r.status,role:r.role,expires:r.expires,
    ...(row.payload.consent.allowed&&r.state.alias&&row.touched<=cutoff?{alias:r.state.alias.text}:{}),
    lines:r.lines.filter(x=>!x.at||x.at<=cutoff).map(({who,text})=>({who,text}))
  }))
}
export function memberStories({inside,channel,now,digest}){
  const transact=(token,work)=>inside(token,async(c,a,s)=>{
    const at=now()
    const loaded=await one(c,'select payload from sa.story_profiles where owner=sa.actor() for update')
    const p=loaded?.payload??emptyProfile()
    const old=JSON.stringify(p)
    const actor=await one(c,`select sa.service_available() as available,p.template as role,p.self_style
      from (values (1)) as seed(i) left join sa.personas p on p.version=$1 and p.template_version=1`,[a.persona_version])
    const eligible=!!(actor.available&&actor.role&&ageEligible(a.age)&&a.consent&&!a.paused)
    const privateUsage=await one(c,privateCounters,[serviceDay(at),at])
    const usage=await c.query(`select id,service_day as day,charged as committed,input,deadline as until
      from sa.story_quota where owner=sa.actor() and (service_day=$1 or (not charged and deadline>$2))`,[serviceDay(at),at])
    p.usage=usage.rows.map(x=>({...x,until:Number(x.until)}))
    const wasMinor=p.minor,firstSuccess=a.first_success===null?null:Number(a.first_success)
    const result=await work(p,{eligible,role:actor.role,personaVersion:a.persona_version,privateUsage,
      ...(channel.publicMember?{access:{session:s.digest,display:s.display_epoch,epoch:a.epoch}}:{}),
      firstSuccess,epoch:a.epoch,display:digest([s.digest,s.display_epoch]),selfStyle:actor.self_style,
      few:a.style.few===true,distance:a.style.distance,address:a.style.address})
    if(p.minor&&!wasMinor){
      await c.query("update sa.accounts set age='REVIEW',epoch=epoch+1,nickname_permission=false,nickname=null,character_label=null where owner=sa.actor()")
      await c.query("insert into sa.tickets(owner,category,created) values(sa.actor(),'AGE_REVIEW',$1)",[at])
    }
    if(result.body?.control==='help'||result.body?.control==='both')
      await c.query("insert into sa.tickets(owner,category,created) values(sa.actor(),'SAFETY',$1)",[at])
    if(firstSuccess===null&&p.firstSuccess!==null)
      await c.query('update sa.accounts set first_success=$1 where owner=sa.actor() and first_success is null',[p.firstSuccess])
    for(const prev of usage.rows)if(!prev.committed&&!p.usage.some(x=>x.id===prev.id))
      await c.query('delete from sa.story_quota where owner=sa.actor() and id=$1 and not charged',[prev.id])
    for(const x of p.usage){
      const prior=usage.rows.find(row=>row.id===x.id)
      if(!prior)await c.query(`insert into sa.story_quota(owner,id,service_day,charged,input,deadline)
        values(sa.actor(),$1,$2,$3,$4,$5)`,[x.id,x.day,x.committed,x.input,x.until])
      else if(!prior.committed&&x.committed)await c.query(`update sa.story_quota set charged=true,input=$2
        where owner=sa.actor() and id=$1 and not charged`,[x.id,x.input])
    }
    p.usage=[]
    if(JSON.stringify(p)!==old)
      await c.query(`insert into sa.story_profiles(owner,payload,touched) values(sa.actor(),$1,$2)
        on conflict(owner) do update set payload=excluded.payload,touched=excluded.touched`,[p,at])
    return result
  })
  const running=new Map()
  const story=createStories({transact,channel,now,running})
  // Reuse the account lock and the transaction of the member command. Do
  // not release charged rows, or abort a provider on a rolled-back command.
  story.suspend=async(c,at,withdraw)=>{
    const row=await one(c,'select payload from sa.story_profiles where owner=sa.actor() for update')
    if(!row)return
    const cancelled=suspendLines(row.payload,withdraw)
    await c.query('update sa.story_profiles set payload=$1,touched=$2 where owner=sa.actor()',[row.payload,at])
    await c.query('delete from sa.story_quota where owner=sa.actor() and not charged')
    return ()=>{for(const id of cancelled)running.get(id)?.abort()}
  }
  return story
}
