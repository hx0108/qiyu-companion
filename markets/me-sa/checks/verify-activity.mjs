// Local clock injection only. The HTTP client can never submit a time or duration.
import {randomBytes,randomUUID} from 'node:crypto'
import {fork} from 'node:child_process'
import assert from 'node:assert/strict'
import {withPG} from './isolated-pg.mjs'
import {createIdentity} from '../src/identity.mjs'
import {createService} from '../src/service.mjs'
import {decision} from '../src/consent.mjs'
import {syntheticAgeSource} from '../src/age.mjs'
import {verifyStores,one,transaction} from '../src/data.mjs'
import {expire,cleanup} from '../src/operations.mjs'

await withPG(async(stores,admin)=>{
  const realm=await verifyStores(stores)
  await stores.ops.query('update sa.switches set service=true,invitations=true where updated=0')
  let time=Date.parse('2036-01-01T22:55:00+03:00'),calls=0
  const now=()=>time,secret=randomBytes(32),codes=new Map()
  const restart=()=>{
    const auth=createIdentity({stores,now,secret,deliver:(to,code)=>codes.set(to,code)})
    const engine=createService({stores,auth,now,ageSource:syntheticAgeSource(),generate:()=>{calls++;return 'Local reply.'}})
    return {auth,engine}
  }
  let {auth,engine}=restart()
  const email='activity@example.invalid'
  await auth.invite(email)
  async function login(){
    const challenge=await auth.challenge(email)
    return (await auth.login({email,id:challenge.id,code:codes.get(email)})).token
  }
  let token=await login()
  const owner=(await auth.session(token)).owner
  const act=(name,body)=>engine.write(token,name,body,randomUUID())
  await act('age',{assertion:'fixture-adult'})
  await act('consent',decision('SERVICE',true,0))
  await act('character',{template:'leen'})
  const {id:thread}=await act('thread',{mode:'NO_MEMORY'})
  const totals=async()=>one(admin,'select active_ms,reminder_seq from sa.accounts where owner=$1',[owner])
  const active=async expected=>assert.equal((await totals()).active_ms,expected)
  const page=randomUUID(),other=randomUUID()
  let tick=0
  const beat=(continuous=true)=>engine.heartbeat(token,{page,tick:++tick,continuous})
  await beat(false)
  time+=30000
  await beat()
  await active(30000)
  time+=90000
  await beat(false)
  await active(30000)
  time+=10000
  await engine.heartbeat(token,{page:other,tick:1,continuous:false})
  time+=20000
  await beat()
  time+=10000
  await engine.heartbeat(token,{page:other,tick:2,continuous:true})
  await active(70000)
  const dual=await login()
  time+=5000
  await engine.heartbeat(dual,{page,tick:1,continuous:true})
  await active(70000)
  time+=20000
  await engine.heartbeat(dual,{page,tick:2,continuous:true})
  await active(90000)
  time+=5000
  await beat()
  // Union [0,30] and [120,190] seconds. The overlap from 150 to 160 is counted once.
  const union=30000+70000
  await active(union)
  const invalid={page,tick:tick+1,continuous:true}
  for(const body of [{...invalid,seconds:30},{...invalid,at:time},{...invalid,owner},{...invalid,continuous:'true'},
    {...invalid,page:'other'},{...invalid,tick:0},{...invalid,tick:2.5},{page},null]){
    await assert.rejects(engine.heartbeat(token,body),/INVALID/)
  }
  time+=10000
  await engine.heartbeat(token,{page,tick,continuous:true})
  await engine.heartbeat(token,{page,tick:1,continuous:true})
  await active(union)
  time-=11000
  await assert.rejects(beat(),/CLOCK/)
  time+=31000
  await beat()
  await active(union)
  console.log('PASS hidden time excluded, interleaved tabs, two device families, duplicates, out-of-order, missing tick and rollback')
  const hidden=await one(admin,'select * from sa.activity_windows')
  assert.ok(!JSON.stringify(hidden).includes(page)&&!JSON.stringify(hidden).includes(other))
  const exposed=JSON.stringify(await engine.state(token))
  assert.doesNotMatch(exposed,/active_ms|last_active|reminder_seq|covered|streams/)
  for(const role of ['ops','worker','identity'])await assert.rejects(stores[role].query('select * from sa.activity_windows'),{code:'42501'})
  assert.equal(await transaction(stores.app,randomUUID(),async c=>(await c.query('select * from sa.activity_windows')).rowCount),0)
  await act('pause',{paused:true})
  await assert.rejects(beat(),/ELIGIBILITY/)
  await act('pause',{paused:false})
  time+=20000
  await beat()
  await active(union)
  time+=300000
  await beat()
  await active(union+300000)
  time+=300001
  await beat()
  await active(0)
  console.log('PASS isolated windows, non-public state, pause boundary, exactly 5 minutes counted and +1ms reset')
  const origin=time
  token=(await auth.refresh(token)).token
  // Start a brand-new Node process and wait for exit on each call. Only the two disposable
  // non-admin roles and a synthetic session cross the private parent-to-child pipe.
  async function freshProcess(action,body){
    const pair=['app','identity'].map(role=>stores[role].options)
    assert.ok(pair.every(x=>x.host==='127.0.0.1'&&x.database==='qiyu_sa_lab'&&x.port===pair[0].port))
    const child=fork(new URL('./activity-process.mjs',import.meta.url),[],{
      windowsHide:true,silent:true,execArgv:[],timeout:15000,
      env:{SystemRoot:process.env.SystemRoot,PATH:process.env.PATH}
    })
    let reply
    const done=new Promise((resolve,reject)=>{
      child.once('error',reject)
      child.once('message',message=>{reply=message})
      child.once('exit',code=>code===0&&reply?resolve(reply):reject(Error('COLD_ACTIVITY_FAILED')))
    })
    child.send({realm,port:pair[0].port,access:pair.map(x=>x.password),secret:secret.toString('hex'),
      token,time,action,body})
    return done
  }
  let refreshed=time
  const until=async delta=>{
    time=origin+delta
    if(time-refreshed>=600000){token=(await auth.refresh(token)).token;refreshed=time}
  }
  const timings=[]
  for(let i=1;i<240;i++){
    await until(30000*i)
    if(i===131)({auth,engine}=restart())
    const start=performance.now()
    assert.deepEqual(await beat(),{remind:false,sequence:0})
    timings.push(performance.now()-start)
  }
  await until(7199000)
  assert.deepEqual(await beat(),{remind:false,sequence:0})
  await active(7199000)
  await engine.heartbeat(token,{page:other,tick:3,continuous:false})
  await until(7200000)
  const race=await Promise.all([beat(),restart().engine.heartbeat(token,{page:other,tick:4,continuous:true})])
  assert.equal(race.filter(r=>r.remind).length,1)
  assert.ok(race.every(r=>r.sequence===1))
  await active(0)
  const winner=race[0].remind?page:other
  await assert.rejects(engine.acknowledgeBreak(token,{page:winner===page?other:page,sequence:1}),/VERSION/)
  await assert.rejects(engine.acknowledgeBreak(token,{page:winner,sequence:2}),/VERSION/)
  await until(7259999)
  assert.equal((await beat()).remind,false)
  await until(7260000)
  assert.deepEqual(await beat(),{remind:true,sequence:1})
  const ack=()=>engine.acknowledgeBreak(token,{page,sequence:1})
  assert.deepEqual(await freshProcess('acknowledgeBreak',{page,sequence:1}),{sequence:1})
  assert.deepEqual(await ack(),{sequence:1})
  assert.deepEqual(await ack(),{sequence:1})
  ;({auth,engine}=restart())
  await until(7320000)
  assert.deepEqual(await freshProcess('heartbeat',{page,tick:++tick,continuous:true}),{remind:false,sequence:1})
  await active(120000)
  console.log('PASS confirmed in one Node process, no replay from a second cold process with independent PG connections')
  assert.deepEqual(await beat(),{remind:false,sequence:1})
  for(let offset=7620000;offset<14400000;offset+=300000){
    await until(offset)
    assert.equal((await beat()).remind,false)
  }
  await until(14400000)
  assert.deepEqual(await beat(),{remind:true,sequence:2})
  await active(0)
  await assert.rejects(ack(),/VERSION/)
  assert.equal(calls,0)
  assert.equal((await one(admin,'select count(*)::int n from sa.turns')).n,0)
  // The second break is still pending. Simulate an exhausted trial and no provider.
  const {day}=await engine.entitlements(token)
  await admin.query('update sa.accounts set first_success=$1 where owner=$2',[time-35*86400000,owner])
  await admin.query(`insert into sa.turns(owner,id,thread,digest,state,service_day,epoch,created,expires,reserve,billed,reported_input,blocked)
    select owner,gen_random_uuid(),$1,'fixture','COMMITTED',$2,epoch,$3,$4,1,1,1,true
    from sa.accounts cross join generate_series(1,100) where owner=$5`,[thread,day,time,time+86400000,owner])
  const unavailable=createService({stores,auth,now})
  const balance=await unavailable.entitlements(token)
  assert.equal(balance.expired,true)
  assert.equal(balance.remainingRounds,0)
  const urgent=await unavailable.send(token,{id:randomUUID(),text:'I am in immediate danger.',thread})
  assert.equal(urgent.reason,'SAFETY')
  assert.deepEqual(await unavailable.entitlements(token),balance)
  assert.equal((await one(admin,"select count(*)::int n from sa.tickets where category='SAFETY'")).n,1)
  assert.equal((await one(admin,'select count(*)::int n from sa.candidates')).n,0)
  assert.equal(calls,0)
  console.log('PASS pending break, exhausted allowance, expired trial and no provider still allow safety help with zero additional charge')
  console.log('PASS Riyadh midnight, 119:59 / 120:00, two service instances, one grant, lost receipt retry, acknowledgement, restart, 240 minutes and urgent help')
  timings.sort((x,y)=>x-y)
  const q=p=>timings[Math.ceil(p*timings.length)-1].toFixed(2)
  console.log('MEASURE n='+timings.length+' heartbeat_ms P50='+q(.5)+' P95='+q(.95)+' P99='+q(.99))
  time+=300000
  const count=async()=>(await one(admin,'select count(*)::int n from sa.activity_windows')).n
  await expire(stores.worker,time)
  assert.equal(await count(),1)
  await expire(stores.worker,++time)
  assert.equal(await count(),0)
  await beat()
  await act('consent',decision('SERVICE',false,1))
  assert.equal(await count(),0)
  await active(0)
  await assert.rejects(engine.heartbeat(token,{}),/ELIGIBILITY/)
  const challenge=await auth.challenge(email,token)
  const proof=await auth.reauthenticate({email,id:challenge.id,code:codes.get(email)},token)
  token=proof.token
  await act('consent',decision('SERVICE',true,2))
  await beat(false)
  assert.equal(await count(),1)
  const close=await engine.previewClose(token,proof.reauth,'en')
  await engine.close(token,{...close,confirmed:true})
  assert.equal(await count(),0)
  assert.equal(await cleanup(stores.worker,time),true)
  console.log('PASS TTL, consent withdrawal, re-entry, atomic close and worker cleanup')
},{beforeActivity:async(stores,admin,sql)=>{
  await assert.rejects(verifyStores(stores),/STORE_MISMATCH/)
  const c=await admin.connect()
  try{
    const interrupted=sql.replace(/commit;\s*$/,()=>"do $$ begin raise exception 'ACTIVITY_INTERRUPT'; end $$;")
    assert.notEqual(interrupted,sql)
    await assert.rejects(c.query(interrupted),/ACTIVITY_INTERRUPT/)
    await c.query('rollback')
    await assert.rejects(c.query(sql.replace('begin;','begin; insert into sa.accounts(owner) values(gen_random_uuid());')),/EMPTY_SA_LAB_ACTIVITY_REQUIRED/)
    await c.query('rollback')
    await assert.rejects(verifyStores(stores),/STORE_MISMATCH/)
    assert.equal((await one(c,"select to_regclass('sa.activity_windows') a")).a,null)
    console.log('PASS missing migration, rollback and non-empty store all rejected')
  }finally{c.release()}
}})
