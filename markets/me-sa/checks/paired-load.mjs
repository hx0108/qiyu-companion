// PG16, synthetic accounts and a fixed local adapter only. No application settings or real chat.
import {decision} from '../src/consent.mjs'
import {syntheticAgeSource} from '../src/age.mjs'
import assert from 'node:assert/strict'
import {randomUUID,randomBytes,createHash} from 'node:crypto'
import {AsyncLocalStorage} from 'node:async_hooks'
import {monitorEventLoopDelay} from 'node:perf_hooks'
import {setTimeout as wait} from 'node:timers/promises'
import {withPG} from './isolated-pg.mjs'
import {verifyStores} from '../src/data.mjs'
import {createIdentity} from '../src/identity.mjs'
import {createService} from '../src/service.mjs'
import {fixtures,schedule,quantiles as q,measurePair,validateDispatch} from './load-pairs.mjs'

const [mode,language]=process.argv.slice(2)
const specs={probe:[20,100],burst:[600,500],steady:[900,2000],soak:[3600,2000]}
assert.ok(Object.hasOwn(specs,mode)&&process.argv.length===4)
assert.ok(mode==='soak'?language==='sequence':['ar','en','mixed'].includes(language))
const [count,interval]=specs[mode]
const span=new AsyncLocalStorage()
const sum=list=>list.reduce((a,b)=>a+b,0)
const group=sql=>{
  if(sql.startsWith('select s.*,m.email_key'))return 'auth'
  if(sql.startsWith('select sa.turn_snapshot'))return 'snapshot'
  if(sql.startsWith('select p.template,d.*,'))return sql.includes('sa.assets')?'manual':'zero'
  if(sql.startsWith('select body,reply'))return 'history'
  if(sql.startsWith('insert into sa.turns'))return 'reserve'
  if(sql.startsWith("update sa.turns set state='COMMITTED'"))return 'commitTurn'
  if(['begin','commit','rollback'].includes(sql))return sql
  return 'other'
}
// Measure only the test's own pool clients. Do not record SQL text, arguments or payloads.
function trace(pool){
  const installed=new WeakSet()
  pool.on('acquire',client=>{
    if(installed.has(client))return
    installed.add(client)
    const query=client.query
    client.query=function(...args){
      const step=span.getStore()
      if(!step)return query.apply(this,args)
      const key=group(args[0]),at=performance.now()
      const record=()=>{
        const elapsed=performance.now()-at
        step.driver+=elapsed
        step.trips++
        step.parts[key]=(step.parts[key]??0)+elapsed
      }
      const cb=args.at(-1)
      if(typeof cb==='function'){
        args[args.length-1]=function(...out){record();return cb.apply(this,out)}
        return query.apply(this,args)
      }
      return query.apply(this,args).finally(record)
    }
  })
}
const serverCounters=async admin=>(await admin.query(`
  select count(*)::int as patterns,sum(calls)::int as calls,
    sum(total_plan_time) as plan_ms,sum(total_exec_time) as exec_ms,
    sum(blk_read_time+blk_write_time) as io_ms,sum(temp_blks_written)::int as temp_blocks
  from pg_stat_statements(false) where toplevel and dbid=(select oid from pg_database where datname=current_database())
    and userid in ('sa_app'::regrole,'sa_identity'::regrole)`)).rows[0]
const emit=data=>console.log(JSON.stringify(data))
const summary=(rows,pairs,samples)=>({
  service:q(rows.map(r=>r.ms)),driver:q(rows.map(r=>r.driver)),outsideDriver:q(rows.map(r=>r.ms-r.driver)),
  roundTrips:q(rows.map(r=>r.trips)),paired:q(pairs.map(x=>x.delta)),pairedDriver:q(pairs.map(x=>x.driverDelta)),
  dispatchDelay:q(rows.map(r=>r.lag)),cpu:q(samples.map(r=>r.cpu)),pool:q(samples.map(r=>r.pool)),
  queue:q(samples.map(r=>r.wait)),rss:q(samples.map(r=>r.rss))
})

await withPG(async(stores,admin)=>{
  await verifyStores(stores)
  const mailbox=new Map()
  const auth=createIdentity({stores,secret:randomBytes(32),deliver:(to,v)=>mailbox.set(to,v)})
  await stores.ops.query('update sa.switches set invitations=true,service=true where updated=0')
  let submitted=0,preparing=true
  const engine=createService({stores,auth,ageSource:syntheticAgeSource(),generate:async data=>{
    if(!preparing){
      const step=span.getStore()
      validateDispatch(step,data)
      const {preferences,...same}=data
      step.fingerprint=createHash('sha256').update(JSON.stringify(same)).digest('hex')
      submitted++
    }
    return {text:data.language==='ar'?'أنا أسمعك.':'I hear you.',inputTokens:200}
  }})
  async function enroll(i){
    const email='pair'+i+'@example.invalid'
    await auth.invite(email)
    const challenge=await auth.challenge(email)
    const {token}=await auth.login({email,id:challenge.id,code:mailbox.get(email)})
    const write=(action,b)=>engine.write(token,action,b,randomUUID())
    await write('age',{assertion:'fixture-adult'})
    for(const purpose of ['SERVICE','MEMORY'])await write('consent',decision(purpose,true,0))
    await write('character',{template:'leen'})
    const seed=(await write('thread',{mode:'MANUAL'})).id
    for(const {dimension,value,text} of fixtures){
      const first=await engine.send(token,{id:randomUUID(),thread:seed,text,language:'en'})
      assert.equal(first.state,'COMMITTED')
      const pick=await write('candidate',{source:first.id,dimension,value})
      await write('confirm',{id:pick.id,version:1})
    }
    // The seed conversation must not contribute a single extra message to either test arm.
    const zero=(await write('thread',{mode:'NO_MEMORY'})).id
    const manual=(await write('thread',{mode:'MANUAL'})).id
    return {token,zero,manual,renewed:Date.now()}
  }
  const users=[]
  for(let i=0;i<50;i+=5)users.push(...await Promise.all(Array.from({length:5},(_,j)=>enroll(i+j))))
  trace(stores.app)
  trace(stores.identity)
  const rows=[],pairs=[],samples=[],ids=[]
  preparing=false
  await admin.query('select pg_stat_statements_reset()')
  const loop=monitorEventLoopDelay({resolution:10})
  loop.enable()
  let tick=performance.now(),usage=process.cpuUsage()
  const sample=()=>{
    const elapsed=performance.now()-tick,used=process.cpuUsage(usage)
    if(elapsed<10)return
    samples.push({cpu:(used.system+used.user)/(10*elapsed),pool:100*(stores.app.totalCount-stores.app.idleCount)/8,
      wait:stores.app.waitingCount,rss:process.memoryUsage().rss/1048576})
    tick=performance.now()
    usage=process.cpuUsage()
  }
  const sampler=setInterval(sample,mode==='probe'?50:250)
  const start=performance.now()
  let lastRow=0,lastPair=0,lastSample=0,refreshes=0
  try{
    for(let i=0;i<count;i++){
      const step=schedule(i,mode,language)
      const u=users[step.user]
      const target=start+i*interval
      await wait(Math.max(0,target-performance.now()))
      if(Date.now()-u.renewed>12*60000){
        u.token=(await auth.refresh(u.token)).token
        u.renewed=Date.now()
        refreshes++
      }
      const id=randomUUID()
      const payload={id,language:step.lang,thread:step.manual?u.manual:u.zero,
        text:step.lang==='ar'?'كان يومي طويلًا':'I had a long day.'}
      Object.assign(step,{driver:0,trips:0,parts:{}})
      const before=performance.now()
      const result=await span.run(step,()=>engine.send(u.token,payload))
      step.ms=performance.now()-before
      step.lag=Math.max(0,before-target)
      assert.equal(result.state,'COMMITTED')
      assert.equal(result.id,id)
      assert.ok(step.parts.auth>0&&step.parts.snapshot>0&&step.parts[step.manual?'manual':'zero']>0)
      assert.ok(!Object.hasOwn(step.parts,step.manual?'zero':'manual'))
      if(step.second)pairs.push(measurePair(rows[i-10],step))
      ids.push(id)
      rows.push(step)
      if((i+1)*interval%300000===0||i+1===count){
        sample()
        emit({type:'window',done:i+1,profile:step.profile,seconds:(performance.now()-start)/1000,
          ...summary(rows.slice(lastRow),pairs.slice(lastPair),samples.slice(lastSample))})
        lastRow=i+1
        lastPair=pairs.length
        lastSample=samples.length
      }
    }
  }finally{clearInterval(sampler);loop.disable()}
  const seconds=(performance.now()-start)/1000
  const server=await serverCounters(admin)
  const {rows:[evidence]}=await admin.query(`select count(*)::int as total,
    count(*) filter(where h.mode='NO_MEMORY' and jsonb_array_length(t.evidence->'references')=0)::int as zero,
    count(*) filter(where h.mode='MANUAL' and jsonb_array_length(t.evidence->'references')=3)::int as manual
    from sa.turns t join sa.threads h on h.owner=t.owner and h.id=t.thread
    where t.id=any($1::uuid[]) and t.state='COMMITTED' and t.evidence->'complete'='true'::jsonb`,[ids])
  assert.deepEqual(evidence,{total:count,zero:count/2,manual:count/2})
  assert.equal(pairs.length,count/2)
  assert.equal(submitted,count)
  assert.ok(server.calls>=sum(rows.map(r=>r.trips)))
  const details={}
  for(const lang of ['ar','en','mixed']){
    const part=pairs.filter(x=>x.profile===lang)
    if(!part.length)continue
    const by=k=>q(part.filter(x=>x.manualFirst===k).map(x=>x.delta))
    details[lang]={pairs:q(part.map(x=>x.delta)),manualFirst:by(true),zeroFirst:by(false)}
  }
  const total=summary(rows,pairs,samples)
  const tail=rows.filter(r=>r.ms>=total.service.p95)
  const summaryParts={}
  for(const key of new Set(rows.flatMap(r=>Object.keys(r.parts)))){
    const values=rows.filter(r=>key in r.parts).map(r=>r.parts[key])
    summaryParts[key]=q(values)
  }
  for(const r of rows){
    const {fingerprint,user,...safe}=r
    emit({type:'row',...safe})
  }
  emit({type:'result',mode,language,synthetic:true,realCalls:0,registered:50,active:10,submitted,errors:0,refreshes,
    seconds,throughput:count/seconds,evidence,details,...total,summaryParts,server,
    allDriverMs:sum(rows.map(r=>r.driver)),tailDriverShare:sum(tail.map(r=>r.driver))/sum(tail.map(r=>r.ms)),
    eventLoopP95ms:loop.percentile(95)/1e6,eventLoopP99ms:loop.percentile(99)/1e6})
},{measureStatements:true})
