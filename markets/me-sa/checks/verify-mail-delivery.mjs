// Transaction-level delivery evidence. All addresses and receipts are synthetic and remain in memory.
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {withPG} from './isolated-pg.mjs'
import {createIdentity} from '../src/identity.mjs'
import {recordLocalBounce} from '../src/mail-attempts.mjs'
import {one,verifyStores} from '../src/data.mjs'
import {expire} from '../src/operations.mjs'
const minute=60000,hour=60*minute,day=24*hour
const context=(source='192.0.2.1',key=randomUUID())=>({source,locale:'en',key})
await withPG(async(stores,admin)=>{
  await verifyStores(stores)
  const db=stores.identity,secret=randomBytes(32)
  let clock=Date.now(),replies=0,decide=async ({id})=>({id,state:'ACCEPTED'})
  const codes=new Map()
  const authFactory=()=>createIdentity({stores,now:()=>clock,secret,mailbox:async envelope=>{
    replies++
    codes.set(envelope.id,envelope.message.text.match(/\u2066(\d{6})\u2069/)[1])
    return decide(envelope)
  }})
  const auth=authFactory()
  const email='guest1@example.invalid'
  const rcpt=n=>'guest'+n+'@example.invalid'
  const send=(ctx=context(),to=email)=>auth.challenge(to,undefined,ctx)
  const redeem=(id,to=email)=>auth.login({id,email:to,code:codes.get(id)})
  const state=async id=>(await one(admin,'select outcome from sa.mail_attempts where id=$1',[id]))?.outcome
  await stores.ops.query('update sa.switches set invitations=true,service=true')
  for(let i=1;i<=5;i++)await auth.invite(rcpt(i))
  const ctx=context(),entered=Promise.withResolvers(),resume=Promise.withResolvers()
  decide=async ({id})=>{entered.resolve(id);await resume.promise;return {id,state:'ACCEPTED'}}
  const first=send(ctx)
  const id=await entered.promise
  assert.equal(await state(id),'PENDING')
  await assert.rejects(redeem(id),/INVALID/)
  const other=await authFactory().challenge(email,undefined,ctx)
  assert.equal(other.id,id)
  await assert.rejects(send({...ctx,locale:'ar-SA'}),/KEY_CONFLICT/)
  assert.equal(replies,1)
  resume.resolve()
  assert.deepEqual(await first,other)
  assert.equal(await state(id),'ACCEPTED')
  assert.ok(await recordLocalBounce(db,id))
  assert.ok(!await recordLocalBounce(db,id))
  await assert.rejects(redeem(id),/INVALID/)
  console.log('PASS committed pending row, no held transaction during relay, second service replay, late bounce and duplicate')
  clock+=minute
  for(const outcome of ['BOUNCED','REJECTED','UNKNOWN']){
    const c=context()
    decide=async ({id})=>outcome==='UNKNOWN'?{id:randomUUID(),state:'ACCEPTED'}:{id,state:outcome}
    const r=await send(c)
    assert.equal(await state(r.id),outcome)
    await assert.rejects(redeem(r.id),/INVALID/)
    const count=replies
    clock+=minute
    assert.deepEqual(await send(c),r)
    assert.equal(count,replies)
  }
  decide=async({id})=>({id,state:'ACCEPTED'})
  const current=await send()
  const issued=await Promise.all(Array.from({length:8},()=>send()))
  for(const r of issued)assert.equal(await state(r.id),'SUPPRESSED')
  await admin.query("update sa.invites set batch='LAB-02' where email_key=(select email_key from sa.challenges where id=$1)",[current.id])
  await assert.rejects(redeem(current.id),/INVALID/)
  clock+=minute
  const r=await send()
  const token=(await redeem(r.id)).token
  assert.equal((await auth.session(token)).shared,false)
  const ra=await auth.challenge(email,token,context())
  await assert.rejects(redeem(ra.id),/INVALID/)
  await auth.logout(token,'DEVICE')
  await assert.rejects(auth.reauthenticate({id:ra.id,email,code:codes.get(ra.id)},token),/INVALID/)
  console.log('PASS reject relay failure and mismatch without resend, one live challenge, invitation batch, reauth purpose and session revocation')
  clock+=day
  await expire(stores.worker,clock)
  assert.equal((await one(admin,'select count(*)::int n from sa.mail_attempts')).n,0)
  const base=clock
  for(let i=0;i<40;i++)await send(context(i%2?'192.0.2.10':'::ffff:192.0.2.10'),'nobody@example.invalid')
  await assert.rejects(send(context('::ffff:c000:20a')),/LIMIT/)
  const sample=await send(context('2001:db8::2'),rcpt(2))
  assert.equal(await state(sample.id),'ACCEPTED')
  clock=base+hour-1
  await assert.rejects(send(context('192.0.2.10')),/LIMIT/)
  clock++
  assert.equal(await state((await send(context('192.0.2.10'))).id),'ACCEPTED')
  console.log('PASS shared source 40/hour including unknown recipients, dual-stack normalization and exact window reset')
  clock+=day
  for(let n=0;n<12;n++){
    const receipt=await send(context(n%2?'192.0.2.23':'2001:db8::23'))
    assert.equal(await state(receipt.id),'ACCEPTED')
    clock+=hour
  }
  assert.equal(await state((await send()).id),'SUPPRESSED')
  assert.equal(await state((await send(context(),rcpt(2))).id),'ACCEPTED')
  console.log('PASS per-recipient daily ceiling independent of hourly cooldown and other addresses')
  clock+=day
  const start=clock,priorReplies=replies
  const timings=[]
  for(let i=0;i<12;i++){
    const t=performance.now()
    const batch=await Promise.all([1,2,3,4,5].map(n=>send(context('192.0.2.'+n),rcpt(n))))
    timings.push(performance.now()-t)
    assert.ok(batch.every(row=>codes.has(row.id)))
    clock+=minute
  }
  assert.equal(replies-priorReplies,60)
  assert.equal(await state((await send()).id),'SUPPRESSED')
  // A further unused fixture is eligible for the mail layer, but the global cap is already spent.
  const spare='quota-probe@example.invalid'
  await auth.invite(spare)
  assert.equal(await state((await send(context(),spare)).id),'SUPPRESSED')
  assert.equal(replies-priorReplies,60)
  clock=start+day-1
  assert.equal(await state((await send()).id),'SUPPRESSED')
  clock++
  assert.equal(await state((await send()).id),'ACCEPTED')
  console.log('PASS 60 reservations with 5 concurrent addresses, 24h retention and exact daily reset, max_batch_ms='+Math.max(...timings).toFixed(2))
  clock+=day
  const expiredCtx=context()
  let delayed
  decide=async ({id})=>{
    delayed=id
    clock+=10000
    await stores.worker.query('select sa.purge_mail_attempts($1)',[clock])
    return {id,state:'ACCEPTED'}
  }
  const delayedResult=await send(expiredCtx)
  assert.equal(await state(delayed),'UNKNOWN')
  await assert.rejects(redeem(delayed),/INVALID/)
  assert.deepEqual(await send(expiredCtx),delayedResult)
  await expire(stores.worker,clock+day)
  assert.equal(await state(delayed),undefined)
  console.log('PASS stale pending becomes unknown, late acceptance cannot revive code, purge removes mail evidence')
},{beforeMail:async(stores,admin,sql)=>{
  await assert.rejects(verifyStores(stores),/STORE_MISMATCH/)
  const c=await admin.connect()
  try{
    const occupied=sql.replace('begin;', "begin; insert into sa.invites(email_key,batch,expires) values('dummy','LAB-01',1);")
    await assert.rejects(c.query(occupied),/EMPTY_SA_LAB_MAIL_REQUIRED/)
    await c.query('rollback')
    const interrupted=sql.replace(/commit;\s*$/,()=>"do $$ begin raise exception 'MAIL_INTERRUPT'; end $$;")
    assert.notEqual(interrupted,sql)
    await assert.rejects(c.query(interrupted),/MAIL_INTERRUPT/)
    await c.query('rollback')
    assert.equal((await one(c,"select to_regclass('sa.mail_attempts') as ready")).ready,null)
    await assert.rejects(verifyStores(stores),/STORE_MISMATCH/)
    console.log('PASS missing mail migration, non-empty schema and interrupted migration fail closed')
  }finally{c.release()}
}})
