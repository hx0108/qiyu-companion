import {one} from './data.mjs'
import {idValid} from './content.mjs'
import {requireThat as check} from './identity.mjs'

const gap=300000,period=7200000,reoffer=60000
const exact=(v,keys)=>v&&Object.getPrototypeOf(v)===Object.prototype&&
  Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k))
const positive=n=>Number.isSafeInteger(n)&&n>0

// Every stream holds only the as-yet uncovered milliseconds since its last pulse.
// A new interval ends at the server's high water mark, so any other open interval
// loses that same suffix, capped by its own uncovered duration. No event history.
export function advanceActivity(a,prior,signal,at){
  const last=a.last_active===null?null:Number(a.last_active)
  check(Number.isSafeInteger(at)&&at>=0&&(last===null||at>=last),'CLOCK')
  const reset=last===null||at-last>gap
  const delta=reset?0:at-last
  const streams=reset?[]:(prior?.streams??[]).filter(x=>at-x.at<=gap)
  const prev=streams.find(x=>x.key===signal.key)
  const tick=signal.tick??(prev?.tick??0)+1
  if(prev&&tick<=prev.tick)return null
  const added=prev&&signal.continuous&&tick===prev.tick+1?prev.gap+delta:0
  const others=streams.filter(x=>x!==prev).slice(-31).map(x=>({...x,gap:Math.max(0,x.gap+delta-added)}))
  others.push({key:signal.key,at,tick,gap:0})
  const elapsed=(reset?0:a.active_ms)+added
  const due=elapsed>=period
  const sequence=a.reminder_seq+Number(due)
  let offer=reset?null:prior?.offer??null
  const retry=offer&&!offer.confirmed&&at-offer.at>=reoffer
  const remind=due||(!signal.legacy&&!!retry)
  if(remind)offer=signal.legacy?null:{key:signal.key,at,sequence,confirmed:false}
  return {remind,sequence,active:elapsed%period,data:{streams:others,offer}}
}

export function activityService({inside,eligible,now,digest}){
  const keyFor=(session,page)=>digest(['activity',session.family,session.display_epoch,page])
  const current=async c=>(await one(c,'select data from sa.activity_windows where owner=sa.actor()'))?.data
  const heartbeat=(token,body={})=>{
    return inside(token,async(c,a,s)=>{
      const legacy=exact(body,[])
      check(legacy||(exact(body,['page','tick','continuous'])&&idValid(body.page)&&
        positive(body.tick)&&typeof body.continuous==='boolean'))
      await eligible(c,a)
      const at=now()
      const signal={key:keyFor(s,body.page??null),tick:body.tick,continuous:legacy||body.continuous,legacy}
      const result=advanceActivity(a,await current(c),signal,at)
      if(!result)return {remind:false,sequence:a.reminder_seq}
      const {remind,sequence,active,data}=result
      await c.query(`with updated as (
        update sa.accounts set last_active=$1,active_ms=$2,reminder_seq=$3 where owner=sa.actor() returning owner
      ) insert into sa.activity_windows(owner,updated,data) select owner,$1,$4 from updated
        on conflict(owner) do update set updated=excluded.updated,data=excluded.data`,[at,active,sequence,data])
      return {remind,sequence}
    })
  }
  const acknowledgeBreak=(token,body)=>inside(token,async(c,a,s)=>{
    check(exact(body,['page','sequence'])&&idValid(body.page)&&positive(body.sequence))
    await eligible(c,a)
    const data=await current(c)
    const at=now()
    const offer=data?.offer
    check(offer&&offer.sequence===a.reminder_seq&&offer.sequence===body.sequence&&
      offer.key===keyFor(s,body.page)&&at>=Number(a.last_active)&&at-Number(a.last_active)<=gap,'VERSION')
    if(!offer.confirmed)await c.query(`update sa.activity_windows set data=jsonb_set(data,'{offer,confirmed}','true')
      where owner=sa.actor()`)
    return {sequence:offer.sequence}
  })
  return {heartbeat,acknowledgeBreak}
}
