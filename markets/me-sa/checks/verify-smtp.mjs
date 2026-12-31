import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {startSMTPInbox} from './smtp-inbox.mjs'
import {withPG} from './isolated-pg.mjs'
import {createIdentity} from '../src/identity.mjs'
import {recordLocalBounce} from '../src/mail-attempts.mjs'
import {one,verifyStores} from '../src/data.mjs'

const address=n=>'guest'+n+'@example.invalid'
const context=(locale='en')=>({key:randomUUID(),source:'127.0.0.1',locale})
await withPG(async(stores,admin)=>{
  await verifyStores(stores)
  await stores.ops.query('update sa.switches set service=true,invitations=true')
  let relay,clock=Date.now(),captured
  const auth=createIdentity({stores,secret:randomBytes(32),now:()=>clock,mailbox:(envelope,signal)=>{
    captured=envelope.message.text.match(/\u2066(\d{6})\u2069/)[1]
    return relay.send(envelope,signal)
  }})
  const state=async id=>(await one(admin,'select outcome from sa.mail_attempts where id=$1',[id])).outcome
  const request=(n,ctx=context())=>auth.challenge(address(n),undefined,ctx)
  const login=(n,id,code)=>auth.login({email:address(n),id,code})
  const read=id=>{
    const mail=relay.take(id)
    assert.ok(mail)
    assert.equal(relay.take(id),undefined)
    return mail.message.text.match(/\u2066(\d{6})\u2069/)[1]
  }
  for(let n=1;n<=5;n++)await auth.invite(address(n))
  for(const [fault,expected,auths,recipients,data] of [
    ['hostname','UNKNOWN',0,0,0],['auth','REJECTED',1,0,0],['rcpt','REJECTED',1,1,0],
    ['data','REJECTED',1,1,1],['lost','UNKNOWN',1,1,1]
  ]){
    clock+=60000
    relay=await startSMTPInbox({fault})
    try{
      const ctx=context(),r=await request(1,ctx)
      assert.equal(await state(r.id),expected)
      assert.equal(relay.take(r.id),undefined)
      assert.ok(/^\d{6}$/.test(captured))
      await assert.rejects(login(1,r.id,captured),/INVALID/)
      assert.deepEqual(await request(1,ctx),r)
      const stats=relay.stats()
      assert.deepEqual([stats.auth,stats.rcpt,stats.data,stats.decoded],[auths,recipients,data,data])
      assert.equal(await state(r.id),expected)
      console.log('PASS',fault,expected,'no usable code or retry, DATA='+stats.data)
    }finally{await relay.close()}
  }
  clock+=86400000
  relay=await startSMTPInbox()
  try{
    const outsider=await request(6)
    assert.equal(await state(outsider.id),'SUPPRESSED')
    assert.equal(relay.stats().auth,0)
    const ctx=context('ar-SA')
    const pair=await Promise.all([request(2,ctx),request(2,ctx)])
    assert.deepEqual(pair[0],pair[1])
    const id=pair[0].id,code=read(id)
    assert.equal(await state(id),'ACCEPTED')
    assert.equal(relay.stats().decoded,1)
    assert.ok(await recordLocalBounce(stores.identity,id))
    assert.ok(!await recordLocalBounce(stores.identity,id))
    assert.equal(await state(id),'BOUNCED')
    await assert.rejects(login(2,id,code),/INVALID/)
    const single=await request(3)
    const pin=read(single.id)
    const {token}=await login(3,single.id,pin)
    assert.ok(await auth.session(token))
    await assert.rejects(login(3,single.id,pin),/INVALID/)
    await auth.logout(token,'DEVICE')
    console.log('PASS suppressed outsider, one submission for concurrent requests, local bounce revocation, one-time login')
    const spans=[],batches=[]
    const initial=process.memoryUsage().rss,started=performance.now()
    for(let batch=0;batch<5;batch++){
      clock+=60000
      const begin=performance.now()
      await Promise.all([1,2,3,4,5].map(async n=>{
        const before=performance.now()
        const r=await request(n,context(n%2?'ar-SA':'en'))
        spans.push(performance.now()-before)
        assert.equal(await state(r.id),'ACCEPTED')
        const letter=relay.take(r.id)
        assert.ok(letter?.to===address(n)&&letter.message.html.includes(n%2?'lang="ar-SA"':'lang="en"'))
      }))
      batches.push(performance.now()-begin)
    }
    const elapsed=performance.now()-started
    assert.deepEqual(relay.stats(),{auth:27,rcpt:27,data:27,decoded:27,errors:0})
    spans.sort((a,b)=>a-b)
    console.log('PASS local PG+TLS+SMTP 5 x 5',JSON.stringify({p50_ms:Math.ceil(spans[12]),p95_ms:Math.ceil(spans[23]),
      max_ms:Math.ceil(spans[24]),over_1s:spans.filter(x=>x>1000).length,max_batch_ms:Math.ceil(Math.max(...batches)),
      per_second:+(25000/elapsed).toFixed(2),node_rss_delta_MiB:+((process.memoryUsage().rss-initial)/1048576).toFixed(2)}))
  }finally{await relay.close()}
})
