// Service-only, no remote connections. A new in-memory SA database for each phase.
// Exercise the member story service under the sa_app role with synthetic account
// identities instead of measuring sign-in, a browser or an external provider.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {AsyncLocalStorage} from 'node:async_hooks'
import {setTimeout as sleep} from 'node:timers/promises'
import {one,transaction} from '../src/data.mjs'
import {digest} from '../src/service.mjs'
import {memberStories,storyReady} from '../src/story/store.mjs'
import {withFreshStoryStore} from './story-member-local.mjs'
import {quantiles} from './load-pairs.mjs'

// Reproduce the steady workload's exact inputs serially with no pacing.
// Diagnostic runs are never substituted for a timed acceptance run.
const phases={probe:[50,4,0],diagnostic:[10,18,0],steady:[10,18,2000],burst:[40,12,500],soak:[10,72,2000]}
const [mode,...extra]=process.argv.slice(2)
assert.ok(Object.hasOwn(phases,mode)&&!extra.length)
const [width,perUser,interval]=phases[mode]
const total=50*perUser
const planned=[]
const rotations=[0,1,2,3,4]
for(let cycle=0;cycle<total/width;cycle++){
  // Four cohorts run concurrently in burst mode. Rotate the resting ten
  // every third cycle without changing the other participants' time slots.
  if(mode==='burst'&&cycle&&cycle%3===0){
    const replace=cycle/3-1
    ;[rotations[4],rotations[replace]]=[rotations[replace],rotations[4]]
  }
  const first=width===10?10*Math.floor(cycle/perUser):0
  for(let i=0;i<width;i++)planned.push(first+10*rotations[Math.floor(i/10)]+i%10)
}
assert.equal(planned.length,total)
for(let i=0;i<50;i++){
  const positions=planned.flatMap((uid,j)=>uid===i?[j]:[])
  assert.equal(positions.length,perUser)
  assert.ok(positions.slice(1).every((pos,j)=>pos-positions[j]>=width))
}

const stats=xs=>xs.length?{...quantiles(xs),peak:+Math.max(...xs).toFixed(3)}:{n:0}
const trace=new AsyncLocalStorage()
const sum=xs=>xs.reduce((a,b)=>a+b,0)
const messages={
  en:['A small kite.','The light is soft.','I like quiet mornings.'],
  ar:['نسيم خفيف.','الضوء ناعم.','أحب الصباح.'],
  mixed:['نسيم soft.','A blue طائرة.','Quiet هنا.']
}
const log=value=>console.log(JSON.stringify({mode,...value}))
async function run({pool,admin}){
  await storyReady(pool)
  const users=[],rows=[],cpu=[],util=[],rss=[],backlog=[],jobs=new Set()
  let measured=false,busyMs=0,waiting=0
  const db={async connect(){
    const queued=performance.now()
    waiting++
    const c=await pool.connect()
    waiting--
    const start=performance.now(),row=trace.getStore()
    if(row)row.queue.push(start-queued)
    return {
      async query(sql,args){
        if(row){
          row.sql++
          if(sql.startsWith('insert into sa.story_quota')){
            row.reserve=args[3]
            row.holdStart=performance.now()
          }
        }
        try{return await c.query(sql,args)}
        catch(e){
          if(row)row.sqlError=/^[A-Z0-9]{5}$/.test(e.code)?e.code:'DB'
          throw e
        }
      },
      release(){
        if(measured)busyMs+=performance.now()-start
        c.release()
      }
    }
  }}
  const inside=(owner,work)=>transaction(db,owner,async c=>{
    const a=await one(c,'select * from sa.accounts where owner=sa.actor() for update')
    assert.ok(a)
    return work(c,a,{digest:'load-'+owner,display_epoch:1})
  })
  const channel={market:'sa',live:false,async generate(_,request){
    const row=trace.getStore()
    row.sends++
    assert.equal(row.sends,1)
    assert.ok(request.example?.line)
    return request.example
  }}
  const now=()=>{
    const t=Date.now(),row=trace.getStore()
    if(row){
      if(row.lastTime>t)row.backwards=Math.max(row.backwards??0,row.lastTime-t)
      row.lastTime=t
    }
    return t
  }
  const service=memberStories({inside,channel,now,digest})
  const api=async(u,path,body,expected=200)=>{
    const res=await service({session:u.owner,key:body?.id??randomUUID(),locale:u.locale,
      path,body,method:body?'POST':'GET'})
    if(res.status!==expected){
      const row=trace.getStore()
      if(row&&/^[A-Z_]{2,32}$/.test(res.body?.code))row.reason=res.body.code
      throw Error('STATUS_'+res.status)
    }
    return res.body
  }
  for(let i=0;i<50;i++){
    const owner=randomUUID(),role=['nada','sama','leen'][i%3],story=i%2?'shop':'star'
    const u={owner,locale:i%4<2?'en':'ar-SA',count:0,version:1,reserved:0}
    await admin.query("insert into sa.accounts(owner,age,consent,persona_version,character_id) values($1,'VERIFIED',true,1,gen_random_uuid())",[owner])
    await admin.query("insert into sa.personas(owner,version,template,self_style,created) values($1,1,$2,'FEMININE',$3)",[owner,role,Date.now()])
    const {version,notice}=(await api(u,'/stories')).consent
    await api(u,'/story-consents',{allowed:true,expected:0,locale:u.locale,version,notice})
    const root=await api(u,'/story-roots',{storyKey:story,revision:1,storyConsentRevision:1,personaVersion:1},201)
    u.path='/story-lines/'+root.lineId
    users.push(u)
  }
  const started=performance.now(),origin=Date.now()
  let last=started,prev=process.cpuUsage()
  measured=true
  function sample(){
    const now=performance.now(),usage=process.cpuUsage()
    cpu.push((usage.user+usage.system-prev.user-prev.system)/10/(now-last))
    util.push(busyMs*100/(now-last))
    rss.push(Math.round(process.memoryUsage().rss/1048576))
    backlog.push(waiting)
    last=now;prev=usage;busyMs=0
  }
  const timer=setInterval(sample,1000)
  const send=async(i,u)=>{
    const t=performance.now(),lang=['en','ar','mixed'][(u.count+i)%3]
    const row={sends:0,sql:0,queue:[],lang,lag:t-started-i*interval,clock:Math.abs(Date.now()-origin-(t-started))}
    const text=messages[lang][u.count%3]
    await trace.run(row,async()=>{
      let step='COMMIT'
      try{
        const result=await api(u,u.path+'/turns',{id:randomUUID(),kind:'TEXT',expectedVersion:u.version,
          settingsRevision:1,uiLocale:u.locale,text})
        row.commit=performance.now()-t
        step=['FAILED','CANCELLED','BLOCKED'].includes(result.state)?result.state:'COMMITTED_STATE'
        if(/^[A-Z_]{2,32}$/.test(result.reason))row.reason=result.reason
        assert.equal(result.state,'COMMITTED')
        step='CHARGE'
        assert.equal(result.chargedRounds,1)
        assert.equal(row.sends,1)
        step='RESERVE'
        assert.ok(Number.isInteger(row.reserve)&&row.reserve>0)
        row.hold=performance.now()-row.holdStart
        u.version=result.version
        u.count++
        u.reserved+=row.reserve
        const t1=performance.now()
        step='READ'
        const state=await api(u,u.path)
        row.read=performance.now()-t1
        step='STAGE'
        assert.equal(state.stage,1)
        step='VERSION'
        assert.equal(state.version,u.version)
        step='BALANCE'
        assert.equal(state.remaining,100-u.count)
        step='NO_PENDING'
        assert.ok(!state.pendingTurnId)
        step='LINE'
        assert.ok(state.lines.some(l=>l.turnId===result.id&&l.who==='ta'))
        row.ok=true
      }catch(e){
        row.error=/^STATUS_\d+$/.test(e.message)?e.message:step
        log({event:'error',index:i,slot:planned[i],lang,step,code:row.error,sends:row.sends,
          sql:row.sql,sqlError:row.sqlError,reason:row.reason,clock:row.clock,backwards:row.backwards,
          elapsed:performance.now()-t,utc:new Date().toISOString()})
      }finally{row.ms=performance.now()-t;rows.push(row)}
    })
  }
  log({event:'start',accounts:users.length,total,interval,utc:new Date().toISOString()})
  try{
    for(let i=0;i<total;i++){
      if(interval){
        const until=started+i*interval
        while(performance.now()<until)await sleep(Math.max(1,until-performance.now()))
        // Do not replay hours of missed traffic in a burst after host sleep.
        if(performance.now()-until>=20000)throw Error('SCHEDULE_INTERRUPTED')
      }
      if(i&&i%150===0)log({event:'checkpoint',finished:rows.length,errors:rows.filter(x=>!x.ok).length,
        queue:waiting,rssMiB:rss.at(-1),utc:new Date().toISOString()})
      const job=send(i,users[planned[i]])
      jobs.add(job)
      job.finally(()=>jobs.delete(job))
      if(!interval)await job
    }
    if(interval)await sleep(Math.max(0,started+total*interval-performance.now()))
  }finally{
    await Promise.allSettled(jobs)
    measured=false
    clearInterval(timer)
    if(!cpu.length||performance.now()-last>500)sample()
  }
  const elapsed=performance.now()-started
  const dbCounts=await one(admin,'select count(distinct owner)::int as owners,count(*) filter(where charged)::int as charged,count(*) filter(where not charged)::int as holds from sa.story_quota')
  const good=rows.filter(x=>x.ok)
  const byLanguage=Object.fromEntries(Object.keys(messages).map(k=>[k,stats(rows.filter(x=>x.lang===k).map(x=>x.ms))]))
  const result={event:'result',utc:new Date().toISOString(),expected:total,elapsedMs:Math.round(elapsed),count:rows.length,
    success:good.length,errors:rows.length-good.length,errorCodes:rows.filter(x=>x.error).slice(0,4).map(x=>x.error),
    calls:sum(rows.map(x=>x.sends)),dbCounts,byLanguage,roundTripMs:stats(rows.map(x=>x.ms)),
    commitMs:stats(good.map(x=>x.commit)),readMs:stats(good.map(x=>x.read)),holdMs:stats(good.map(x=>x.hold)),
    lagMs:stats(rows.map(x=>x.lag)),clockDriftMs:stats(rows.map(x=>x.clock)),trips:stats(rows.map(x=>x.sql)),
    queueMs:stats(rows.flatMap(x=>x.queue)),cpuPctOneCore:stats(cpu),poolPct:stats(util),waiting:stats(backlog),
    rssMiB:{...stats(rss),first:rss[0],last:rss.at(-1)},reserveTokens:stats(good.map(x=>x.reserve)),
    perAccountRounds:stats(users.map(x=>x.count)),perAccountReserve:stats(users.map(x=>x.reserved))}
  log(result)
  assert.equal(result.errors,0)
  assert.equal(result.calls,total)
  assert.deepEqual(dbCounts,{owners:50,charged:total,holds:0})
  assert.ok(users.every(u=>u.count===perUser&&u.reserved<=320000))
}
await withFreshStoryStore(run)
