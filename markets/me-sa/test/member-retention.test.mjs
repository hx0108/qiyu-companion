import test from 'node:test'
import assert from 'node:assert/strict'
import {scheduleRetention} from '../src/member-retention.mjs'

function clock(){
  let pending=null,at=0
  const failure=[]
  const controls={
    now:()=>at,
    schedule(fn,delay){
      assert.equal(pending,null)
      const task={fn,delay}
      pending=task
      return ()=>{assert.equal(task,pending);pending=null}
    },
    report:(...args)=>failure.push(args)
  }
  const next=()=>{
    assert.ok(pending)
    const {fn,delay}=pending
    at+=delay
    pending=null
    return fn()
  }
  return {controls,next,delay:()=>pending?.delay,failure}
}

test('one immediate sweep, then serial five-second batches and minute expiry with no residual timer',async()=>{
  const c=clock(),due=[]
  const stop=scheduleRetention(async opts=>due.push(opts.expireDue),c.controls)
  assert.equal(c.delay(),0)
  await c.next()
  for(let i=0;i<12;i++){
    assert.equal(c.delay(),5000)
    await c.next()
  }
  assert.deepEqual(due,[true,...Array(11).fill(false),true])
  await stop()
  await stop()
  assert.equal(c.delay(),undefined)
  assert.deepEqual(c.failure,[])
})

test('a failed batch is visible without its exception, retries back off to one minute and then recover',async()=>{
  const c=clock()
  let attempts=0
  const stop=scheduleRetention(async({expireDue})=>{
    if(++attempts<=6)throw Error('sensitive diagnostic')
    assert.equal(expireDue,true)
  },c.controls)
  for(const delay of [5000,10000,20000,40000,60000,60000,5000]){
    await c.next()
    assert.equal(c.delay(),delay)
  }
  assert.deepEqual(c.failure,Array(6).fill(['SA_MEMBER_RETENTION_RETRY']))
  await stop()
})

test('shutdown blocks lease release until the in-flight batch ends and never reschedules it',async()=>{
  const c=clock(),hold=Promise.withResolvers()
  const stop=scheduleRetention(async()=>hold.promise,c.controls)
  const batch=c.next()
  assert.equal(c.delay(),undefined)
  let ended=false
  const stopping=stop().then(()=>{ended=true})
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(ended,false)
  hold.resolve()
  await Promise.all([batch,stopping,stop()])
  assert.equal(ended,true)
  assert.equal(c.delay(),undefined)
})

test('a service stopped before the first tick takes no work',async()=>{
  const c=clock()
  let count=0
  const stop=scheduleRetention(async()=>count++,c.controls)
  await stop()
  assert.equal(count,0)
  assert.equal(c.delay(),undefined)
})
