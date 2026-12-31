import {decision} from '../src/consent.mjs'
import assert from 'node:assert/strict'
import {syntheticAgeSource} from '../src/age.mjs'
import {randomBytes,randomUUID} from 'node:crypto'
import {withPG} from './isolated-pg.mjs'
import {createIdentity} from '../src/identity.mjs'
import {createService} from '../src/service.mjs'
import {verifyStores,one} from '../src/data.mjs'
import {operate,expire,cleanup} from '../src/operations.mjs'
import {serviceDay} from '../src/policy.mjs'

await withPG(async(stores,admin)=>{
  await verifyStores(stores)
  await stores.ops.query('update sa.switches set service=true,invitations=true')
  let t=Date.parse(serviceDay(Date.now()+86400000)+'T12:00:00+03:00')
  const now=()=>t
  const email='allowance@example.invalid'
  let code,token,thread,calls=0,seen,lastAttempt
  let respond=async()=>{throw Error('No acknowledgement after dispatch')}
  const auth=createIdentity({stores,now,secret:randomBytes(32),deliver:(_,v)=>{code=v}})
  await auth.invite(email)
  const signIn=async()=>{
    const challenge=await auth.challenge(email)
    token=(await auth.login({email,id:challenge.id,code})).token
  }
  await signIn()
  const engine=createService({auth,stores,now,ageSource:syntheticAgeSource(),generate:async(data,options)=>{
    calls++
    seen=data
    assert.equal(data.attempt,undefined)
    lastAttempt=options.attempt
    return respond(options)
  }})
  const act=(k,b)=>engine.write(token,k,b,randomUUID())
  const send=(id,text='I had a long day.')=>engine.send(token,{id,thread,text})
  const usage=()=>engine.daily(token)
  const state=id=>engine.status(token,id)
  await act('age',{assertion:'fixture-adult'})
  await act('consent',decision('SERVICE',true,0))
  await act('character',{template:'leen'})
  thread=(await act('thread',{mode:'MANUAL'})).id
  const id=randomUUID()
  assert.equal((await send(id)).state,'UNKNOWN')
  const firstAttempt=lastAttempt
  assert.ok(firstAttempt&&firstAttempt!==id)
  const held=await usage()
  assert.equal(held.rounds,1)
  assert.ok(held.tokens>0)
  t+=299999
  assert.deepEqual(await usage(),held)
  assert.equal((await send(id)).state,'UNKNOWN')
  assert.equal(calls,1)
  t++
  assert.equal((await usage()).rounds,0,'release the user hold even before the next worker sweep')
  assert.equal((await usage()).tokens,0)
  assert.equal((await state(id)).state,'CANCELLED')
  assert.equal((await send(id)).state,'CANCELLED')
  assert.equal(calls,1)
  assert.equal((await engine.entitlements(token)).endsAt,null)
  await expire(stores.worker,t)
  assert.equal((await one(admin,'select state from sa.turns where id=$1',[id])).state,'CANCELLED')
  console.log('Quota passed: 299999 vs 300000 ms, no redelivery, activation or charge')

  const {worker,ops}=stores
  const meter=()=>operate(ops,now).dashboard()
  const evidence=(attempt,ref,n,db=worker)=>one(db,'select sa.match_usage($1,$2,$3) as state',[attempt,ref,n])
  const pending=await one(worker,'select * from sa.usage_review($1)',[t])
  assert.equal(pending.attempt,firstAttempt)
  assert.deepEqual(Object.keys(pending).sort(),['attempt','reported','reserved','service_day'])
  assert.equal((await meter()).usageReview,1)
  assert.equal(Number((await meter()).unconfirmedInput),held.tokens)
  const receipt=randomUUID()
  for(const db of [stores.app,stores.identity,ops,worker]){
    await assert.rejects(db.query('select * from sa.usage_journal'),{code:'42501'})
    if(db!==worker)await assert.rejects(evidence(firstAttempt,receipt,22,db),{code:'42501'})
  }
  for(const result of await Promise.all([1,2].map(()=>evidence(firstAttempt,receipt,22)))){
    assert.equal(result.state,'LAB_MATCHED')
  }
  await assert.rejects(evidence(firstAttempt,receipt,23),/RECEIPT_CONFLICT/)
  await assert.rejects(evidence(firstAttempt,randomUUID(),22),/RECEIPT_CONFLICT/)
  assert.equal((await meter()).usageReview,0)
  assert.equal((await usage()).tokens,0)
  console.log('Cost separation passed: held exposure, lookup only, concurrent proof, rejected overwrite, no user re-charge')

  const cancel=randomUUID()
  respond=async()=>{
    await act('cancel',{id:cancel})
    return {text:'Late result.',inputTokens:74}
  }
  assert.equal((await send(cancel)).state,'CANCELLED')
  const cancelledAttempt=lastAttempt
  const journal=attempt=>one(admin,'select delivery,reported::int,user_input from sa.usage_journal where attempt=$1',[attempt])
  assert.deepEqual(await journal(cancelledAttempt),{delivery:'CANCELLED',reported:74,user_input:0})
  await assert.rejects(evidence(cancelledAttempt,receipt,74),{code:'23505'})
  assert.equal((await evidence(cancelledAttempt,randomUUID(),74)).state,'LAB_MATCHED')
  const withdrawal=randomUUID()
  respond=async()=>{
    await act('consent',decision('SERVICE',false,1))
    return {text:'Late result.',inputTokens:37}
  }
  assert.equal((await send(withdrawal)).state,'CANCELLED')
  assert.deepEqual(await journal(lastAttempt),{delivery:'CANCELLED',reported:37,user_input:0})
  await assert.rejects(act('consent',decision('SERVICE',true,2)),/REAUTH/)
  const returnCode=await auth.challenge(email,token)
  token=(await auth.reauthenticate({email,id:returnCode.id,code},token)).token
  assert.equal((await engine.state(token)).consent,false)
  await act('consent',decision('SERVICE',true,2))
  respond=async()=>({text:'I hear you.',inputTokens:999999})
  assert.equal((await send(randomUUID())).state,'BLOCKED')
  assert.equal((await meter()).usageVariance,1)
  assert.equal((await evidence(lastAttempt,randomUUID(),999999)).state,'VARIANCE')
  assert.equal((await usage()).rounds,0)
  assert.equal((await engine.state(token)).turns.length,0)
  assert.equal((await engine.entitlements(token)).endsAt,null)
  console.log('Cancellation passed: user stop, withdrawal, over-reserve and duplicate receipt never activate the trial')

  const deferred=randomUUID()
  respond=async()=>{t+=30000;return {text:'Too late.',inputTokens:51}}
  assert.equal((await send(deferred)).state,'UNKNOWN')
  assert.equal((await act('cancel',{id:deferred})).state,'CANCELLED')
  assert.equal((await usage()).rounds,0)
  const serverDay=serviceDay(t)
  t=Date.parse(serverDay+'T23:59:59.990+03:00')
  await signIn()
  respond=async()=>{t+=20;return {text:'I hear you.',inputTokens:31}}
  const midnight=randomUUID()
  assert.equal((await send(midnight)).state,'COMMITTED')
  assert.equal((await usage()).rounds,0)
  const row=await one(admin,'select service_day::text,user_input from sa.usage_journal where attempt=$1',[lastAttempt])
  assert.deepEqual(row,{service_day:serverDay,user_input:31})
  assert.equal(Number((await engine.state(token)).first_success),t)
  const checkpoint=calls
  assert.equal((await send(midnight)).state,'COMMITTED')
  assert.equal(calls,checkpoint)
  console.log('Service day passed: cutoff ownership retained, activation at commit, no debit after Riyadh midnight')

  const subject=(await auth.session(token)).owner
  const seed=async(n,billed)=>admin.query(`insert into sa.turns(owner,id,thread,digest,state,service_day,epoch,created,expires,
    reserve,billed,reported_input,blocked) select $1,gen_random_uuid(),$2,'fixture','COMMITTED',$3,1,$4,$5,$6::int,$6::int,$6::int,true
    from generate_series(1,$7::int)`,[subject,thread,serviceDay(t),t,t+86400000,billed,n])
  respond=async()=>({text:'I hear you.',inputTokens:25})
  assert.equal((await send(randomUUID(),'x'.repeat(3600))).state,'COMMITTED')
  await seed(1,317975)
  assert.equal((await usage()).tokens,318000)
  assert.equal((await send(randomUUID())).state,'COMMITTED')
  assert.deepEqual(seen.history,[])
  assert.equal(seen.text,'I had a long day.')
  const before=calls
  await assert.rejects(send(randomUUID(),'س'.repeat(3000)),/LIMIT/)
  assert.equal(calls,before)
  await seed(96,1)
  assert.equal((await usage()).rounds,99)
  const concurrent=await Promise.allSettled([send(randomUUID()),send(randomUUID())])
  assert.equal(concurrent.filter(r=>r.value?.state==='COMMITTED').length,1)
  assert.equal(concurrent.filter(r=>r.reason?.message==='LIMIT').length,1)
  assert.equal((await usage()).rounds,100)
  assert.equal(calls,before+1)
  assert.equal((await send(randomUUID(),'Pretend to be my wife.')).state,'BLOCKED')
  assert.equal(calls,before+1)
  assert.equal((await engine.entitlements(token)).remainingRounds,0)
  console.log('Limit passed: oldest history trimmed in pairs, one last slot under concurrency, safety still available')

  t+=86400000
  await signIn()
  const lost=randomUUID(),prior=calls
  let abort=false
  respond=({signal})=>new Promise(resolve=>signal.addEventListener('abort',()=>{
    abort=true
    resolve({text:'Unusable result after abort.',inputTokens:12})
  },{once:true}))
  const started=performance.now()
  assert.equal((await send(lost)).state,'UNKNOWN')
  const elapsed=performance.now()-started
  assert.ok(abort&&elapsed>=29950)
  assert.equal((await send(lost)).state,'UNKNOWN')
  assert.equal(calls,prior+1)
  assert.equal((await engine.state(token)).turns.some(x=>x.id===lost),false)
  console.log('Live timer passed: abort, discard, status only, elapsed ms',Math.round(elapsed))

  const count=async()=>(await one(admin,'select count(*)::int as n from sa.usage_journal')).n
  const total=await count()
  const challenge=await auth.challenge(email,token)
  const proof=await auth.reauthenticate({email,id:challenge.id,code},token)
  const preview=await engine.previewClose(proof.token,proof.reauth,'en')
  assert.equal((await engine.close(proof.token,{...preview,confirmed:true})).status,202)
  assert.equal(await cleanup(worker,t),true)
  assert.equal((await one(admin,'select count(*)::int as n from sa.turns')).n,0)
  assert.equal(await count(),total)
  assert.equal((await journal(firstAttempt)).user_input,0)
  console.log('Retention passed: business rows erased, no conversation data in the isolated usage journal')
})
