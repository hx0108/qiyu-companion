import {decision} from '../src/consent.mjs'
import assert from 'node:assert/strict'
import {syntheticAgeSource} from '../src/age.mjs'
import {randomUUID} from 'node:crypto'
import {createService} from '../src/service.mjs'
import {expire} from '../src/operations.mjs'
import {one} from '../src/data.mjs'
export async function verifyRaces(stores,lab,admin) {
  const {auth,now,advance}=lab
  const email='gamma@example.invalid'
  await auth.invite(email)
  let token=(await lab.issue(email)).token
  const owner=(await auth.session(token)).owner
  let hook,seen,calls=0
  const engine=createService({auth,stores,now,ageSource:syntheticAgeSource(),generate:async data=>{
    calls++
    seen=data
    if(hook)await hook()
    return {text:'Understood.',inputTokens:120}
  }})
  const act=(k,b)=>engine.write(token,k,b,randomUUID())
  const speak=(text,id=randomUUID())=>engine.send(token,{id,thread,text,language:'en'})
  await act('age',{assertion:'fixture-adult'})
  await act('consent',decision('SERVICE',true,0))
  await act('character',{template:'sama'})
  await act('consent',decision('MEMORY',true,0))
  const {id:thread}=await act('thread',{mode:'MANUAL'})
  const first=await speak('I prefer short replies.')
  const c=await act('candidate',{source:first.id,dimension:'REPLY_LENGTH',value:'SHORT'})
  const value=await act('confirm',{id:c.id,version:1})
  const id=randomUUID()
  const count=calls
  await Promise.all(Array.from({length:6},()=>speak('How do you reply?',id)))
  assert.equal(calls,count+1)
  assert.equal((await engine.daily(token)).rounds,2)
  assert.equal(seen.history[0].content,'I prefer short replies.')
  const view=await engine.impact(token,value.id)
  hook=()=>act('delete',{id:value.id,epoch:view.epoch})
  assert.equal((await speak('What do you recall?')).state,'CANCELLED')
  hook=null
  const plain=await speak('What do you recall?')
  assert.equal(seen.history.length,0)
  assert.deepEqual(seen.preferences,[])
  // Simulate a legacy row with incomplete sender evidence. Do not synthesize an empty proof.
  await admin.query('update sa.turns set evidence=null where owner=$1 and id=$2',[owner,plain.id])
  assert.deepEqual(await engine.evidence(token,plain.id),{message_id:plain.id,evidence_state:'UNKNOWN',references:null})
  const failed=randomUUID()
  await admin.query(`create function sa.lab_fail_commit() returns trigger language plpgsql as $$
    begin if new.state='COMMITTED' then raise exception 'SNAPSHOT_FAILURE'; end if; return new; end $$;
    create trigger fail_commit before update on sa.turns for each row execute function sa.lab_fail_commit()`)
  const priorCalls=calls
  try{
    await assert.rejects(speak('Interrupted commit',failed),/SNAPSHOT_FAILURE/)
    assert.equal((await engine.status(token,failed)).state,'DISPATCHED')
    assert.equal((await speak('Interrupted commit',failed)).state,'DISPATCHED')
    assert.ok(!(await engine.state(token)).turns.some(t=>t.id===failed))
    await assert.rejects(engine.evidence(token,failed),/NOT_FOUND/)
    assert.equal(calls,priorCalls+1)
  }finally{
    await admin.query('drop trigger fail_commit on sa.turns; drop function sa.lab_fail_commit()')
  }
  advance(30000)
  await expire(stores.worker,now())
  assert.equal((await speak('Interrupted commit',failed)).state,'UNKNOWN')
  assert.equal(calls,priorCalls+1)
  const conflict=randomUUID()
  hook=()=>act('cancel',{id:conflict})
  assert.equal((await speak('Wait for me',conflict)).state,'CANCELLED')
  hook=async()=>{throw new Error('after dispatch')}
  const retry=randomUUID()
  assert.equal((await speak('Network issue',retry)).state,'UNKNOWN')
  const attempted=calls
  assert.equal((await speak('Network issue',retry)).state,'UNKNOWN')
  assert.equal(calls,attempted)
  hook=null
  await act('edit',{template:'leen',selfStyle:'NEUTRAL',expected:1})
  await assert.rejects(act('restore',{version:1,expected:2}),/CONFIRM/)
  const {character_id:character}=await engine.state(token)
  hook=()=>act('restore',{character,version:1,expected:2,confirmed:true,reason:'PREVIOUS_STYLE'})
  assert.equal((await speak('Before restoration')).state,'CANCELLED')
  assert.equal(seen.selfStyle,'NEUTRAL')
  hook=null
  await speak('Just this once, give me details.')
  assert.equal(seen.persona,'sama')
  assert.equal(seen.selfStyle,'FEMININE')
  assert.equal(seen.history.length,0)
  assert.equal('restore_reason' in seen||'character_id' in seen,false)
  assert.deepEqual(seen.preferences,[])
  const keep=await speak('I prefer fewer questions.')
  const picked=await act('candidate',{source:keep.id,dimension:'QUESTION_FREQUENCY',value:'FEWER'})
  await act('confirm',{id:picked.id,version:1})
  const no=await act('thread',{mode:'NO_MEMORY'})
  await engine.send(token,{id:randomUUID(),thread:no.id,text:'How do you reply?'})
  assert.deepEqual(seen.preferences,[])
  assert.deepEqual(seen.history,[])
  const removal=await engine.previewErase(token,'thread',no.id)
  await engine.send(token,{id:randomUUID(),thread:no.id,text:'A newer message'})
  await assert.rejects(act('erase',removal),/IMPACT/)
  const updated=await engine.previewErase(token,'thread',no.id)
  assert.equal(updated.count,2)
  const job=await act('erase',updated)
  assert.equal((await engine.job(token,job.job)).stage,'LOCAL_ERASED')
  assert.equal((await engine.job(token,job.job)).downstream,'UNVERIFIED')
  const freshOther=(await lab.issue('beta@example.invalid')).token
  await assert.rejects(engine.job(freshOther,job.job),/NOT_FOUND/)
  assert.equal((await one(admin,'select count(*)::int as n from sa.erase_outbox where request_id=$1',[job.job])).n,5)
  assert.ok(!(await engine.state(token)).threads.some(x=>x.id===no.id))
  await assert.rejects(engine.previewErase(token,'thread',no.id),/NOT_FOUND/)
  const extra=await speak('I prefer short replies.')
  const extraChoice=await act('candidate',{source:extra.id,dimension:'REPLY_LENGTH',value:'SHORT'})
  await act('confirm',{id:extraChoice.id,version:1})
  const depends=await speak('How do I like replies?')
  const target=await engine.previewErase(token,'message',extra.id)
  assert.equal(target.preferences,1)
  await act('erase',target)
  await assert.rejects(engine.evidence(token,extra.id),/NOT_FOUND/)
  const mixed=await engine.evidence(token,depends.id)
  assert.equal(mixed.evidence_state,'RECORDED')
  assert.deepEqual(mixed.references.filter(x=>x.unavailable),[{unavailable:true}])
  assert.deepEqual(mixed.references.filter(x=>!x.unavailable).map(x=>x.value),['FEWER'])
  assert.equal(JSON.stringify(mixed).includes('SHORT'),false)
  await speak('What do I prefer?')
  assert.equal(seen.history.length,0)
  assert.equal(seen.preferences.length,1)
  const next=await speak('I prefer detailed replies.')
  await act('consent',decision('MEMORY',false,1))
  assert.deepEqual(await engine.evidence(token,depends.id),{message_id:depends.id,evidence_state:'UNAVAILABLE',references:null})
  await act('consent',decision('MEMORY',true,2))
  await assert.rejects(act('candidate',{source:next.id,dimension:'REPLY_LENGTH',value:'DETAILED'}),/SOURCE/)
  const stored=(await engine.state(token)).assets[0]
  assert.equal(stored.state,'PAUSED')
  await act('suspend',{id:stored.id,version:stored.version,paused:false})
  const temporary=await act('temporary',{thread,dimension:'REPLY_LENGTH',value:'SHORT',zone:'Asia/Riyadh',confirmed:true})
  const styled=(text,instance=temporary.instance)=>engine.send(token,{thread,id:randomUUID(),text,instance})
  await styled('Please listen.')
  assert.equal(seen.temporary.value,'SHORT')
  assert.equal(seen.preferences.length,0)
  await assert.rejects(engine.send(token,{thread:no.id,id:randomUUID(),text:'Hello',instance:temporary.instance}),/NOT_FOUND/)
  await speak('Reopened')
  assert.equal(seen.temporary,null)
  assert.equal(seen.history.length,0)
  await act('endTemporary',{thread,instance:temporary.instance})
  await assert.rejects(styled('Closed'),/EXPIRED/)
  await speak('Just this once, keep it brief.')
  await speak('Let us start over.')
  assert.ok(!JSON.stringify(seen.history).includes('Just this once'))
  const cutoff=await act('temporary',{thread,dimension:'REPLY_LENGTH',value:'SHORT',zone:'Asia/Riyadh',confirmed:true})
  const from=now()
  const beat=()=>engine.heartbeat(token)
  await beat()
  for(let i=1;i<=24;i++){
    advance(300000)
    if(!await auth.session(token))token=(await auth.refresh(token)).token
    const pulse=await beat()
    assert.equal(pulse.remind,i===24)
    assert.equal((await beat()).remind,false)
  }
  advance(300001)
  assert.deepEqual(await beat(),{remind:false,sequence:1})
  assert.equal((await one(admin,'select active_ms from sa.accounts where owner=$1',[owner])).active_ms,0)
  await expire(stores.worker,now())
  assert.ok((await one(admin,'select count(*)::int as n from sa.turns where owner=$1 and body is not null',[owner])).n>0)
  advance(from+30*86400000-now())
  await expire(stores.worker,now())
  assert.equal((await one(admin,'select count(*)::int as n from sa.turns where owner=$1 and body is not null',[owner])).n,0)
  token=(await lab.issue(email)).token
  assert.equal((await engine.state(token)).assets.length,1)
  assert.ok((await engine.state(token)).assets.every(a=>a.expired))
  await assert.rejects(styled('Expired',cutoff.instance),/EXPIRED/)
  await speak('How do you reply?')
  assert.equal(seen.preferences[0].value,'FEWER')
  const live=await auth.session(token)
  const mismatched=await one(stores.app,'select sa.turn_snapshot($1,$2,$3,$4,$5) as result',
    [owner,live.digest,live.display_epoch+1,thread,randomUUID()])
  assert.equal(mismatched.result,null)
  const unauthenticated=await one(stores.app,'select sa.turn_snapshot($1,$2,$3,$4,$5) as result',
    [owner,'invalid',live.display_epoch,thread,randomUUID()])
  assert.equal(unauthenticated.result,null)
  await assert.rejects(stores.ops.query('select sa.turn_snapshot($1,$2,$3,$4,$5)',[owner,live.digest,live.display_epoch,thread,randomUUID()]),{code:'42501'})
  const wrong=await one(stores.app,'select sa.turn_snapshot($1,$2,$3,$4,$5) as result',
    [randomUUID(),live.digest,live.display_epoch,thread,randomUUID()])
  assert.equal(wrong.result,null)
  assert.equal((await one(stores.app,'select sa.actor() as actor')).actor,null)
  const pending=randomUUID()
  hook=()=>auth.lock(token)
  await assert.rejects(speak('Lock while waiting',pending),/AUTH/)
  assert.equal((await one(admin,'select body from sa.turns where owner=$1 and id=$2',[owner,pending])).body,null)
  hook=null
  token=(await lab.issue(email)).token
  assert.equal((await engine.status(token,pending)).state,'DISPATCHED')
  await expire(stores.worker,now())
  assert.equal((await engine.status(token,pending)).state,'UNKNOWN')
  advance(5*86400000)
  token=(await lab.issue(email)).token
  await assert.rejects(speak('Expired'),/EXPIRED/)
  assert.equal((await engine.state(token)).assets.length,1)
  // An independent confirmation may survive natural expiry, never an explicit thread erase.
  await assert.rejects(engine.previewErase(token,'message',keep.id),/NOT_FOUND/)
  const whole=await engine.previewErase(token,'thread',thread)
  assert.equal(whole.count,1,'only the still-readable message counts as chat')
  assert.equal(whole.preferences,1,'whole-thread erase includes retained preferences from expired messages')
  await act('erase',whole)
  assert.equal((await engine.state(token)).assets.length,0)
  assert.equal((await one(admin,"select count(*)::int as n from sa.assets where owner=$1 and value<>''",[owner])).n,0)
  console.log('Races passed: concurrent send, delete during generation, context barrier, cancel, uncertain result, restore, 30d expiry, 35d trial')
}
