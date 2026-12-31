import {one,transaction} from './data.mjs'
import {inspectMessage,declinesNickname} from './chat-input.mjs'
import {forgetNickname} from './names.mjs'
import {safety,preference,outputAllowed,idValid,declinesMemory,temporaryScope} from './content.mjs'
import {contextFor} from './preferences.mjs'
import {ageEligible,quota,serviceDay,responseLanguage} from './policy.mjs'
import {requireThat as check} from './identity.mjs'

const days30=30*86400000
const deadlineMs=30000
function changedSinceReview(step,a,s,room,service,at){
  return !service||!room||room.paused||a.epoch!==step.epoch||a.paused||!ageEligible(a.age)||!a.consent||
    s.digest!==step.session||s.display_epoch!==step.display||at<step.started||at>=step.until
}
async function reviewInput(adapter,step,now){
  const controller=new AbortController()
  const remaining=Math.min(deadlineMs,step.started+deadlineMs-now())
  if(remaining<=0)return null
  let timer
  try{
    const late=new Promise(resolve=>{
      timer=setTimeout(()=>{controller.abort();resolve(null)},remaining)
    })
    const review=adapter.prepare(structuredClone(step.payload),{signal:controller.signal,started:step.started})
    return await Promise.race([review,late])
  }catch{
    // Input review is local. A fault here cannot be treated as a provider dispatch.
    return null
  }finally{clearTimeout(timer)}
}
// A deadline can end the local wait even when a provider ignores its abort signal.
async function dispatch(generate,step,now){
  const controller=new AbortController()
  const remaining=Math.min(deadlineMs,step.started+deadlineMs-now())
  if(remaining<=0)return {unknown:true}
  let timer
  try{
    const late=new Promise(resolve=>{
      timer=setTimeout(()=>{resolve({unknown:true});controller.abort()},remaining)
    })
    const request=Promise.resolve(generate(structuredClone(step.payload),{signal:controller.signal,attempt:step.attempt}))
    return await Promise.race([request.then(output=>({output})),late])
  }catch{
    return {unknown:true}
  }finally{clearTimeout(timer)}
}

export const privateCounters=`select count(*)::int as rounds,
    coalesce(sum(case when state='COMMITTED' then billed else reserve end),0)::int as tokens
    from sa.turns where service_day=$1 and sa.quota_state(state,created,$2) in ('RESERVED','DISPATCHED','COMMITTED','UNKNOWN')`
export const sharedCounters=`select sum(rounds)::int as rounds,sum(tokens)::int as tokens from (
    ${privateCounters} union all select count(*)::int,coalesce(sum(input),0)::int from sa.story_quota
    where service_day=$1::date::text and (charged or deadline>$2)) as all_domains`

export function createTurns({inside,stores,auth,now,generate,eligible,digest,observeContext,storyB2=false}){
  const reviewed=typeof generate?.prepare==='function'
  async function insideTurn(token,thread,id,work) {
    const session=await auth.session(token)
    check(session,'AUTH')
    return transaction(stores.app,null,async c=>{
      const {snapshot}=await one(c,'select sa.turn_snapshot($1,$2,$3,$4,$5) as snapshot',
        [session.owner,session.digest,session.display_epoch,thread,id])
      check(snapshot,'AUTH')
      return work(c,snapshot.account,session,snapshot)
    })
  }
  const counters=storyB2?sharedCounters:privateCounters
  const usage=(c,at)=>one(c,counters,[serviceDay(at),at])
  const readStatus=(c,id)=>one(c,'select id,sa.quota_state(state,created,$2) as state from sa.turns where id=$1',[id,now()])
  async function send(token,body) {
    const {id,thread,text,language,instance}=body
    check(idValid(id)&&idValid(thread)&&!inspectMessage(text).problem&&[undefined,'en','ar','ar-SA'].includes(language) &&
      (instance===undefined||idValid(instance))&&Object.keys(body).every(k=>['id','thread','text','language','instance'].includes(k)))
    const hash=digest([thread,text,language,instance])
    const step=await insideTurn(token,thread,id,async(c,a,s,{room,turn,service})=>{
      const started=now(), day=serviceDay(started)
      check(room,'NOT_FOUND')
      if(turn) {
        check(turn.digest===hash,'KEY_CONFLICT')
        return {result:await readStatus(c,id)}
      }
      const risk=safety(text)
      // A direct refusal belongs to the controls, never the generative prompt. Safety still wins.
      if(declinesNickname(text)){
        if(a.nickname_permission){
          await forgetNickname(c)
          await c.query('update sa.accounts set epoch=epoch+1')
          a.epoch++
        }
        if(risk.action==='ORDINARY')risk.action='NICKNAME_OFF'
      }
      if(risk.action!=='ORDINARY'){
        if(risk.minor)await c.query("update sa.accounts set age='REVIEW',epoch=epoch+1,nickname_permission=false,nickname=null,character_label=null")
        if(risk.action==='SAFETY'||risk.minor)await c.query(`insert into sa.tickets(owner,category,created)
          values(sa.actor(),$1,$2)`,[risk.action,started])
        await c.query(`insert into sa.turns(owner,id,thread,digest,state,service_day,epoch,created,expires,reserve)
          values(sa.actor(),$1,$2,$3,'BLOCKED',$4,$5,$6,$7,0)`,[id,thread,hash,day,a.epoch,started,started+days30])
        return {result:{id,state:'BLOCKED',reason:risk.action}}
      }
      await eligible(c,a,true,service)
      check(!room.paused,'PAUSED')
      check(reviewed||typeof generate==='function','UNAVAILABLE')
      if(instance)check(room.temp_instance===instance&&room.temp_family===s.family&&Number(room.temp_until)>started&&
        room.temp_setting?.display===s.display_epoch&&!(a.style.few&&room.temp_setting.value==='ALLOWED'),'EXPIRED')
      const recent=(await c.query(`select body,reply,transient from sa.turns where thread=$1 and expires>$2 and state='COMMITTED'
        and not blocked and ordinal>$3 order by ordinal desc limit 6`,[thread,started,a.history_floor])).rows
      const previous=recent[0]
      const noRecall=declinesMemory(text)||declinesMemory(previous?.body)
      const temporary=!!instance||temporaryScope(text)
      const manual=a.memory&&room.mode==='MANUAL'&&!noRecall
      const proposal=manual&&!temporary?preference(text,previous?.body):null
      if(proposal) {
        const changed=await c.query(`update sa.assets set state='CONFLICT',version=version+1
          where state='ACTIVE' and dimension=$1 and value<>$2`,[proposal.dimension,proposal.value])
        if(changed.rowCount){
          a.epoch++
          recent.length=0
          await c.query('update sa.accounts set epoch=epoch+1,history_floor=coalesce((select max(ordinal) from sa.turns),0)')
        }
      }
      const before=performance.now()
      // Keep the private-session SQL path entirely free of long-term preference reads.
      const include=manual&&!temporary
      const projection=include?`coalesce((select jsonb_agg(x order by x.dimension) from
        (select id,owner,version,dimension,value,state from sa.assets where state='ACTIVE') x),'[]'::jsonb)`:'null'
      const {template,self_style,items,rounds,tokens}=await one(c,
        'select p.template,p.self_style,d.*,'+projection+' as items from sa.personas p cross join ('+counters+') d where p.version=$3',
        [day,started,a.persona_version])
      const {preferences,refs}=contextFor(items,a,room,!include)
      observeContext?.(include,performance.now()-before)
      const lang=responseLanguage({ui:a.locale,mode:a.style.reply,request:language,
        detected:/\p{Script=Arabic}/u.test(text)?'ar':'en',dialectApproved:false})
      const stop=recent.findIndex(x=>x.transient)
      const history=noRecall||temporary?[]:recent.slice(0,stop<0?recent.length:stop).reverse().flatMap(x=>[
        {role:'user',content:x.body},{role:'assistant',content:x.reply}])
      const payload={text,language:lang.language,persona:template,selfStyle:self_style,style:a.style,preferences,history,
        temporary:instance?{dimension:room.temp_setting.dimension,value:room.temp_setting.value}:null}
      // Conservative local reservation until a provider supplies authoritative usage.
      const estimate=()=>Buffer.byteLength(JSON.stringify(payload),'utf8')+(reviewed?3072:1024)
      let reserve=estimate()
      while(history.length&&reserve>320000-tokens){
        history.splice(0,2)
        reserve=estimate()
      }
      const balance=quota({now:started,firstSuccess:a.first_success===null?null:Number(a.first_success),reserve,rounds,tokens})
      check(balance.state==='AVAILABLE',balance.state)
      const {attempt}=await one(c,`insert into sa.turns(owner,id,thread,digest,state,service_day,epoch,created,expires,reserve)
        values(sa.actor(),$1,$2,$3,$9,$4,$5,$6,$7,$8) returning usage_key as attempt`,
        [id,thread,hash,day,a.epoch,started,started+days30,reserve,reviewed?'RESERVED':'DISPATCHED'])
      return {payload,refs,proposal,epoch:a.epoch,session:s.digest,display:s.display_epoch,reserve,started,attempt,
        transient:temporary||noRecall,until:instance?Number(room.temp_until):Infinity}
    })
    if(step.result)return step.result
    let provider=generate
    if(reviewed){
      // No database transaction is open while the local input review runs.
      const execute=await reviewInput(generate,step,now)
      const stopped=await insideTurn(token,thread,id,async(c,a,s,{room,turn,service})=>{
        check(turn,'NOT_FOUND')
        if(turn.state!=='RESERVED')return readStatus(c,id)
        const at=now()
        const changed=changedSinceReview(step,a,s,room,service,at)||turn.digest!==hash||
          at-step.started>=deadlineMs||serviceDay(at)!==serviceDay(step.started)||
          (a.first_success!==null&&at>=Number(a.first_success)+35*86400000)
        const state=changed?'CANCELLED':typeof execute==='function'?'DISPATCHED':'BLOCKED'
        const transitioned=await one(c,`update sa.turns set state=$1 where id=$2 and usage_key=$3
          and state='RESERVED' returning id,state`,[state,id,step.attempt])
        check(transitioned,'NOT_FOUND')
        return state==='DISPATCHED'?null:transitioned
      })
      if(stopped)return stopped
      // Local reservation metadata only. Never add a device binding to the model payload.
      provider=(_payload,options)=>execute({...options,access:{session:step.session,display:step.display},recordUsage:tokens=>{
        if(Number.isSafeInteger(tokens)&&tokens>0)step.received=tokens
      }})
    }
    const {output,unknown}=await dispatch(provider,step,now)
    return insideTurn(token,thread,id,async(c,a,s,{room,turn:row,service})=>{
      check(row,'NOT_FOUND')
        // A stalled local output review cannot erase a receipt already returned by the provider.
        const reported=step.received??(Number.isSafeInteger(output?.inputTokens)&&output.inputTokens>=0?output.inputTokens:null)
      if(row.state!=='DISPATCHED'){
        if(reported!==null)await c.query('update sa.turns set reported_input=$2 where id=$1 and reported_input is null',[id,reported])
        return readStatus(c,id)
      }
      const at=now()
      const changed=changedSinceReview(step,a,s,room,service,at)
      const answer=typeof output==='string'?output:output?.text
      const billed=output?.inputTokens??step.reserve
      const timedOut=unknown||at-step.started>=deadlineMs
      const status=changed?'CANCELLED':timedOut?(step.received?'BLOCKED':'UNKNOWN'):
        (!outputAllowed(answer,a.style.address??'NEUTRAL',step.payload.selfStyle)||!Number.isSafeInteger(billed)||billed<1||billed>step.reserve)?'BLOCKED':'COMMITTED'
      if(status!=='COMMITTED'){
        return one(c,`update sa.turns set state=sa.quota_state($1,created,$3),reported_input=$4
          where id=$2 returning id,state`,[status,id,at,reported])
      }
      await c.query(`update sa.turns set state='COMMITTED',body=$2,reply=$3,evidence=$4,eligible=$5,billed=$6,transient=$7,reported_input=$8 where id=$1`,
        [id,text,answer,{complete:true,references:step.refs},step.proposal,billed,step.transient,reported])
      if(a.first_success===null)await c.query('update sa.accounts set first_success=$1',[now()])
      return {id,state:status}
    })
  }
  const status=(token,id)=>inside(token,async c=>{
    check(idValid(id))
    const row=await readStatus(c,id)
    check(row,'NOT_FOUND')
    return row
  })
  const daily=token=>inside(token,async c=>{
    const at=now()
    return {serviceDay:serviceDay(at),...await usage(c,at)}
  })
  const entitlements=token=>inside(token,async(c,a)=>{
    const at=now(), day=serviceDay(at)
    const {rounds,tokens}=await usage(c,at)
    const endsAt=a.first_success===null?null:Number(a.first_success)+35*86400000
    const resetsAt=Date.parse(day+'T00:00:00+03:00')+86400000
    return {day,endsAt,resetsAt,expired:endsAt!==null&&at>=endsAt,
      remainingRounds:Math.max(0,100-rounds),remainingInput:Math.max(0,320000-tokens)}
  })
  return {send,status,daily,entitlements}
}
