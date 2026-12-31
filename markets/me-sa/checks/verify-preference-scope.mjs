import {decision} from '../src/consent.mjs'
import assert from 'node:assert/strict'
import {syntheticAgeSource} from '../src/age.mjs'
import {randomUUID,randomBytes} from 'node:crypto'
import {createIdentity} from '../src/identity.mjs'
import {createService} from '../src/service.mjs'
import {one} from '../src/data.mjs'
import {expire} from '../src/operations.mjs'
import {serviceDay} from '../src/policy.mjs'

export async function verifyPreferenceScope(stores,admin){
  const day=86400000
  let time=Date.parse(serviceDay(Date.now())+'T00:00:00+03:00')+day+3600000
  let code,token
  const now=()=>time
  const email='preference-scope@example.invalid'
  const auth=createIdentity({stores,now,secret:randomBytes(32),deliver:(_,c)=>{code=c}})
  await auth.invite(email)
  const exchange=async renewal=>{
    const {id}=await auth.challenge(email,renewal?token:undefined)
    const input={email,id,code,shared:true}
    token=(renewal?await auth.reauthenticate(input,token):await auth.login(input)).token
    code=undefined
  }
  await exchange(false)
  const owner=(await auth.session(token)).owner
  const calls=[]
  const e=createService({stores,auth,now,ageSource:syntheticAgeSource(),generate:async payload=>{
    calls.push(payload)
    return 'I hear you.'
  }})
  const act=(key,body)=>e.write(token,key,body,randomUUID())
  await act('age',{assertion:'fixture-adult'})
  for(const purpose of ['SERVICE','MEMORY'])await act('consent',decision(purpose,true,0))
  await act('character',{template:'nada'})
  const style=async few=>act('style',{locale:'en',address:'NEUTRAL',reply:'FOLLOW',distance:'NATURAL',
    expected:(await e.state(token)).epoch,few})
  const {id:thread}=await act('thread',{mode:'MANUAL'})
  const say=(text,instance)=>e.send(token,{id:randomUUID(),thread,text,instance})
  const temp=(dimension,value)=>act('temporary',{thread,dimension,value,confirmed:true,zone:'Asia/Riyadh'})
  const previous=await temp('RESPONSE_STYLE','LISTEN_FIRST')
  await auth.lock(token)
  await exchange(true)
  const before=calls.length
  await assert.rejects(say('One more thing.',previous.instance),/EXPIRED/)
  await assert.rejects(act('endTemporary',{thread,instance:previous.instance}),/EXPIRED/)
  assert.equal(calls.length,before)
  const pref={dimension:'QUESTION_FREQUENCY',value:'ALLOWED'}
  const first=await say('Follow-up questions are fine.')
  const pick=await act('candidate',{source:first.id,...pref})
  await act('confirm',pick)
  const next=await say('وش تذكرين عني؟')
  assert.deepEqual(calls.at(-1).preferences,[pref])
  assert.equal((await e.evidence(token,next.id)).evidence_state,'RECORDED')
  await style(true)
  const restricted=await say('How about today?')
  assert.deepEqual(calls.at(-1).preferences,[])
  assert.equal((await e.evidence(token,restricted.id)).evidence_state,'VERIFIED_EMPTY')
  await assert.rejects(temp(pref.dimension,pref.value),/ELIGIBILITY/)
  await style(false)
  await say('No changes.')
  assert.deepEqual(calls.at(-1).preferences,[pref])
  for(const [dimension,values] of [
    ['REPLY_LENGTH',['SHORT','DETAILED']],
    ['RESPONSE_STYLE',['LISTEN_FIRST','ASK_FIRST','DIRECT']],
    ['QUESTION_FREQUENCY',['FEWER','ALLOWED']]
  ])for(const value of values){
    const choice=await temp(dimension,value)
    const turn=await say('I prefer detailed replies.',choice.instance)
    assert.deepEqual(calls.at(-1).temporary,{dimension,value})
    assert.deepEqual(calls.at(-1).preferences,[])
    assert.ok(!(await e.state(token)).turns.find(t=>t.id===turn.id).eligible)
    assert.equal((await e.evidence(token,turn.id)).evidence_state,'VERIFIED_EMPTY')
    await act('endTemporary',{thread,instance:choice.instance})
    await assert.rejects(say('Already ended.',choice.instance),/EXPIRED/)
  }
  for(const [opening,line] of [['لا تتذكّر هذا','I prefer short replies.'],['Don’t save this.','أفضل الردود المفصلة']]){
    await say(opening)
    assert.deepEqual(calls.at(-1).preferences,[])
    const result=await say(line)
    assert.deepEqual(calls.at(-1).preferences,[])
    assert.equal(calls.at(-1).history.length,0)
    assert.ok(!(await e.state(token)).turns.find(t=>t.id===result.id).eligible)
    await assert.rejects(act('candidate',{source:result.id,dimension:'REPLY_LENGTH',
      value:line.includes('short')?'SHORT':'DETAILED'}),/SOURCE/)
  }
  const midnight=Date.parse(serviceDay(time)+'T00:00:00+03:00')+day
  time=midnight-1
  await exchange(false)
  const last=await temp('REPLY_LENGTH','DETAILED')
  assert.equal(Number(last.expires),midnight)
  const late=await say('Please continue.',last.instance)
  assert.equal(late.state,'COMMITTED')
  assert.deepEqual(calls.at(-1).temporary,{dimension:'REPLY_LENGTH',value:'DETAILED'})
  assert.deepEqual(calls.at(-1).preferences,[])
  time++
  await assert.rejects(say('Expired.',last.instance),/EXPIRED/)
  await expire(stores.worker,now())
  const row=await one(admin,'select temp_instance,temp_setting from sa.threads where owner=$1 and id=$2',[owner,thread])
  assert.ok(row.temp_instance===null&&row.temp_setting===null)
  console.log('Preference scope passed: reauthentication, fewer questions ceiling, multilingual refusal, Riyadh midnight')
}
