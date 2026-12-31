import {one} from './data.mjs'
import {requireThat as check} from './identity.mjs'
import {idValid} from './content.mjs'
export {cleanup,expire} from './member-retention.mjs'

export function operate(pool,now=Date.now) {
  const list=async()=> (await pool.query('select id,category,state,created,acknowledged,resolved,reason,detail,appealed from sa.tickets order by created')).rows
  return {
    list,
    audit:async()=> (await pool.query('select event,at_ms,actor,ticket from sa.ops_audit order by seq desc limit 100')).rows,
    dashboard:async()=>{
      const clock=now()
      const flags=await one(pool,'select market,stage,service,invitations from sa.realm,sa.switches')
      check(flags.market==='SA'&&flags.stage==='SYNTHETIC','STORE_MISMATCH')
      const pending=(await list()).filter(x=>x.state!=='CLOSED')
      const erase=await one(pool,'select * from sa.erasure_alerts($1)',[clock])
      const usage=await one(pool,'select * from sa.usage_alerts($1)',[clock])
      const safety=pending.filter(x=>x.category==='SAFETY'||x.category==='SAFETY_REVIEW')
      return {...flags,externalInvitations:false,pending:pending.length,safety:safety.length,
        erasePending:erase.outstanding,eraseLookup:erase.reconciliation,eraseReview:erase.manual,
        eraseDueSoon:erase.approaching,eraseOverdue:erase.overdue,
        usagePending:usage.uncertain,usageReview:usage.review,usageVariance:usage.variance,
        unconfirmedInput:usage.potential,
        lateAcknowledgements:safety.filter(x=>x.acknowledged===null&&clock-Number(x.created)>=300000).length,
        escalate:safety.filter(x=>clock-Number(x.created)>=900000).length}
    },
    transition:async(id,state,reason='REVIEWED')=>{
      check(idValid(id)&&['ACKNOWLEDGED','CLOSED','SUPPLEMENT'].includes(state))
      check(['REVIEWED','NEEDS_VERIFICATION','ACTION_TAKEN'].includes(reason))
      const row=await one(pool,`update sa.tickets set state=$1,
        acknowledged=case when $1='ACKNOWLEDGED' then $2 else acknowledged end,
        resolved=case when $1='CLOSED' then $2 else null end,
        reason=case when $1='CLOSED' then $5 else null end
        where id=$3 and state=any($4::text[]) and ($1<>'SUPPLEMENT' or category in ('PRIVACY','SERVICE','AGE_APPEAL'))
        returning id,state`,[state,now(),id,state==='ACKNOWLEDGED'?['OPEN','APPEAL']:['ACKNOWLEDGED'],reason])
      check(row,'TRANSITION')
      return row
    },
    halt:()=>one(pool,'update sa.switches set invitations=false,service=false,updated=$1 returning service,invitations',[now()])
  }
}
