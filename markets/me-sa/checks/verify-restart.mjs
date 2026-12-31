// Disposable PG16 only. Two separate authenticated sessions simulate two duty holders.
import {randomUUID,randomBytes,createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import {withPG} from './isolated-pg.mjs'
import {operate} from '../src/operations.mjs'
import {verifyStores,one} from '../src/data.mjs'
import {createIdentity} from '../src/identity.mjs'
import {createService} from '../src/service.mjs'
import {decision} from '../src/consent.mjs'
import {syntheticAgeSource} from '../src/age.mjs'

await withPG(async(stores,admin,_dump,reviewers)=>{
  await verifyStores(stores)
  const {ops,worker}=stores
  const operations=operate(ops)
  const flags=()=>one(ops,'select service,invitations from sa.switches')
  const stopped={service:false,invitations:false}
  const opened={service:true,invitations:false}
  await ops.query('update sa.switches set service=true,invitations=true')
  const email='return@example.invalid',codes=new Map()
  const auth=createIdentity({stores,now:Date.now,secret:randomBytes(32),deliver:(to,code)=>codes.set(to,code)})
  await auth.invite(email)
  const challenge=await auth.challenge(email)
  const {token}=await auth.login({email,id:challenge.id,code:codes.get(email)})
  let providerCalls=0,onGenerate
  const engine=createService({stores,auth,now:Date.now,ageSource:syntheticAgeSource(),generate:async()=>{
    providerCalls++
    if(onGenerate)await onGenerate()
    return {text:'Synthetic reply.',inputTokens:12}
  }})
  const act=(action,body)=>engine.write(token,action,body,randomUUID())
  await act('age',{assertion:'fixture-adult'})
  await act('consent',decision('SERVICE',true,0))
  await act('character',{template:'leen'})
  const {id:thread}=await act('thread',{mode:'NO_MEMORY'})
  const send=()=>engine.send(token,{id:randomUUID(),thread,text:'I had a long day.'})
  const t=performance.now()
  assert.deepEqual(await operate(ops,()=>0).halt(),stopped)
  const haltMs=performance.now()-t
  await assert.rejects(ops.query('update sa.switches set service=true'),/HALTED/)
  await assert.rejects(ops.query('update sa.switches set service=true,invitations=true,updated=0'),/HALTED/)
  await assert.rejects(admin.query('update sa.switches set service=true,invitations=true'),/HALTED/)
  await assert.rejects(send(),/ELIGIBILITY/)
  assert.equal(providerCalls,0)
  const guest=await engine.anonymous('UNSAFE_MAIL')
  assert.equal((await engine.guestStatus(guest.credential)).state,'OPEN')
  console.log('PASS one operator halt even at client clock zero, no direct reset, no dispatch, help still available')
  let {safety,release}=reviewers
  const {restartReview,manifestDigest}=await import('../src/restart.mjs')
  const run=pool=>restartReview(pool)
  const evidence=Object.fromEntries(['release','rollback','rootCause','policy','ledger','backup','receipts','isolation','onCall','observation']
    .map(k=>[k,createHash('sha256').update('synthetic-'+k).digest('hex')]))
  const digest=manifestDigest(evidence)
  const order=()=>run(ops).request('INCIDENT',evidence)
  const pulse=id=>run(worker).report(id,evidence)
  const vote=(db,id,decision='APPROVE',proof=evidence)=>run(db).decide(id,proof,decision)
  const checkState=async(id,expected)=>assert.equal((await run(ops).inspect(id)).state,expected)
  const blocked={code:'42501'}
  const id=await order()
  for(const pool of [ops,stores.identity,stores.app,worker]){
    await assert.rejects(vote(pool,id),blocked)
    await assert.rejects(pool.query('select * from sa.restart_leases'),blocked)
    await assert.rejects(pool.query('delete from sa.restart_cases'),blocked)
    if(pool!==ops)await assert.rejects(run(pool).request('INCIDENT',evidence),blocked)
    if(pool!==worker)await assert.rejects(run(pool).report(id,evidence),blocked)
  }
  for(const reviewer of [safety,release]){
    for(const sql of ['select body from sa.turns','select * from sa.tickets','select * from sa.restart_cases',
      'update sa.switches set service=true','select * from sa.members','update sa.restart_leases set expires_at=now()']){
      await assert.rejects(reviewer.query(sql),blocked)
    }
    await assert.rejects(run(reviewer).report(id,evidence),blocked)
    await assert.rejects(run(reviewer).request('INCIDENT',evidence),blocked)
    const view=await run(reviewer).inspect(id)
    assert.deepEqual(Object.keys(view).sort(),['digest','expires_at','first_role','id','reason','state'])
    assert.equal(view.digest,digest)
  }
  await assert.rejects(order(),/PENDING/)
  await assert.rejects(vote(safety,id,'APPROVE',{...evidence,approvedBy:'release'}),/MANIFEST/)
  await assert.rejects(vote(safety,id,'APPROVE',{...evidence,release:evidence.ledger}),/MISMATCH/)
  await assert.rejects(vote(safety,id),/MONITOR/)
  await pulse(id)
  assert.deepEqual(await Promise.all([vote(safety,id),vote(safety,id)]),['WAITING','WAITING'])
  await assert.rejects(vote(safety,id,'REJECT'),/ALREADY_REVIEWED/)
  assert.deepEqual(await flags(),stopped)
  assert.equal(await vote(release,id,'REJECT'),'REJECTED')
  await assert.rejects(vote(release,id),/CLOSED/)
  console.log('PASS least privilege, evidence binding, independent heartbeat, concurrent duplicate, veto')

  const ready=async()=>{const key=await order();await pulse(key);return key}
  const old=await ready()
  assert.equal(await vote(release,old),'WAITING')
  await operations.halt()
  await checkState(old,'VOID')
  await assert.rejects(vote(safety,old),/CLOSED/)
  const late=await ready()
  await admin.query("update sa.restart_cases set created_at=created_at-interval '11 minutes',expires_at=expires_at-interval '11 minutes' where id=$1",[late])
  assert.equal(await vote(safety,late),'EXPIRED')
  const stale=await ready()
  await vote(safety,stale)
  await admin.query("update sa.restart_cases set pulse_at=clock_timestamp()-interval '31 seconds' where id=$1",[stale])
  await assert.rejects(vote(release,stale),/MONITOR/)
  await admin.query("update sa.restart_cases set pulse_at=clock_timestamp()+interval '1 day' where id=$1",[stale])
  await assert.rejects(vote(release,stale),/MONITOR/)
  await pulse(stale)
  await admin.query('alter role sa_safety_review nologin')
  assert.equal(await vote(release,stale),'VOID')
  await admin.query('alter role sa_safety_review login')
  const changed=await ready()
  await vote(safety,changed)
  await assert.rejects(admin.query("update sa.restart_leases set subject=(select subject from sa.restart_leases where role_name='sa_release_review') where role_name='sa_safety_review'"),{code:'23505'})
  const previousSafety=await safety.connect()
  safety=await reviewers.replace('safety')
  try{await assert.rejects(run(previousSafety).inspect(changed),/REVIEW_ACCESS/)}
  finally{previousSafety.release()}
  assert.equal(await vote(release,changed),'VOID')
  const expired=await ready()
  await admin.query("update sa.restart_leases set expires_at=clock_timestamp() where role_name='sa_release_review'")
  await assert.rejects(vote(release,expired),/REVIEW_ACCESS/)
  release=await reviewers.replace('release')
  await operations.halt()
  assert.deepEqual(await flags(),stopped)
  console.log('PASS new halt, expired order, stale/future pulse, staff departure, same identity, reassignment, expired session')

  const valid=await ready()
  await vote(safety,valid)
  const safetyTicket=await act('complaint',{category:'SAFETY_REVIEW'})
  await assert.rejects(vote(release,valid),/UNRESOLVED/)
  await operations.transition(safetyTicket.id,'ACKNOWLEDGED')
  await assert.rejects(vote(release,valid),/UNRESOLVED/)
  await operations.transition(safetyTicket.id,'CLOSED')
  await pulse(valid)
  const before=performance.now()
  assert.equal(await vote(release,valid),'RESUMED')
  const finalVoteMs=performance.now()-before
  await assert.rejects(vote(release,valid),/CLOSED/)
  await assert.rejects(order(),/NOT_HALTED/)
  assert.deepEqual(await flags(),opened)
  await assert.rejects(auth.invite('more@example.invalid'),/CLOSED/)
  await assert.rejects(ops.query('update sa.switches set invitations=true'),/HALTED/)
  const audit=(await operations.audit()).filter(x=>x.ticket===valid).reverse()
  assert.deepEqual(audit.map(x=>x.event),['RESTART_REQUEST','RESTART_APPROVE','RESTART_APPROVE','RESTART_RESUMED'])
  assert.deepEqual(audit.map(x=>x.actor),['sa_ops','sa_safety_review','sa_release_review','sa_release_review'])
  assert.equal((await send()).state,'COMMITTED')
  assert.equal(providerCalls,1)
  console.log('PASS safety backlog rechecked, two principals, existing member only, closed invitations, immutable audit')

  let waiting
  onGenerate=async()=>{
    await operations.halt()
    waiting=await ready()
    await assert.rejects(vote(release,waiting),/UNRESOLVED/)
  }
  assert.equal((await send()).state,'CANCELLED')
  onGenerate=null
  await assert.rejects(vote(release,waiting),/UNRESOLVED/)
  const {attempt}=await one(admin,"select attempt from sa.usage_journal where delivery='CANCELLED'")
  assert.equal((await one(worker,'select sa.match_usage($1,$2,12) state',[attempt,randomUUID()])).state,'LAB_MATCHED')
  await pulse(waiting)
  assert.deepEqual((await Promise.all([vote(safety,waiting),vote(release,waiting)])).sort(),['RESUMED','WAITING'])
  assert.deepEqual(await flags(),opened)
  assert.equal((await operations.audit()).filter(x=>x.ticket===waiting&&x.event==='RESTART_RESUMED').length,1)
  assert.equal((await engine.state(token)).turns.length,1)
  console.log('PASS halt during generation, unconfirmed costs block, matched receipt, concurrent approvals resume once')
  await operations.halt()
  const raced=await ready()
  await vote(safety,raced)
  const attempts=await Promise.allSettled([operations.halt(),vote(release,raced)])
  assert.equal(attempts[0].status,'fulfilled')
  if(attempts[1].status==='rejected')assert.match(attempts[1].reason.message,/CLOSED/)
  else assert.equal(attempts[1].value,'RESUMED')
  assert.deepEqual(await flags(),stopped)
  console.log('PASS emergency halt wins concurrent final approval')
  const pending=await ready()
  await vote(safety,pending)
  await act('erase',await engine.previewErase(token,'thread',thread))
  assert.equal((await operations.dashboard()).erasePending,5)
  await assert.rejects(vote(release,pending),/UNRESOLVED/)
  assert.deepEqual(await flags(),stopped)
  console.log('PASS deletion during halt, five pending obligations prevent recovery')
  await admin.query('grant execute on function sa.restart_decide(uuid,text,text) to sa_ops')
  await assert.rejects(verifyStores(stores),/STORE_MISMATCH/)
  await admin.query('revoke execute on function sa.restart_decide(uuid,text,text) from sa_ops')
  await verifyStores(stores)
  console.log('PASS service refuses an unexpected application approval grant')
  console.log(JSON.stringify({haltMs:+haltMs.toFixed(2),finalVoteMs:+finalVoteMs.toFixed(2),providerCalls}))
},{reviewers:true,beforeRestart:async(stores,admin,sql)=>{
  await assert.rejects(verifyStores(stores),/STORE_MISMATCH/)
  const c=await admin.connect()
  try{
    const interrupted=sql.replace(/commit;\s*$/,()=>"do $$ begin raise exception 'RESTART_INTERRUPT'; end $$;")
    assert.notEqual(interrupted,sql)
    await assert.rejects(c.query(interrupted),/RESTART_INTERRUPT/)
    await c.query('rollback')
    await assert.rejects(c.query(sql.replace('begin;','begin; insert into sa.accounts(owner) values(gen_random_uuid());')),/EMPTY_SA_LAB_RESTART_REQUIRED/)
    await c.query('rollback')
    await assert.rejects(verifyStores(stores),/STORE_MISMATCH/)
    assert.equal((await one(c,"select to_regclass('sa.restart_cases') a")).a,null)
    assert.equal((await one(c,"select to_regrole('sa_release_review') b")).b,null)
    console.log('PASS missing migration, rollback, nonempty store, no residual grants')
  }finally{c.release()}
}})
