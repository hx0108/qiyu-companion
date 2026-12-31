// Verify independently cancellable turns and per-conversation pause on fresh synthetic accounts.
import {decision} from '../src/consent.mjs'
import {syntheticAgeSource} from '../src/age.mjs'
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {withPG} from './isolated-pg.mjs'
import {verifyStores} from '../src/data.mjs'
import {createIdentity} from '../src/identity.mjs'
import {createService} from '../src/service.mjs'

await withPG(async stores=>{
  await verifyStores(stores)
  await stores.ops.query('update sa.switches set service=true,invitations=true where updated=0')
  let code,gate,last
  let stamp=Date.now()
  const now=()=>stamp
  const auth=createIdentity({stores,secret:randomBytes(32),now,deliver:(_,x)=>{code=x}})
  const email='scope@example.invalid'
  await auth.invite(email)
  const challenge=await auth.challenge(email)
  const {token}=await auth.login({email,id:challenge.id,code})
  stamp+=60001
  const next=await auth.challenge(email)
  const second=(await auth.login({email,id:next.id,code})).token
  assert.notEqual((await auth.session(second)).family,(await auth.session(token)).family)
  const engine=createService({stores,auth,now,ageSource:syntheticAgeSource(),generate:async payload=>{
    last=payload
    if(gate)await gate()
    return {text:'Noted.',inputTokens:30}
  }})
  const act=(key,body)=>engine.write(token,key,body,randomUUID())
  await act('age',{assertion:'fixture-adult'})
  await act('consent',decision('SERVICE',true,0))
  await act('character',{template:'leen'})
  const {id:a}=await act('thread',{mode:'NO_MEMORY'})
  const {id:b}=await act('thread',{mode:'NO_MEMORY'})
  const send=(thread,id=randomUUID(),device=token)=>engine.send(device,{id,thread,text:'I had a long day.'})
  const pause=paused=>act('pauseThread',{id:a,paused})
  const result={}
  const open=async(action,thread=b)=>{
    const first=Promise.withResolvers(),release=Promise.withResolvers()
    gate=()=>{first.resolve();return release.promise}
    const reply=send(thread,randomUUID(),second)
    await Promise.race([first.promise,reply.then(()=>{throw Error('EXPECTED_DISPATCH')})])
    try{
      gate=undefined
      await action()
    }finally{release.resolve()}
    return (await reply).state
  }
  await send(b)
  result.otherDuringPause=await open(()=>pause(true))
  await assert.rejects(send(a),/PAUSED/)
  await assert.rejects(send(a,randomUUID(),second),/PAUSED/)
  await send(b)
  result.untouchedHistory=last.history.length
  await pause(false)
  result.sameAfterPauseAndResume=await open(async()=>{await pause(true);await pause(false)},a)
  result.otherDuringCancel=await open(async()=>{
    const id=randomUUID()
    gate=async()=>{gate=undefined;await act('cancel',{id})}
    assert.equal((await send(a,id)).state,'CANCELLED')
  })
  result.otherDuringAccountPause=await open(()=>act('pause',{paused:true}))
  await assert.rejects(send(a),/ELIGIBILITY/)
  await assert.rejects(send(b),/ELIGIBILITY/)
  await assert.rejects(send(b,randomUUID(),second),/ELIGIBILITY/)
  await act('pause',{paused:false})
  result.dailyRounds=(await engine.daily(token)).rounds
  console.log(result)
  assert.deepEqual(result,{otherDuringPause:'COMMITTED',untouchedHistory:4,sameAfterPauseAndResume:'CANCELLED',
    otherDuringCancel:'COMMITTED',otherDuringAccountPause:'CANCELLED',dailyRounds:4})
  assert.equal(await open(async()=>{
    const id=randomUUID()
    gate=async()=>{gate=undefined;await act('cancel',{id})}
    assert.equal((await send(a,id)).state,'CANCELLED')
  },a),'COMMITTED')
  const choice=await act('temporary',{thread:a,dimension:'REPLY_LENGTH',value:'SHORT',confirmed:true,zone:'Asia/Riyadh'})
  const key=randomUUID()
  const first=await engine.write(token,'pauseThread',{id:a,paused:true},key)
  await pause(false)
  assert.deepEqual(await engine.write(token,'pauseThread',{id:a,paused:true},key),first)
  assert.equal((await engine.state(token)).threads.find(x=>x.id===a).paused,false)
  await assert.rejects(engine.send(token,{id:randomUUID(),thread:a,text:'I had a long day.',instance:choice.instance}),/EXPIRED/)
  assert.equal((await send(b)).state,'COMMITTED')
  assert.equal((await engine.daily(token)).rounds,6)
  console.log('PASS · two independent devices, same room, rapid resume, replay and temporary expiry')
})
