import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {withPG} from './isolated-pg.mjs'
import {one,transaction,verifyStores} from '../src/data.mjs'
import {cleanup,operate} from '../src/operations.mjs'
import {progressFor,runErasureCheck} from '../src/outbox.mjs'

const base=Date.now(),owner=randomUUID(),closed=randomUUID(),request=randomUUID(),closeId=randomUUID()
const count=async admin=>(await one(admin,'select count(*)::int as n from sa.erase_outbox')).n
async function seedJobs(admin){
  await admin.query('insert into sa.accounts(owner) values($1)',[owner])
  await admin.query("insert into sa.deletion_jobs values($1,$2,$3,'thread',$4)",[owner,request,base,randomUUID()])
  await admin.query('insert into sa.receipts(owner,id,digest,created,deadline) values($1,$2,$3,$4,$5)',
    [closed,closeId,randomUUID(),base,base+35*86400000])
}
async function beforeOutbox(stores,admin,migration){
  await assert.rejects(verifyStores(stores),/STORE_MISMATCH/)
  await seedJobs(admin)
  const c=await admin.connect()
  try{
    const interrupted=migration.replace(/commit;\s*$/,()=>"do $$ begin raise exception 'INTERRUPT_TEST'; end $$;")
    assert.notEqual(interrupted,migration)
    await assert.rejects(c.query(interrupted),/INTERRUPT_TEST/)
    await c.query('rollback')
    assert.equal((await one(c,"select to_regclass('sa.erase_outbox') as table_name")).table_name,null)
    assert.equal((await one(c,'select count(*)::int as n from sa.deletion_jobs')).n,1)
  }finally{c.release()}
}

async function seedTurns(admin){
  const thread=randomUUID()
  await admin.query("insert into sa.threads(owner,id,mode) values($1,$2,'NO_MEMORY')",[owner,thread])
  await admin.query(`insert into sa.turns(owner,id,thread,digest,state,service_day,epoch,created,expires,reserve,billed)
    select $1,gen_random_uuid(),$2,'fixture',state,current_date,1,$3,$4,reserve,billed
      from (values ('COMMITTED',100,20),('UNKNOWN',100,0),('BLOCKED',0,0)) v(state,reserve,billed)`,
    [owner,thread,base,base+86400000])
}
async function beforeUsage(stores,admin,migration){
  await assert.rejects(verifyStores(stores),/STORE_MISMATCH/)
  await seedTurns(admin)
  const c=await admin.connect()
  try{
    const interrupted=migration.replace(/commit;\s*$/,()=>"do $$ begin raise exception 'USAGE_INTERRUPT'; end $$;")
    assert.notEqual(interrupted,migration)
    await assert.rejects(c.query(interrupted),/USAGE_INTERRUPT/)
    await c.query('rollback')
    assert.equal((await one(c,"select to_regclass('sa.usage_journal') as name")).name,null)
    assert.equal(await count(c),10)
  }finally{c.release()}
}

async function verifyJournals(admin){
  assert.deepEqual((await admin.query('select delivery,user_input from sa.usage_journal order by delivery')).rows,
    [{delivery:'COMMITTED',user_input:20},{delivery:'UNKNOWN',user_input:0}])
  assert.equal((await one(admin,"select count(*)::int as n from sa.turns where reported_input is null")).n,3)
  assert.equal(await count(admin),10)
}
async function test(stores,admin){
  const {app,worker,ops,identity}=stores
  await verifyStores(stores)
  await seedJobs(admin)
  await seedTurns(admin)
  await verifyJournals(admin)
  const status=()=>transaction(app,owner,c=>progressFor(c,request))
  const alerts=at=>operate(ops,()=>at).dashboard()
  assert.deepEqual(await status(),{downstream:'UNVERIFIED',backup:'UNVERIFIED'})
  assert.equal((await alerts(base)).erasePending,10)
  assert.equal((await alerts(base+23*3600000-1)).eraseDueSoon,0)
  assert.equal((await alerts(base+23*3600000)).eraseDueSoon,8)
  assert.equal((await alerts(base+86400000)).eraseOverdue,8)
  assert.equal((await alerts(base+30*86400000)).eraseOverdue,10)
  assert.equal(JSON.stringify(await alerts(base)).includes(owner),false)
  await assert.rejects(transaction(app,owner,async c=>{
    await c.query("insert into sa.deletion_jobs(owner,created,scope,target) values(sa.actor(),$1,'preference',$2)",[base,randomUUID()])
    throw Error('ABORT_JOB')
  }),/ABORT_JOB/)
  assert.equal(await count(admin),10)
  console.log('Fresh store passed: equivalent job and usage journals, deadline alerts, transaction abort')

  for(const pool of [app,ops,identity,worker]){
    await assert.rejects(pool.query('select * from sa.erase_outbox'),{code:'42501'})
    await assert.rejects(pool.query('delete from sa.erase_events'),{code:'42501'})
    if(pool!==worker)await assert.rejects(pool.query("select * from sa.lease_erasure('QUEUE',$1)",[base]),{code:'42501'})
  }
  const cross=await transaction(app,randomUUID(),c=>c.query('select * from sa.erasure_summary($1)',[request]))
  assert.equal(cross.rowCount,0)
  await assert.rejects(app.query("select sa.queue_erasure(null,null,'account',null,0)"),{code:'42501'})
  console.log('Visibility passed: no direct reads or forged claims, anonymous aggregate, no cross-owner progress')

  const run=(destination,adapter,at=base)=>runErasureCheck({worker,destination,adapter,now:()=>at})
  const ok=(k,receipt=randomUUID())=>({...k,state:'CHECKED',receipt})
  const calls=[]
  const missing=k=>({...k,state:'MISSING'})
  const adapter={stage:'SYNTHETIC',lookup:missing,erase:k=>{
    assert.deepEqual(Object.keys(k).sort(),['destination','item','request'])
    assert.equal(k.request,request)
    calls.push(k.item)
    return ok(k)
  }}
  await assert.rejects(run('QUEUE',null),/NO_ERASURE_ADAPTER/)
  await assert.rejects(run('BILLING',adapter),/NO_ERASURE_ADAPTER/)
  const two=await Promise.all([run('QUEUE',adapter),run('QUEUE',adapter)])
  assert.equal(two.filter(r=>r?.stage==='LAB_CHECKED').length,1)
  assert.equal(two.filter(x=>!x).length,1)
  assert.equal(calls.length,1)
  assert.equal(await run('QUEUE',adapter),null)
  const proof=randomUUID()
  assert.deepEqual(await run('OBJECT',{...adapter,lookup:k=>ok(k,proof)}),
    {stage:'LAB_CHECKED',retryAt:null,sent:false})
  assert.equal(calls.length,1)
  assert.equal((await status()).downstream,'UNVERIFIED')
  console.log('Concurrency passed: single dispatch, prior receipt, partial evidence, close waits for local erase')

  const delays=[60000,300000,1800000]
  let t=base
  const retry={...adapter,erase:k=>{calls.push(k.item);return {...k,state:'RETRYABLE'}}}
  for(const delay of delays){
    assert.deepEqual(await run('EXPORT',retry,t),{stage:'RETRY',retryAt:t+delay,sent:true})
    t+=delay
    assert.equal(await run('EXPORT',retry,t-1),null)
  }
  assert.deepEqual(await run('EXPORT',retry,t),{stage:'REVIEW',retryAt:null,sent:true})
  assert.equal(calls.length,5)
  assert.equal(new Set(calls.slice(1)).size,1)
  assert.equal(await run('EXPORT',retry,t+86400000),null)
  assert.equal((await alerts(t)).eraseReview,1)
  assert.equal((await status()).downstream,'REVIEW')
  console.log('Retries passed: 1, 5 and 30 minutes, stable idempotency ID, manual escalation')

  let attempts=0
  const lost={...adapter,erase:()=>{attempts++;throw Error('Lost after send')}}
  assert.deepEqual(await run('PROVIDER',lost),{stage:'RECONCILE',retryAt:base+60000,sent:true})
  assert.equal((await alerts(base)).eraseLookup,1)
  assert.deepEqual(await run('PROVIDER',lost,base+60000),{stage:'RECONCILE',retryAt:base+360000,sent:false})
  assert.deepEqual(await run('PROVIDER',{...lost,lookup:k=>ok(k)},base+360000),
    {stage:'LAB_CHECKED',retryAt:null,sent:false})
  assert.equal(attempts,1)
  const lease=await one(worker,"select * from sa.lease_erasure('BACKUP',$1)",[base])
  assert.equal(await run('BACKUP',adapter,base+59999),null)
  assert.equal((await alerts(base+60000)).eraseLookup,1)
  assert.deepEqual(await run('BACKUP',adapter,base+60000),{stage:'RECONCILE',retryAt:base+120000,sent:false})
  await assert.rejects(worker.query("select * from sa.settle_erasure($1,$2,'LAB_CHECKED',$3,$4)",
    [lease.item,lease.lease,randomUUID(),base+60000]),/LEASE_LOST/)
  assert.equal((await status()).backup,'RECONCILE')
  assert.equal((await run('BACKUP',{...adapter,lookup:k=>ok(k)},base+120000)).stage,'LAB_CHECKED')
  assert.deepEqual(await status(),{downstream:'REVIEW',backup:'LAB_CHECKED'})
  assert.equal(calls.length,5)
  console.log('Reconciliation passed: lost reply, lookup only after crash, stale lease refused, independent backup')

  // The old journal backfill deliberately has no identity data. It cannot prove
  // local erasure. Only the fresh lab below gets a complete retirement record.
  await assert.rejects(cleanup(worker,t),/RETENTION_IDENTITY/)
  const orphan=await one(admin,'select stage,verified from sa.receipts where owner=$1',[closed])
  assert.deepEqual(orphan,{stage:'ACCEPTED',verified:null})
  assert.equal(await count(admin),10)
  const key=randomUUID()
  await transaction(admin,null,async c=>{
    await c.query("insert into sa.invites(email_key,batch,expires,claimed) values($1,'OUTBOX',$2,true)",[key,base+86400000])
    await c.query('insert into sa.members(owner,email_key,active) values($1,$2,false)',[closed,key])
    await c.query("insert into sa.accounts(owner,status) values($1,'CLOSING')",[closed])
  })
  assert.equal(await cleanup(worker,t),true)
  assert.equal((await one(admin,`select not exists(select from sa.invites where email_key=$1)
    and not exists(select from sa.members where owner=$2)
    and not exists(select from sa.accounts where owner=$2) as erased`,[key,closed])).erased,true)
  console.log('Orphan receipt refused. Inactive member, claimed invitation and closing account erased together')
  assert.equal((await run('OBJECT',{...adapter,lookup:k=>ok(k,proof)},t)).stage,'REVIEW')
  assert.equal((await run('QUEUE',{...adapter,lookup:k=>ok({...k,request})},t)).stage,'REVIEW')
  assert.equal((await run('EXPORT',{...adapter,lookup:k=>ok(k,'not-a-proof')},t)).stage,'REVIEW')
  assert.equal((await alerts(t)).eraseReview,4)
  assert.equal((await one(admin,'select stage from sa.receipts where owner=$1',[closed])).stage,'LOCAL_ERASED')
  assert.equal((await one(admin,"select count(*)::int as n from sa.erase_events where stage='REVIEW'")).n,4)
  assert.equal((await one(admin,'select count(*)::int as n from sa.erase_outbox where owner=$1',[closed])).n,5)
  console.log('Evidence passed: replayed, malformed and wrong-request proofs refused, no global completion')

  const other=randomUUID(),job=randomUUID(),otherProgress=()=>transaction(app,other,c=>progressFor(c,job))
  await transaction(app,other,async c=>{
    await c.query('insert into sa.accounts(owner) values(sa.actor())')
    await c.query("insert into sa.deletion_jobs values(sa.actor(),$1,$2,'message',$3)",[job,base-1,randomUUID()])
  })
  const copies=new Set(['QUEUE','OBJECT','EXPORT','PROVIDER','BACKUP'])
  const lab={stage:'SYNTHETIC',lookup:missing,erase:k=>{
    if(k.request!==job||!copies.delete(k.destination))return {state:'ERROR'}
    return ok(k)
  }}
  for(const dest of ['QUEUE','OBJECT','EXPORT','PROVIDER']){
    assert.deepEqual(await run(dest,lab,base-1),{stage:'LAB_CHECKED',sent:true,retryAt:null})
  }
  assert.deepEqual(await otherProgress(),{downstream:'LAB_CHECKED',backup:'UNVERIFIED'})
  assert.equal((await run('BACKUP',lab,base-1)).stage,'LAB_CHECKED')
  assert.equal(copies.size,0)
  assert.deepEqual(await otherProgress(),{downstream:'LAB_CHECKED',backup:'LAB_CHECKED'})
  assert.deepEqual(await status(),{downstream:'REVIEW',backup:'LAB_CHECKED'})
  assert.equal((await alerts(t)).externalInvitations,false)
  console.log('Five-target simulation passed: backup checked separately, prior owner unchanged, external invitations off')
}
// Backfill fixtures are intentionally nonempty and must never enter the empty-only name migration.
let backfilled=false
await assert.rejects(withPG(()=>assert.fail('Nonempty legacy store opened'),{beforeOutbox,beforeUsage,
  beforeNames:async(stores,admin)=>{
    await assert.rejects(verifyStores(stores),/STORE_MISMATCH/)
    await verifyJournals(admin)
    backfilled=true
  }
}),/EMPTY_SA_LAB_NAMES_REQUIRED/)
assert.equal(backfilled,true)
console.log('Upgrade passed: rollback, retry, old charges and deletion jobs backfilled, nonempty store blocked at 009')
await withPG(test)
