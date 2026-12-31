import {one} from './data.mjs'
import {selectPreferences} from './policy.mjs'
import {requireThat as check} from './identity.mjs'
import {dimensions,idValid,preference} from './content.mjs'

// Derive the display countdown and the write deadline from the same server clock.
function undoRemaining({rejected,expires},now){
  const elapsed=now-Number(rejected),remaining=Number(expires)-now
  if(rejected==null||!Number.isSafeInteger(elapsed)||elapsed<0||!Number.isSafeInteger(remaining))return 0
  return Math.max(0,Math.min(30000-elapsed,remaining))
}

export function visibleCandidate({expires,rejected,...candidate},now){
  if(candidate.state==='PENDING')return candidate
  const undoRemainingMs=undoRemaining({rejected,expires},now)
  return candidate.state==='REJECTED'&&undoRemainingMs>0?{...candidate,undoRemainingMs}:null
}

export async function propose(c,account,body,now){
  check(account.memory && idValid(body.source),'SOURCE')
  const row=await one(c,`select eligible,expires from sa.turns t join sa.threads h on h.id=t.thread and h.owner=t.owner
    where t.id=$1 and t.state='COMMITTED' and not t.blocked and t.expires>$2 and h.mode='MANUAL' for update`,[body.source,now])
  check(row?.eligible && row.eligible.dimension===body.dimension && row.eligible.value===body.value,'SOURCE')
  const item=await one(c,`insert into sa.candidates(owner,source,dimension,value,state,expires)
    values(sa.actor(),$1,$2,$3,'PENDING',$4) on conflict(owner,source) do nothing returning id,version`,
    [body.source,body.dimension,body.value,row.expires])
  check(item,'SOURCE')
  return item
}

export async function transition(c,account,action,b,now){
  check(account.memory && idValid(b.id),'SOURCE')
  const cur=await one(c,`select * from sa.candidates where id=$1 for update`,[b.id])
  check(cur && cur.version===b.version,'VERSION')
  check(Number(cur.expires)>now,'EXPIRED')
  const valid=await one(c,"select eligible from sa.turns where id=$1 and not blocked and state='COMMITTED' and expires>$2",[cur.source,now])
  check(valid?.eligible?.value===cur.value && valid.eligible.dimension===cur.dimension,'SOURCE')
  if(action==='undo'){
    check(cur.state==='REJECTED'&&undoRemaining(cur,now)>0,'EXPIRED')
    return one(c,"update sa.candidates set state='PENDING',rejected=null,version=version+1 where id=$1 returning id,version",[cur.id])
  }
  check(cur.state==='PENDING','VERSION')
  if(action==='reject')return one(c,"update sa.candidates set state='REJECTED',rejected=$2,version=version+1 where id=$1 returning id,version",[cur.id,now])
  const prior=await one(c,`select * from sa.assets where dimension=$1 and state in ('CONFLICT','ACTIVE','PAUSED') for update`,[cur.dimension])
  if(prior) {
    check(b.replace===prior.id && b.expected===prior.version && b.accept===true,'REPLACE')
    await c.query("update sa.assets set state='SUPERSEDED',version=version+1 where id=$1",[prior.id])
  } else check(b.replace===undefined,'REPLACE')
  await c.query("update sa.candidates set state='CONFIRMED',version=version+1 where id=$1",[cur.id])
  return one(c,`insert into sa.assets(owner,source,dimension,value,state) values(sa.actor(),$1,$2,$3,'ACTIVE')
    returning id,version`,[cur.source,cur.dimension,cur.value])
}

export function contextFor(items,account,thread,noRecall) {
  if (!account.memory||thread.mode!=='MANUAL'||noRecall) return {preferences:[],refs:[]}
  check(Array.isArray(items),'CONTEXT_UNKNOWN')
  const scope={market:'SA',accountId:account.owner,characterId:account.owner,enabled:true,sessionOpen:true,mode:thread.mode,version:account.epoch}
  const selected=selectPreferences(scope,()=>({version:account.epoch,items:items.map(a=>({
    ...a,market:'SA',accountId:a.owner,characterId:a.owner,confirmed:true
  }))}))
  check(['READY','EMPTY'].includes(selected.status),'CONTEXT_UNKNOWN')
  // Settings are a ceiling. Cite only the subset actually passed to the adapter.
  const allowed=x=>!(account.style?.few&&x.value==='ALLOWED')
  return {preferences:selected.preferences.filter(allowed),refs:items.filter(allowed).map(({id,version})=>({id,version}))}
}

export async function evidenceFor(c,id,now){
  check(idValid(id),'NOT_FOUND')
  const turn=await one(c,`select t.evidence from sa.turns t join sa.threads h on h.owner=t.owner and h.id=t.thread
    where t.owner=sa.actor() and t.id=$1 and t.state='COMMITTED' and not t.erased and not h.erased and t.expires>$2`,[id,now])
  check(turn,'NOT_FOUND')
  const result=(evidence_state,references)=>({message_id:id,evidence_state,references})
  const refs=turn.evidence?.references
  if(turn.evidence?.complete!==true || !Array.isArray(refs) || refs.length>3 ||
      refs.some(x=>!idValid(x?.id)||!Number.isSafeInteger(x.version)||x.version<1)||
      new Set(refs.map(x=>x.id)).size!==refs.length)return result('UNKNOWN',null)
  if(!refs.length)return result('VERIFIED_EMPTY',[])
  const rows=(await c.query("select id,version,dimension,value from sa.assets where id=any($1::uuid[]) and state='ACTIVE'",[refs.map(x=>x.id)])).rows
  const visible=[]
  for(const ref of refs){
    const row=rows.find(item=>item.id===ref.id&&item.version===ref.version)
    if(!row){visible.push({unavailable:true});continue}
    const {id,version,dimension,value}=row
    if(!Object.hasOwn(dimensions,dimension)||!dimensions[dimension].includes(value))return result('UNKNOWN',null)
    visible.push({id,version,dimension,value})
  }
  return visible.every(x=>x.unavailable)?result('UNAVAILABLE',null):result('RECORDED',visible)
}

// The current owner may explicitly inspect one saved setting. Never project a
// deleted, superseded, private-mode or expired source into another response.
export async function sourceFor(c,id,now){
  check(idValid(id),'NOT_FOUND')
  const at=now()
  const row=await one(c,`select a.id,a.version,a.dimension,a.value,t.body,t.expires from sa.assets a
    join sa.turns t on t.owner=a.owner and t.id=a.source
    join sa.threads h on h.owner=t.owner and h.id=t.thread
    where a.owner=sa.actor() and a.id=$1 and a.state in ('ACTIVE','PAUSED','CONFLICT')
      and h.mode='MANUAL' and not h.erased and t.state='COMMITTED' and not t.erased and not t.blocked
      and t.created<=$2 and t.expires>$2 and t.body is not null`,[id,at])
  const finished=now()
  check(row&&row.id===id&&Number.isSafeInteger(row.version)&&row.version>0&&typeof row.body==='string'&&
    finished>=at&&Number(row.expires)>finished,'NOT_FOUND')
  const original=preference(row.body)
  check(original&&original.dimension===row.dimension&&original.value===row.value,'NOT_FOUND')
  return {id,version:row.version,body:row.body}
}

export async function deletePreference(c,account,body){
  check(body.epoch===account.epoch && idValid(body.id),'IMPACT')
  const asset=await one(c,"update sa.assets set state='DELETED',value='',version=version+1 where id=$1 and state<>'DELETED' returning source",[body.id])
  check(asset,'NOT_FOUND')
  await c.query("update sa.turns set blocked=true,eligible=null where id=$1",[asset.source])
  await c.query("update sa.candidates set state='INVALIDATED',value='',version=version+1 where source=$1",[asset.source])
  return {id:body.id,state:'DISABLED'}
}
