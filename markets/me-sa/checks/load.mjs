// No model, no existing databases or host ports, no HTTP. Timed work exercises PG transactions.
import {decision} from '../src/consent.mjs'
import {syntheticAgeSource} from '../src/age.mjs'
import {randomUUID,randomBytes} from 'node:crypto'
import {setTimeout as sleep} from 'node:timers/promises'
import {withPG} from './isolated-pg.mjs'
import {createService} from '../src/service.mjs'
import {createIdentity} from '../src/identity.mjs'
import {verifyStores} from '../src/data.mjs'
import {safety,outputAllowed} from '../src/content.mjs'
import assert from 'node:assert/strict'

const mode=process.argv[2]??'smoke'
const phases={smoke:[400,0],steady:[900,2000],burst:[600,500],soak:[3600,2000]}
assert.ok(Object.hasOwn(phases,mode))
const [count,interval]=phases[mode]
const lang=process.argv[3]??'mixed'
assert.ok(['en','ar','mixed'].includes(lang)||mode==='soak'&&lang==='sequence')
const profile=i=>lang==='sequence'?(i<900?'ar':i<1800?'en':'mixed'):lang
const stats=list=>{
  const a=[...list].sort((a,b)=>a-b)
  const p=q=>Number(a[Math.ceil(q*a.length)-1]?.toFixed(3))
  return {n:a.length,p50:p(.5),p95:p(.95),p99:p(.99)}
}
await withPG(async stores=>{
  await verifyStores(stores)
  const mailbox=new Map()
  const auth=createIdentity({stores,secret:randomBytes(32),deliver:(to,v)=>mailbox.set(to,v)})
  await stores.ops.query('update sa.switches set invitations=true,service=true where updated=0')
  let calls=0
  const manualTimes=[],baselineTimes=[]
  const engine=createService({stores,auth,ageSource:syntheticAgeSource(),
    observeContext:(manual,ms)=>(manual?manualTimes:baselineTimes).push(ms),generate:async data=>{
    calls++
    return {text:data.language==='ar'?'أنا أسمعك.':'I hear you.',inputTokens:200}
  }})
  async function enroll(i){
    const email='stress'+i+'@example.invalid'
    await auth.invite(email)
    const {id}=await auth.challenge(email)
    const {token}=await auth.login({email,id,code:mailbox.get(email)})
    const write=(action,b)=>engine.write(token,action,b,randomUUID())
    await write('age',{assertion:'fixture-adult'})
    for(const purpose of ['SERVICE','MEMORY'])await write('consent',decision(purpose,true,0))
    await write('character',{template:'leen'})
    const threads=[]
    for(const mode of ['NO_MEMORY','MANUAL'])threads.push((await write('thread',{mode})).id)
    const first=await engine.send(token,{id:randomUUID(),thread:threads[1],text:'I prefer short replies.'})
    const pick=await write('candidate',{source:first.id,dimension:'REPLY_LENGTH',value:'SHORT'})
    await write('confirm',{id:pick.id,version:1})
    return {token,threads,renewed:Date.now()}
  }
  const users=[]
  for(let i=0;i<50;i+=5)users.push(...await Promise.all(Array.from({length:5},(_,j)=>enroll(i+j))))
  const totals=[],rules=[],active=[],pairs=[],queue=[],rss=[],cpu=[]
  const last=new Map()
  calls=0
  manualTimes.length=baselineTimes.length=0
  let errors=0
  async function send(i) {
    const batch=Math.floor(i/10)
    const index=mode==='soak'?Math.floor(batch/75)*10+i%10:i%10
    const u=users[index]
    if(Date.now()-u.renewed>12*60000){
      u.token=(await auth.refresh(u.token)).token
      u.renewed=Date.now()
    }
    const language=profile(i)==='mixed'?(i%2?'ar':'en'):profile(i)
    const text=language==='ar'?'كان يومي طويلًا':'I had a long day.'
    const variant=(batch+index)%2
    const before=performance.now()
    const result=await engine.send(u.token,{id:randomUUID(),thread:u.threads[variant],text,language})
    const duration=performance.now()-before
    if(result.state!=='COMMITTED')throw Error(result.state)
    totals.push(duration)
    if(batch%2===0)last.set(index,duration)
    else if(last.has(index))pairs.push((duration-last.get(index))*(variant?1:-1))
    const t=performance.now()
    const ok=safety(text).action==='ORDINARY'&&outputAllowed('I hear you.')
    rules.push(performance.now()-t)
    assert.ok(ok)
  }
  let tick=performance.now(),usage=process.cpuUsage()
  const sampler=setInterval(()=>{
    const elapsed=performance.now()-tick
    const cost=process.cpuUsage(usage)
    tick=performance.now()
    usage=process.cpuUsage()
    if(elapsed>=10)cpu.push((cost.system+cost.user)/(10*elapsed))
    active.push(100*(stores.app.totalCount-stores.app.idleCount)/8)
    queue.push(stores.app.waitingCount)
    rss.push(process.memoryUsage().rss/1048576)
  },interval?500:25)
  const started=performance.now()
  const slices=[]
  let windowStart=started,baseline=0,memory=0,sample=0,pairStart=0
  try{
    for(let i=0;i<count;){
      const n=interval?1:10
      if(interval)await sleep(Math.max(0,started+i*interval-performance.now()))
      const result=await Promise.allSettled(Array.from({length:n},(_,j)=>send(i+j)))
      errors+=result.filter(x=>x.status==='rejected').length
      if(errors)throw Error('LOAD_FAILED: '+result.find(x=>x.status==='rejected').reason.message)
      i+=n
      if(interval&&(i%(300000/interval)===0||i===count)){
        const at=performance.now()
        const length=300000/interval
        const window={lang:profile(i-1),done:i,seconds:(at-windowStart)/1000,
          service:stats(totals.slice(-length)),paired:stats(pairs.slice(pairStart)),
          manual:stats(manualTimes.slice(memory)),base:stats(baselineTimes.slice(baseline)),
          cpu:stats(cpu.slice(sample)),rss:stats(rss.slice(sample)),wait:stats(queue.slice(sample)),pool:stats(active.slice(sample))}
        slices.push(window)
        console.log('window '+JSON.stringify(window))
        windowStart=at
        baseline=baselineTimes.length
        memory=manualTimes.length
        pairStart=pairs.length
        sample=active.length
      }
    }
  }finally{
    clearInterval(sampler)
    const seconds=(performance.now()-started)/1000
    console.log(JSON.stringify({mode,lang,registered:50,active:10,errors,localCalls:calls,realCalls:0,
      seconds,throughput:totals.length/seconds,transactionMs:stats(totals),pairedMemoryDeltaMs:stats(pairs),
      isolatedRuleMs:stats(rules),manualContextMs:stats(manualTimes),baselineContextMs:stats(baselineTimes),
      nodeCpuSingleCorePercent:stats(cpu),appPoolPercent:stats(active),
      waiting:stats(queue),nodeRssMiB:stats(rss)}))
  }
  assert.equal(calls,count)
  assert.equal(totals.length,count)
  if(lang==='sequence'){
    for(const [segment,start,end] of [['ar',0,900],['en',900,1800],['mixed',1800,3600]]){
      const relevant=slices.filter(x=>x.lang===segment)
      const first=slices.filter(x=>x.done<=start).reduce((sum,v)=>sum+v.paired.n,0)
      const total=relevant.reduce((sum,v)=>sum+v.paired.n,0)
      console.log('segment '+JSON.stringify({segment,service:stats(totals.slice(start,end)),
        paired:stats(pairs.slice(first,first+total)),seconds:relevant.reduce((sum,v)=>sum+v.seconds,0)}))
    }
  }
})
