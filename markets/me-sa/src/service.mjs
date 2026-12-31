import {createHash} from 'node:crypto'
import {one,transaction} from './data.mjs'
import {requireThat as check} from './identity.mjs'
import {idValid,dimensions} from './content.mjs'
import {ageEligible,serviceDay} from './policy.mjs'
import {createAgeGate} from './age.mjs'
import {validateDecision,latestChoices} from './consent.mjs'
import {propose,transition,evidenceFor,deletePreference,visibleCandidate,sourceFor} from './preferences.mjs'
import {createTurns} from './turns.mjs'
import {createRights} from './rights.mjs'
import {snapshot,erase,recordJob,confirmedImpact} from './erasure.mjs'
import {progressFor} from './outbox.mjs'
import {forgetNickname,namesFor,validateNames} from './names.mjs'
import {activityService} from './activity.mjs'

export const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const shapes={
  erase:['id','scope','version','count','preferences'],
  declareAge:['adult','version','locale'],
  appeal:['id'],supplement:['id','detail'],
  temporary:['thread','dimension','value','confirmed','zone'],endTemporary:['thread','instance'],
  age:['assertion'],consent:['purpose','version','allowed','locale','notice','expected'],character:['template','selfStyle'],thread:['mode'],
  pause:['paused'],candidate:['source','dimension','value'],reject:['id','version'],undo:['id','version'],
  confirm:['id','version','replace','expected','accept'],delete:['id','epoch'],complaint:['category'],
  style:['locale','reply','address','distance','few','expected','scenery','names'],stopNickname:['expected'],
  restore:['character','version','expected','confirmed','reason'],edit:['template','selfStyle','expected'],
  suspend:['id','version','paused'],cancel:['id'],pauseThread:['id','paused']
}
const templates=['leen','sama','nada']
export function createService({stores,auth,now=Date.now,ageSource,allowAgeDeclaration=false,requireManualOptIn=false,generate,observeContext,consentNotices,storyB2}) {
  const verifyAge=ageSource?createAgeGate(ageSource,now):null
  const pendingAge=new Map()
  const story=storyB2?.memberStories({inside,channel:storyB2.channel,now,digest})
  async function inside(token,work,{summaryOnly=false}={}) {
    const session=await auth.session(token)
    check(session,'AUTH')
    return transaction(stores.app,session.owner,async c=>{
      const lock=()=>one(c,summaryOnly
        ?'select status,age,consent,persona_version from sa.accounts where owner=sa.actor() for update'
        :'select * from sa.accounts where owner=sa.actor() for update')
      let account=await lock()
      if(!account){
        await c.query('insert into sa.accounts(owner) values(sa.actor()) on conflict do nothing')
        account=await lock()
      }
      const valid=await one(c,'select sa.session_valid($1,$2) as ok',[session.digest,session.display_epoch])
      check(valid?.ok && account?.status==='OPEN','AUTH')
      return work(c,account,session)
    })
  }
  async function eligible(c,a,requirePersona=true,lockedService) {
    const service=lockedService??(await one(c,'select sa.service_available() as service'))?.service
    check(ageEligible(a.age) && a.consent && !a.paused && service &&
      (!requirePersona || a.persona_version>0),'ELIGIBILITY')
  }
  const lastAppeal=c=>one(c,"select id,state,reason,appealed from sa.tickets where category='AGE_APPEAL' order by created desc,id desc limit 1")
  const ageStatus=token=>inside(token,async(c,a)=>({age:a.age,appeal:await lastAppeal(c)??null}))
  async function ageCheck(token,sample,id,fingerprint){
    check(verifyAge,'UNAVAILABLE')
    const replay=async(c,a)=>{
      const old=await one(c,'select digest,result from sa.commands where id=$1',[id])
      if(!old)return
      check(old.digest===fingerprint,'KEY_CONFLICT')
      // An earlier positive receipt cannot override a subsequent age conflict.
      return old.result.age===a.age?old.result:{age:a.age}
    }
    const start=await inside(token,async(c,a,s)=>{
      const result=await replay(c,a)
      if(result)return {result}
      check(a.age==='PENDING','REVIEW')
      return {owner:s.owner,session:s.digest,epoch:a.epoch}
    })
    if(start.result)return start.result
    const existing=pendingAge.get(start.owner)
    if(existing){
      check(existing.id===id&&existing.fingerprint===fingerprint&&existing.session===start.session,'KEY_CONFLICT')
      return existing.run
    }
    // Do not hold the account or the identity session open while the issuer is working.
    const run=verifyAge(sample).then(consume=>inside(token,async(c,a,s)=>{
      check(s.owner===start.owner&&s.digest===start.session,'AUTH')
      const saved=await replay(c,a)
      if(saved)return saved
      check(a.epoch===start.epoch&&a.age==='PENDING','VERSION')
      const result=consume()
      await c.query('update sa.accounts set age=$1,epoch=epoch+1',[result.age])
      await c.query('insert into sa.commands(owner,id,digest,result,created) values(sa.actor(),$1,$2,$3,$4)',[id,fingerprint,result,now()])
      return result
    }))
    pendingAge.set(start.owner,{id,fingerprint,session:start.session,run})
    try{return await run}finally{pendingAge.delete(start.owner)}
  }
  async function write(token,action,b,id) {
    check(idValid(id) && Object.hasOwn(shapes,action) && b && Object.getPrototypeOf(b)===Object.prototype &&
      Object.keys(b).every(k=>shapes[action].includes(k)))
    if(action==='declareAge'){
      check(allowAgeDeclaration===true,'UNAVAILABLE')
      check(Object.keys(b).length===3&&typeof b.adult==='boolean'&&['ar-SA','en'].includes(b.locale))
      check(b.version==='SA-18-v1','VERSION')
    }
    const fingerprint=digest([action,Object.keys(b).sort().map(k=>[k,b[k]])])
    if(action==='age')return ageCheck(token,b.assertion,id,fingerprint)
    let stopStories
    const outcome=await inside(token,async(c,a,session)=>{
      const saved=await one(c,'select digest,result from sa.commands where id=$1',[id])
      if(saved){
        check(saved.digest===fingerprint,'KEY_CONFLICT')
        if(action==='declareAge')return {age:a.age}
        return saved.result
      }
      const time=now()
      let result={ok:true}
      const statistics=action==='consent'&&b.purpose==='ANALYTICS'
      if(action==='declareAge'){
        check(a.age==='PENDING','REVIEW')
        result={age:b.adult?'DECLARED':'MINOR'}
        await c.query(`update sa.accounts set age=$1,declared_at=$2,declaration_version=$3,
          declaration_locale=$4,declaration_purpose='AGE_ELIGIBILITY' where owner=sa.actor()`,
          [result.age,time,b.version,b.locale])
      }else if(action==='consent'){
        validateDecision(b,consentNotices)
        const column=new Map([['SERVICE','consent'],['ANALYTICS','analytics'],['MEMORY','memory']]).get(b.purpose)
        if(b.allowed)check(ageEligible(a.age),'ELIGIBILITY')
        if(column==='memory'&&b.allowed)check(a.consent,'ELIGIBILITY')
        const choices=await latestChoices(c)
        const previous=choices[b.purpose]
        check((previous?.revision??0)===b.expected,'VERSION')
        const withdrawing=column==='consent'&&!b.allowed&&a.consent
        if(column==='consent'&&b.allowed&&!a.consent&&a.service_floor>0)
          check(auth.canReagree(session,a),'REAUTH')
        const revision=b.expected+1
        await c.query(`insert into sa.consents(owner,purpose,allowed,version,locale,changed,revision,access_epoch,notice_digest)
          values(sa.actor(),$1,$2,$3,$4,$5,$6,$7,$8)`,
          [b.purpose,b.allowed,b.version,b.locale,time,revision,a.epoch+(statistics?0:1),b.notice])
        if(withdrawing){
          if(story)stopStories=await story.suspend(c,time,true)
          await c.query('update sa.accounts set consent=false,memory=false,service_floor=$1,nickname_permission=false,nickname=null,character_label=null',[revision])
          // This is a consequence of SERVICE withdrawal, not a new user choice about MEMORY.
          if(a.memory)await c.query(`insert into sa.consents(owner,purpose,allowed,version,locale,changed,revision,access_epoch,notice_digest,reason)
            values(sa.actor(),'MEMORY',false,$1,$2,$3,$4,$5,$6,'SERVICE_WITHDRAWAL')`,
            [b.version,b.locale,time,(choices.MEMORY?.revision??0)+1,a.epoch+1,b.notice])
          await c.query(`update sa.threads set temp_instance=null,temp_family=null,temp_setting=null,temp_until=null
            where temp_instance is not null`)
        }else if(column==='consent'&&b.allowed&&!a.consent)
          await c.query('update sa.accounts set consent=true,credential_floor=service_floor,locale=$1',[b.locale])
        else await c.query('update sa.accounts set '+column+'=$1',[b.allowed])
        result={ok:true,revision}
        if(withdrawing||column==='memory'&&!b.allowed){
          await c.query("update sa.turns set eligible=null where eligible is not null")
          await c.query("update sa.assets set state='PAUSED',version=version+1 where state='ACTIVE'")
          await c.query("update sa.candidates set state='INVALIDATED',version=version+1 where state in ('PENDING','REJECTED')")
        }
      } else if(action==='complaint') {
        check(['AGE_APPEAL','SAFETY_REVIEW','PRIVACY','SERVICE'].includes(b.category))
        let prior
        if(b.category==='AGE_APPEAL'){
          check(['REVIEW','MINOR'].includes(a.age),'ELIGIBILITY')
          prior=await lastAppeal(c)
        }
        result=prior&&prior.state!=='CLOSED'?{id:prior.id,state:prior.state}:
          await one(c,'insert into sa.tickets(owner,category,created) values(sa.actor(),$1,$2) returning id,state',[b.category,time])
      } else if(action==='appeal'){
        check(idValid(b.id))
        result=await one(c,`update sa.tickets set state='APPEAL',appealed=true,acknowledged=null,
          resolved=null,reason=null where id=$1 and state='CLOSED' and not appealed returning id,state`,[b.id])
        check(result,'TRANSITION')
      } else if(action==='supplement'){
        check(idValid(b.id)&&['NO_EMAIL','SHARED_DEVICE','UNABLE_SIGN_IN'].includes(b.detail))
        result=await one(c,`update sa.tickets set state='OPEN',detail=$2,acknowledged=null
          where id=$1 and state='SUPPLEMENT' returning id,state`,[b.id,b.detail])
        check(result,'TRANSITION')
      } else if(action==='stopNickname'){
        check(b.expected===a.epoch,'VERSION')
        if(a.nickname_permission)await forgetNickname(c)
      } else if(action==='pause'){
        check(typeof b.paused==='boolean')
        if(!b.paused)await eligible(c,{...a,paused:false},false)
        await c.query('update sa.accounts set paused=$1',[b.paused])
        if(story&&b.paused)stopStories=await story.suspend(c,time,false)
      } else if(action==='delete'){
        result={...await deletePreference(c,a,b),...await recordJob(c,'preference',time,b.id)}
      } else if(action==='erase'){
        result=await erase(c,a,b,time,digest)
      } else if(action==='cancel'){
        check(idValid(b.id))
        result=await one(c,"update sa.turns set state='CANCELLED' where id=$1 and state in ('RESERVED','DISPATCHED','UNKNOWN') returning id,state",[b.id])
        check(result,'NOT_FOUND')
      } else {
        await eligible(c,a,['character','style'].includes(action)?false:true)
        if(['character','edit','restore'].includes(action)){
          if(action==='character')check(!a.persona_version,'EXISTS')
          else check(b.expected===a.persona_version,'VERSION')
          let template=b.template,selfStyle=b.selfStyle
          if(action==='restore'){
            check(b.confirmed===true&&['PREVIOUS_STYLE','UNDO_EDIT'].includes(b.reason),'CONFIRM')
            check(idValid(b.character)&&b.character===a.character_id,'NOT_FOUND')
            check(Number.isInteger(b.version)&&b.version>0&&b.version<a.persona_version,'VERSION')
            const retired=await one(c,'select template,self_style from sa.personas where version=$1 and template_version=1',[b.version])
            check(retired,'VERSION')
            template=retired.template
            selfStyle=retired.self_style
          }else if(selfStyle===undefined){
            selfStyle=action==='character'?'FEMININE':
              (await one(c,'select self_style from sa.personas where version=$1',[a.persona_version])).self_style
          }
          check(templates.includes(template)&&['FEMININE','MASCULINE','NEUTRAL'].includes(selfStyle))
          result=await one(c,`insert into sa.personas(owner,version,template,created,self_style,restored_from,restore_reason)
            values(sa.actor(),$1,$2,$3,$4,$5,$6) returning version,template,self_style as "selfStyle"`,
            [a.persona_version+1,template,time,selfStyle,b.version??null,b.reason??null])
          await c.query('update sa.accounts set persona_version=persona_version+1,character_id=coalesce(character_id,gen_random_uuid())')
        } else if(action==='style'){
          const {locale,reply,address,distance,few,expected,scenery=true}=b
          check(expected===a.epoch,'VERSION')
          check(['ar-SA','en'].includes(locale)&&['en','ar','FOLLOW'].includes(reply)&&
            ['NEUTRAL','FEMININE','MASCULINE'].includes(address) &&
            ['FORMAL','NATURAL','WARM'].includes(distance)&&typeof few==='boolean'&&typeof scenery==='boolean')
          const names=Object.hasOwn(b,'names')?validateNames(b.names):namesFor(a)
          if(a.nickname_permission&&a.nickname!==names.nickname)await forgetNickname(c)
          await c.query(`update sa.accounts set locale=$1,style=$2,
            nickname_permission=$3,nickname=$4,character_label=$5`,
            [locale,{reply,address,distance,few,scenery},names.nicknamePermission,names.nickname,names.characterLabel])
        } else if(action==='thread'){
          check(['MANUAL','NO_MEMORY'].includes(b.mode))
          // Check the locked account here. An earlier screen can predate withdrawal on another device.
          if(requireManualOptIn&&b.mode==='MANUAL')check(a.memory===true,'ELIGIBILITY')
          result=await one(c,'insert into sa.threads(owner,mode) values(sa.actor(),$1) returning id,mode',[b.mode])
        } else if(action==='temporary'){
          check(idValid(b.thread)&&b.confirmed===true&&b.zone==='Asia/Riyadh'&&
            Object.hasOwn(dimensions,b.dimension)&&dimensions[b.dimension].includes(b.value))
          check(!(a.style.few&&b.value==='ALLOWED'),'ELIGIBILITY')
          const until=Date.parse(serviceDay(time)+'T00:00:00+03:00')+86400000
          result=await one(c,`update sa.threads set temp_instance=gen_random_uuid(),temp_family=$2,
            temp_setting=$3,temp_until=$4 where id=$1 and not paused and not erased
            returning temp_instance as instance,temp_until as expires`,
            [b.thread,session.family,{dimension:b.dimension,value:b.value,display:session.display_epoch},until])
          check(result,'NOT_FOUND')
        } else if(action==='endTemporary'){
          check(idValid(b.thread)&&idValid(b.instance))
          const closed=await c.query(`update sa.threads set temp_instance=null,temp_family=null,temp_setting=null,temp_until=null
            where id=$1 and temp_instance=$2 and temp_family=$3 and temp_setting->>'display'=$4`,
            [b.thread,b.instance,session.family,String(session.display_epoch)])
          check(closed.rowCount===1,'EXPIRED')
        } else if(action==='pauseThread'){
          check(idValid(b.id)&&typeof b.paused==='boolean')
          result=await one(c,`update sa.threads set paused=$2,
            temp_instance=case when $2 then null else temp_instance end,
            temp_family=case when $2 then null else temp_family end,
            temp_setting=case when $2 then null else temp_setting end,
            temp_until=case when $2 then null else temp_until end
            where id=$1 and not erased returning id,paused`,[b.id,b.paused])
          check(result,'NOT_FOUND')
          // The account lock serializes pause, dispatch and completion. A quick resume
          // must not let an old reply commit, or cancel a reply in another conversation.
          if(b.paused)await c.query(`update sa.turns set state='CANCELLED'
            where thread=$1 and state in ('RESERVED','DISPATCHED')`,[b.id])
        } else if(action==='candidate')result=await propose(c,a,b,time)
        else if(['confirm','reject','undo'].includes(action))result=await transition(c,a,action,b,time)
        else if(action==='suspend'){
          check(idValid(b.id)&&typeof b.paused==='boolean'&&a.memory)
          result=await one(c,`update sa.assets set state=$1,version=version+1 where id=$2 and version=$3
            and state=$4 returning id,version`,[b.paused?'PAUSED':'ACTIVE',b.id,b.version,b.paused?'ACTIVE':'PAUSED'])
          check(result,'VERSION')
        } else check(false)
      }
      if(['pause','delete','erase','suspend','reject','edit','restore'].includes(action) ||
        (action==='consent'&&!statistics&&!b.allowed) || (action==='confirm'&&b.replace)){
        await c.query('update sa.accounts set history_floor=coalesce((select max(ordinal) from sa.turns),0)')
      }
      if(!statistics&&!['complaint','appeal','supplement','cancel','pauseThread'].includes(action))await c.query('update sa.accounts set epoch=epoch+1')
      await c.query('insert into sa.commands(owner,id,digest,result,created) values(sa.actor(),$1,$2,$3,$4)',[id,fingerprint,result,time])
      return result
    })
    stopStories?.()
    return outcome
  }
  // Authentication needs the next step and consent revisions, never conversation content.
  const sessionSummary=token=>inside(token,async(c,a)=>({
    age:a.age,consent:a.consent,persona_version:a.persona_version,choices:await latestChoices(c)
  }),{summaryOnly:true})
  async function state(token) {
    return inside(token,async(c,a,s)=>{
      const rows=async(sql,args=[])=> (await c.query(sql,args)).rows
      const {owner,history_floor,last_active,active_ms,reminder_seq,service_floor,credential_floor,character_id,
        nickname_permission,nickname,character_label,declared_at,declaration_version,declaration_locale,
        declaration_purpose,...publicAccount}=a
      const time=now()
      const base={...publicAccount,shared:s.shared,choices:await latestChoices(c),
        needsReagreement:!a.consent&&service_floor>0,
        canReagree:!a.consent&&ageEligible(a.age)&&auth.canReagree(s,a),
        tickets:await rows('select id,category,state,reason,appealed from sa.tickets order by created desc')}
      if(!ageEligible(a.age)||!a.consent)return {...base,turns:[],assets:[],threads:[],candidates:[],personas:[]}
      return {...base,character_id,names:namesFor(a),
        personas:await rows(`select version,template,self_style as "selfStyle",
          template_version=1 and version<$1 as restorable from sa.personas order by version desc`,[a.persona_version]),
        threads:await rows('select id,mode,paused from sa.threads where not erased'),
        turns:await rows(`select id,thread,body,reply,created,case when not exists
          (select 1 from sa.candidates c where c.source=t.id) then eligible end as eligible
          from sa.turns t where state='COMMITTED' and not erased and expires>$1 order by ordinal`,[time]),
        assets:await rows(`select a.id,a.state,value,dimension,version,t.expires<=$1 as expired from sa.assets a
          join sa.turns t on t.owner=a.owner and t.id=a.source where a.state in ('ACTIVE','CONFLICT','PAUSED')`,[time]),
        candidates:(await rows(`select id,source,dimension,value,state,version,expires,rejected from sa.candidates where expires>$1
          and (state='PENDING' or (state='REJECTED' and rejected>$2))`,[time,time-30000]))
          .map(row=>visibleCandidate(row,time)).filter(Boolean)}
    })
  }
  const evidence=(token,id)=>inside(token,(c,a)=>{
    check(ageEligible(a.age)&&a.consent,'ELIGIBILITY')
    return evidenceFor(c,id,now())
  })
  const source=(token,id)=>inside(token,(c,a)=>{
    check(ageEligible(a.age)&&a.consent&&a.memory&&a.persona_version>0,'ELIGIBILITY')
    return sourceFor(c,id,now)
  })
  const impact=(token,id)=>inside(token,async(c,a)=>{
    check(idValid(id)&&await one(c,"select id from sa.assets where id=$1 and state<>'DELETED'",[id]),'NOT_FOUND')
    return {id,epoch:a.epoch,keeps_chat:true}
  })
  const activity=activityService({inside,eligible,now,digest})
  const previewErase=(token,scope,id)=>inside(token,async(c,a)=>(await snapshot(c,a,scope,id,now(),digest)).preview)
  async function eraseMember(token,scope,id,body,key){
    const preview=confirmedImpact(scope,id,body)
    try{return await write(token,'erase',preview,key)}
    catch(error){
      if(error.message==='IMPACT')throw Error('DELETION_IMPACT_CHANGED')
      throw error
    }
  }
  const job=(token,id)=>inside(token,async c=>{
    check(idValid(id))
    const result=await one(c,'select id,scope,created from sa.deletion_jobs where id=$1',[id])
    check(result,'NOT_FOUND')
    return {...result,stage:'LOCAL_ERASED',...await progressFor(c,id)}
  })
  return {state,sessionSummary,ageStatus,choices:token=>inside(token,latestChoices),write,evidence,impact,source,...activity,job,previewErase,eraseMember,
    ...(story?{story}:{}),
    ...createTurns({inside,stores,auth,now,generate,eligible,digest,observeContext,storyB2:!!storyB2}),
    ...createRights({inside,auth,stores,now,digest,storyExport:storyB2?.storyExport})}
}
