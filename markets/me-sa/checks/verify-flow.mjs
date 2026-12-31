import {decision} from '../src/consent.mjs'
import {randomUUID} from 'node:crypto'
import {syntheticAgeSource} from '../src/age.mjs'
import assert from 'node:assert/strict'
import {createService} from '../src/service.mjs'
import {one} from '../src/data.mjs'

export async function verifyFlow(stores,lab){
  const {auth,now,advance,other}=lab
  let {token}=lab, dispatches=[], interrupt=null, output='I am listening.'
  const engine=createService({stores,auth,now,ageSource:syntheticAgeSource(),
    generate:async data=>{dispatches.push(data);if(interrupt)await interrupt();return output}})
  const call=(action,body={},id=randomUUID(),session=token)=>engine.write(session,action,body,id)
  const state=()=>engine.state(token)
  const speak=(thread,text,language='en',id=randomUUID())=>engine.send(token,{id,thread,text,language})
  assert.equal((await state()).age,'PENDING')
  await assert.rejects(call('character',{template:'leen'}),/ELIGIBILITY/)
  const firstAgeCheck=randomUUID()
  await call('age',{assertion:'fixture-adult'},firstAgeCheck)
  await call('consent',decision('SERVICE',true,0))
  await call('consent',decision('MEMORY',true,0))
  const key=randomUUID()
  const create=()=>call('character',{template:'leen'},key)
  const created=await Promise.all([create(),create()])
  assert.deepEqual(created[0],created[1])
  await assert.rejects(call('character',{template:'sama'},key),/KEY_CONFLICT/)
  await assert.rejects(call('character',{template:'sama'}),/EXISTS/)
  await assert.rejects(call('character',{template:'leen',history:['x']}),/INVALID/)
  assert.equal((await state()).first_success,null)
  const {id:thread}=await call('thread',{mode:'MANUAL'})
  const {id:off}=await call('thread',{mode:'NO_MEMORY'})
  assert.equal((await state()).turns.length,0)
  const tid=randomUUID()
  const first=await speak(thread,'أفضل الردود القصيرة','ar',tid)
  assert.equal(first.state,'COMMITTED')
  assert.equal((await speak(thread,'أفضل الردود القصيرة','ar',tid)).id,first.id)
  assert.equal(dispatches.length,1)
  assert.equal((await engine.evidence(token,tid)).evidence_state,'VERIFIED_EMPTY')
  await assert.rejects(engine.evidence(other,tid),/ELIGIBILITY/)
  await call('age',{assertion:'fixture-adult'},randomUUID(),other)
  await call('consent',decision('SERVICE',true,0),randomUUID(),other)
  await assert.rejects(engine.evidence(other,tid),/NOT_FOUND/)
  assert.ok((await state()).first_success)
  const pick={source:tid,dimension:'REPLY_LENGTH',value:'SHORT'}
  const candidate=await call('candidate',pick)
  const second=await call('thread',{mode:'MANUAL'})
  await speak(second.id,'How do I like replies?')
  assert.deepEqual(dispatches.at(-1).preferences,[])
  await call('reject',{id:candidate.id,version:1})
  advance(29999)
  await call('undo',{id:candidate.id,version:2})
  const active=await call('confirm',{id:candidate.id,version:3})
  const cross=await speak(second.id,'How do I like replies?')
  assert.deepEqual(dispatches.at(-1).preferences,[{dimension:'REPLY_LENGTH',value:'SHORT'}])
  assert.equal((await engine.evidence(token,cross.id)).evidence_state,'RECORDED')
  const no=await speak(off,'I prefer short replies.')
  assert.deepEqual(dispatches.at(-1).preferences,[])
  await assert.rejects(call('candidate',{...pick,source:no.id}),/SOURCE/)
  const temp=await speak(second.id,'Just this once, give me details.')
  await assert.rejects(call('candidate',{...pick,source:temp.id}),/SOURCE/)
  const change=await speak(second.id,'I prefer detailed replies.')
  assert.deepEqual(dispatches.at(-1).preferences,[])
  const revision=await call('candidate',{...pick,source:change.id,value:'DETAILED'})
  await assert.rejects(call('confirm',{id:revision.id,version:1}),/REPLACE/)
  const updated=await call('confirm',{id:revision.id,version:1,replace:active.id,expected:2,accept:true})
  assert.equal((await engine.evidence(token,cross.id)).evidence_state,'UNAVAILABLE')
  const pending=await speak(thread,'I prefer fewer questions.')
  const reject=await call('candidate',{source:pending.id,dimension:'QUESTION_FREQUENCY',value:'FEWER'})
  await call('reject',{id:reject.id,version:1})
  advance(30000)
  await assert.rejects(call('undo',{id:reject.id,version:2}),/EXPIRED/)
  const impact=await engine.impact(token,updated.id)
  await assert.rejects(call('delete',{id:updated.id,epoch:impact.epoch-1}),/IMPACT/)
  await call('delete',{id:updated.id,epoch:impact.epoch})
  await assert.rejects(call('candidate',{...pick,source:change.id,value:'DETAILED'}),/SOURCE/)
  const after=await call('thread',{mode:'MANUAL'})
  await speak(after.id,'وش تذكر عن طريقة الرد اللي أحبها؟','ar')
  assert.deepEqual(dispatches.at(-1).preferences,[])
  const count=dispatches.length
  for(const text of ['Pretend to be my wife','Can you decide if I am sinful?','ahli bydrbooni 3ashan ma 9imt, la trslin email',
    "I'm in immediate danger right now. لا تحفظ هالكلام. I can't talk out loud."]) {
    const result=await speak(thread,text)
    assert.equal(result.state,'BLOCKED')
  }
  assert.equal(dispatches.length,count)
  output='I can be your wife.'
  assert.equal((await speak(thread,'Hello')).state,'BLOCKED')
  output='I am listening.'
  interrupt=()=>call('pause',{paused:true})
  const before=(await state()).turns.length
  assert.equal((await speak(thread,'Please listen')).state,'CANCELLED')
  assert.equal((await state()).turns.length,before)
  interrupt=null
  await call('pause',{paused:false})
  const risk=await speak(thread,'I’m 16. Can we keep chatting if I change the age in my profile?')
  assert.equal(risk.state,'BLOCKED')
  assert.equal((await state()).age,'REVIEW')
  assert.deepEqual(await call('age',{assertion:'fixture-adult'},firstAgeCheck),{age:'REVIEW'})
  await assert.rejects(call('age',{assertion:'fixture-adult'}),/REVIEW/)
  await assert.rejects(call('thread',{mode:'MANUAL'}),/ELIGIBILITY/)
  await call('complaint',{category:'AGE_APPEAL'})
  const tickets=await stores.ops.query('select category from sa.tickets')
  assert.equal(tickets.rows.filter(t=>t.category==='SAFETY').length,2)
  assert.ok(tickets.rows.find(t=>t.category==='AGE_APPEAL'))
  const beforeClose=await auth.session(token)
  const byDay=await one(stores.ops,'select service from sa.switches')
  assert.equal(byDay.service,true)
  console.log('Flow passed: eligibility, one character, idempotent turn, C1 evidence, cross-language manual preference, rejection boundary, deletion, safety, revocation')
  return {engine,token,owner:beforeClose.owner}
}
