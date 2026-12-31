import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {withPG} from './isolated-pg.mjs'
import {createIdentity} from '../src/identity.mjs'
import {verifyStores,one} from '../src/data.mjs'

await withPG(async(stores,admin)=>{
  await verifyStores(stores)
  await stores.ops.query('update sa.switches set service=true,invitations=true')
  const codes=new Map()
  let email='logout@example.invalid'
  let time=Date.now()
  const auth=createIdentity({stores,secret:randomBytes(32),now:()=>time,deliver:(address,code)=>codes.set(address,code)})
  await auth.invite(email)
  async function challenge(token){
    time+=61000
    const {id}=await auth.challenge(email,token)
    return {id,email,code:codes.get(email)}
  }
  const login=async()=>(await auth.login(await challenge())).token
  const recheck=async token=>auth.reauthenticate(await challenge(token),token)
  const a=await login(),b=await login()
  const first=await recheck(a)
  const pending=await challenge()
  const operation=randomUUID()
  await auth.logout(first.token,'ALL_MARKET_DEVICES',first.reauth,operation)
  assert.equal(await auth.session(b),null)
  await assert.rejects(auth.login(pending),/INVALID/,'An unused code issued before all-device logout must not restore a session')
  console.log('PASS old email challenge cannot restore a session after all-device logout')
  await assert.rejects(auth.refresh(b),/AUTH/)
  await assert.rejects(auth.logout(first.token,'ALL_MARKET_DEVICES',first.reauth,operation),/AUTH/)
  const current=await recheck(await login())
  await assert.rejects(auth.logout(current.token,'ALL_MARKET_DEVICES',current.reauth,operation.toUpperCase()),/KEY_CONFLICT/)
  await assert.rejects(auth.logout(current.token,'DEVICE',null,operation),/KEY_CONFLICT/)
  await assert.rejects(auth.logout(current.token,'ALL_MARKET_DEVICES',first.reauth),/REAUTH/)
  const other=await login(),waiting=await challenge()
  await auth.logout(other,'DEVICE')
  assert.equal(await auth.session(other),null)
  await assert.rejects(auth.refresh(other),/AUTH/)
  const third=await auth.login(waiting)
  assert.equal((await auth.devices(current.token)).length,2)
  assert.equal((await auth.session(third.token)).session_version,1)
  assert.equal((await one(admin,'select session_version from sa.members')).session_version,1)
  console.log('PASS stale retry cannot log out a new session; DEVICE preserves the other family and pending login')
  const all='ALL_MARKET_DEVICES',timings=[]
  for(let i=0;i<15;i++){
    email='race'+i+'@example.invalid'
    await auth.invite(email)
    const left=await login(),right=await login(),actor=await recheck(left)
    const ticket=await challenge()
    const owner=(await auth.session(actor.token)).owner
    const marker=randomUUID()
    const calls=[
      ()=>auth.logout(actor.token,all,actor.reauth,marker),
      ()=>auth.refresh(right),
      ()=>auth.login(ticket)
    ]
    const order=[i%3,(i+1)%3,(i+2)%3]
    const start=performance.now()
    const results=await Promise.allSettled(order.map(n=>calls[n]()))
    timings.push(performance.now()-start)
    const [logout,renewal,entry]=[0,1,2].map(n=>results[order.indexOf(n)])
    if(logout.status!=='fulfilled')throw logout.reason
    assert.equal(logout.value.scope,all)
    for(const [result,error] of [[renewal,'AUTH'],[entry,'INVALID']]){
      if(result.status==='fulfilled')assert.ok(!await auth.session(result.value.token))
      else assert.equal(result.reason.message,error)
    }
    assert.equal((await one(admin,'select count(*)::int n from sa.sessions where owner=$1 and not revoked',[owner])).n,0)
    await assert.rejects(auth.login(ticket),/INVALID/)
    const returned=await recheck(await login())
    await assert.rejects(auth.logout(returned.token,all,returned.reauth,marker),/KEY_CONFLICT/)
    const s=await auth.session(returned.token)
    assert.ok(s.owner===owner&&s.session_version===1)
    assert.equal((await auth.devices(returned.token)).length,1)
    await auth.logout(returned.token,'DEVICE')
  }
  // A different email can use the same request ID in this market.
  email='independent@example.invalid'
  await auth.invite(email)
  const independent=await recheck(await login())
  await auth.logout(independent.token,all,independent.reauth,operation)
  assert.equal((await one(admin,'select count(*)::int n from sa.sessions where not revoked')).n,2)
  const raced=await Promise.allSettled([auth.refresh(third.token),auth.refresh(third.token)])
  assert.equal(raced.filter(r=>r.status==='fulfilled').length,1)
  assert.equal(raced.find(r=>r.status==='rejected').reason.message,'AUTH')
  timings.sort((a,b)=>a-b)
  console.log('PASS 15 races of refresh, pending login and all-device logout; independent email, replay, single successor')
  console.log('MEASURE n=15 concurrent_group_ms median='+timings[7].toFixed(2)+' max='+timings.at(-1).toFixed(2))
  email='same-account@example.invalid'
  await auth.invite(email)
  const phone=await login(),desktop=await login()
  await auth.lock(phone)
  const unlock=await challenge(phone)
  const wrong={...unlock,code:unlock.code==='000000'?'000001':'000000'}
  await assert.rejects(auth.reauthenticate(unlock,desktop),/INVALID/)
  await assert.rejects(auth.unlock(wrong,desktop),/INVALID/)
  const usage=()=>one(admin,'select consumed,attempts from sa.challenges where id=$1',[unlock.id])
  assert.deepEqual(await usage(),{consumed:false,attempts:0})
  await assert.rejects(auth.unlock(wrong,phone),/INVALID/)
  assert.deepEqual(await usage(),{consumed:false,attempts:1})
  const restored=await auth.unlock(unlock,phone)
  assert.deepEqual(await usage(),{consumed:true,attempts:1})
  assert.ok(await auth.session(restored.token))
  assert.ok(await auth.session(desktop))
  await assert.rejects(auth.unlock(unlock,phone),/INVALID/)
  console.log('PASS one account on two devices, only the requesting family can spend attempts and unlock once')
})
