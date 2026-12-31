// Local, synthetic accounts. Only counts, never capabilities, in test output.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {withPG} from './isolated-pg.mjs'
import {one,verifyStores} from '../src/data.mjs'
import {cleanup} from '../src/operations.mjs'
import {startLab} from '../src/lab.mjs'

await withPG(async(stores,admin)=>{
  await verifyStores(stores)
  const {origin,close}=await startLab(stores)
  try{
    const url=origin+'/me/v1',email='guest4@example.invalid'
    const {csrf}=await (await fetch(url+'/bootstrap')).json()
    const headers={Origin:origin,'Content-Type':'application/json','X-CSRF-Token':csrf}
    const post=async(path,body,status,auth=false,key=randomUUID())=>{
      const res=await fetch(url+path,{method:'POST',headers:{...headers,'Idempotency-Key':key,...(auth?binding:{})},body:JSON.stringify(body)})
      assert.equal(res.status,status,path)
      assert.equal(res.headers.get('cache-control'),'no-store')
      const payload=await res.json()
      if(payload.display){
        binding.Cookie=res.headers.get('set-cookie').split(';')[0]
        binding['X-SA-Display']=payload.display
      }
      return payload
    }
    const binding={}
    const login=async reauth=>{
      const {id,labCode}=await post('/auth/email-challenges',{email,reauth},200,reauth)
      return post(reauth?'/auth/reauth':'/auth/email-sessions',{email,id,code:labCode},201,reauth)
    }
    await login(false)
    const {reauth}=await login(true)
    const preview=locale=>post('/account-deletion-challenges',{locale,reauth},200,true)
    const accept=(body,status,key)=>post('/account-deletions',body,status,true,key)
    const en=await preview('en')
    assert.ok(en.notice)
    const latest=await preview('ar-SA')
    const body={...latest,confirmed:true}
    await accept({...en,confirmed:true},422)
    await accept({...body,locale:'en'},422)
    await accept({...body,notice:'previous'},422)
    await accept({...body,confirmed:false},422)
    await accept({...body,epoch:body.epoch+1},409)
    assert.equal((await one(admin,'select count(*)::int n from sa.receipts')).n,0)
    const request=randomUUID()
    const accepted=await accept(body,202,request)
    assert.equal(accepted.stage,'ACCEPTED')
    assert.ok(accepted.deadline>Date.now())
    assert.equal(accepted.downstream,'UNVERIFIED')
    assert.equal(accepted.backup,'UNVERIFIED')
    await accept(body,401,request)
    await accept(body,401,randomUUID())
    const row=await one(admin,'select digest,submission_digest from sa.receipts')
    assert.ok(row.digest!==accepted.credential&&row.submission_digest.length===64&&row.submission_digest!==request)
    assert.equal((await one(admin,"select count(*)::int n from sa.erase_outbox where scope='account'")).n,5)
    assert.equal((await one(admin,'select count(*)::int n from sa.sessions where not revoked')).n,0)
    console.log('PASS language, text revision, stale preview, explicit confirmation, single 202, same and different key replay')
    const receipt='/rights/receipt-lookup'
    for(const invalid of [{credential:accepted.id},{credential:accepted.credential,id:accepted.id},{credential:'a'.repeat(43)},{}]){
      assert.deepEqual(await post(receipt,invalid,403),{code:'RECEIPT'})
    }
    const enter=async credential=>{
      const res=await fetch(url+receipt,{method:'POST',headers:{...headers,'Idempotency-Key':randomUUID()},body:JSON.stringify({credential})})
      return {status:res.status,...await res.json()}
    }
    const raced=await Promise.all([enter(accepted.credential),enter(accepted.credential)])
    assert.deepEqual(raced.map(x=>x.status).sort(),[200,403])
    const next=raced.find(x=>x.status===200)
    assert.deepEqual(Object.keys(next).sort(),['backup','credential','deadline','downstream','stage','status','support'])
    assert.equal(next.deadline,accepted.deadline)
    assert.ok(next.credential!==accepted.credential)
    assert.equal(await cleanup(stores.worker,Date.now()),true)
    const current=await post(receipt,{credential:next.credential},200)
    assert.equal(current.stage,'LOCAL_ERASED')
    assert.equal(current.backup,'UNVERIFIED')
    assert.equal(current.support,'RECEIPT_LOST')
    assert.equal(current.deadline,accepted.deadline)
    for(const pool of [stores.identity,stores.app,stores.ops]){
      await assert.rejects(pool.query('select * from sa.receipts'),{code:'42501'})
      await assert.rejects(pool.query('select * from sa.rights_limits'),{code:'42501'})
    }
    console.log('PASS task ID and malformed requests denied, one exchange under concurrency, fixed deadline, isolated evidence after cleanup')
    const attempts=await Promise.all(Array.from({length:28},()=>enter('x'.repeat(43))))
    assert.equal(attempts.filter(r=>r.status===403).length,23)
    assert.equal(attempts.filter(r=>r.status===429).length,5)
    await post(receipt,{credential:current.credential},429)
    const ticket=await post('/rights/requests',{category:'RECEIPT_LOST'},202)
    await post('/rights/requests',{category:'RECEIPT_LOST',email},422)
    const status=await post('/rights/requests/status',{credential:ticket.credential},200)
    assert.equal(status.state,'OPEN')
    await post('/rights/requests/status',{credential:ticket.credential},403)
    await post('/rights/requests/status',{credential:current.credential},403)
    assert.equal((await one(admin,'select count(*)::int n from sa.members')).n,0)
    await admin.query("update sa.rights_limits set stamps=array[clock_timestamp()-interval '60 seconds'] where bucket='RECEIPT'")
    const after=await post(receipt,{credential:current.credential},200)
    await post(receipt,{credential:status.credential},403)
    assert.ok(after.credential!==current.credential)
    await admin.query('update sa.receipts set deadline=created')
    await post(receipt,{credential:after.credential},403)
    console.log('PASS 30 per rolling minute, refused checks preserve code, separate support quota, no login or automatic recovery')
  }finally{await close()}
},{beforeReceipt:async(stores,admin,sql)=>{
  await assert.rejects(verifyStores(stores),/STORE_MISMATCH/)
  const c=await admin.connect()
  try{
    const stop=sql.replace(/commit;\s*$/,()=>"do $$ begin raise exception 'RECEIPT_INTERRUPT'; end $$;")
    assert.notEqual(stop,sql)
    await assert.rejects(c.query(stop),/RECEIPT_INTERRUPT/)
    await c.query('rollback')
    await assert.rejects(c.query(sql.replace('begin;','begin; insert into sa.accounts(owner) values(gen_random_uuid());')),/EMPTY_SA_LAB_RECEIPT_REQUIRED/)
    await c.query('rollback')
    assert.equal((await one(c,"select to_regclass('sa.rights_limits') a")).a,null)
    await assert.rejects(verifyStores(stores),/STORE_MISMATCH/)
    console.log('PASS receipt migration required, interrupted and nonempty initialization rejected')
  }finally{c.release()}
}})
