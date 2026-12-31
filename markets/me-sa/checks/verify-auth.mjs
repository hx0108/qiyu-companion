import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import { createIdentity } from '../src/identity.mjs'
import { one } from '../src/data.mjs'

export async function verifyIdentity(stores) {
  let clock=Date.now()
  const now=()=>clock, advance=n=>{clock+=n}
  const {identity:db,ops}=stores
  const email='alpha@example.invalid'
  const codes=new Map()
  const auth=createIdentity({stores,now,secret:randomBytes(32),deliver:(to,code)=>codes.set(to,code)})
  await assert.rejects(auth.invite(email),/CLOSED/)
  await ops.query('update sa.switches set invitations=true,service=true')
  await assert.rejects(auth.invite('not-a-test@example.com'),/SYNTHETIC_ONLY/)
  await auth.invite(email)
  const unknown=await auth.challenge('nobody@example.invalid')
  assert.equal(codes.size,0)
  const {id}=await auth.challenge(email)
  assert.deepEqual(Object.keys(unknown),['id','expires'])
  assert.equal(codes.size,1)
  await assert.rejects(auth.login({email,id,code:codes.get(email),legacy_refresh_token:'fixture'}),/INVALID/)
  const incorrect=codes.get(email)==='111111'?'222222':'111111'
  for(let i=0;i<5;i++)await assert.rejects(auth.login({email,id,code:incorrect}),/INVALID/)
  await assert.rejects(auth.login({email,id,code:codes.get(email)}),/INVALID/)
  advance(61000)
  const prior=await auth.challenge(email)
  const previous=codes.get(email)
  codes.clear()
  advance(59999)
  const limited=await auth.challenge(email)
  assert.equal(codes.size,0)
  assert.ok(limited.id!==prior.id)
  advance(1)
  const issued=await Promise.all([auth.challenge(email),auth.challenge(email)])
  const live=await one(db,'select id,attempts from sa.challenges where not consumed and purpose=$1',['LOGIN'])
  assert.ok(issued.some(x=>x.id===live.id)&&codes.has(email))
  const expired=issued.find(x=>x.id===live.id)
  assert.equal((await one(db,'select count(*)::int as n from sa.challenges where not consumed')).n,1)
  await assert.rejects(auth.login({email,id:prior.id,code:previous}),/INVALID/)
  for(const malformed of ['\u200f','\n','0']){
    await assert.rejects(auth.login({email,id:expired.id,code:codes.get(email)+malformed}),/INVALID/)
  }
  advance(600000)
  await assert.rejects(auth.login({email,id:expired.id,code:codes.get(email)}),/INVALID/)
  console.log('Code handling passed: 59999/60000 ms, concurrent resends, prior challenge, hidden characters, ten-minute expiry')
  const issue=async (to=email,shared=false)=>{
    advance(61001)
    const {id}=await auth.challenge(to)
    const code=codes.get(to).replace(/\d/g,c=>'٠١٢٣٤٥٦٧٨٩'[Number(c)])
    const req={email:to,id,code,shared}
    const attempts=await Promise.allSettled([auth.login(req),auth.login(req)])
    assert.equal(attempts.filter(r=>r.status==='fulfilled').length,1)
    return attempts.find(r=>r.status==='fulfilled').value
  }
  const first=await issue()
  const second=await issue(email,true)
  const actor=await auth.session(first.token)
  const devices=await auth.devices(first.token)
  assert.equal(devices.length,2)
  assert.ok(devices.some(x=>x.current && !x.shared))
  assert.ok(!JSON.stringify(devices).includes(actor.family))
  assert.equal(actor.owner,(await auth.session(second.token)).owner)
  assert.equal(await auth.session('cn-legacy-'+randomUUID()),null)
  await auth.logout(first.token,'DEVICE')
  assert.equal(await auth.session(first.token),null)
  assert.ok(await auth.session(second.token))
  await auth.lock(second.token)
  assert.equal(await auth.session(second.token),null)
  await assert.rejects(auth.refresh(second.token),/AUTH/)
  await assert.rejects(auth.logout(second.token,'ALL_MARKET_DEVICES'),/REAUTH/)
  const reauth=async token=>{
    const {id}=await auth.challenge(email,token)
    return auth.reauthenticate({email,id,code:codes.get(email)},token)
  }
  const active=await reauth(second.token)
  assert.equal(await auth.session(second.token),null)
  const third=await issue()
  await auth.logout(active.token,'ALL_MARKET_DEVICES',active.reauth)
  assert.equal(await auth.session(third.token),null)
  const next=await issue()
  const before=await auth.session(next.token)
  const refreshes=await Promise.allSettled([auth.refresh(next.token),auth.refresh(next.token)])
  assert.equal(refreshes.filter(r=>r.status==='fulfilled').length,1)
  const last=refreshes.find(r=>r.status==='fulfilled').value
  assert.equal(await auth.session(next.token),null)
  assert.equal((await auth.session(last.token)).owner,actor.owner)
  const rotated=await auth.session(last.token)
  assert.ok(rotated.family===before.family && rotated.digest!==before.digest)
  assert.equal(rotated.display_epoch,before.display_epoch,'automatic rotation preserves the current open chat')
  assert.equal(rotated.absolute_end,before.absolute_end)
  assert.equal(rotated.authenticated,before.authenticated)
  clock=Number(rotated.expires)
  assert.equal(await auth.session(last.token),null)
  const nearEnd=await auth.refresh(last.token)
  clock=Number(rotated.absolute_end)-1
  const edge=await auth.refresh(nearEnd.token)
  assert.equal((await auth.session(edge.token)).expires,before.absolute_end)
  advance(1)
  assert.equal(await auth.session(edge.token),null)
  await assert.rejects(auth.refresh(edge.token),/AUTH/)
  const fresh=await issue()
  assert.ok((await auth.session(fresh.token)).family!==before.family)
  assert.equal((await one(db,'select count(*)::int as n from sa.members')).n,1)
  await auth.invite('beta@example.invalid')
  const other=await issue('beta@example.invalid')
  assert.notEqual((await auth.session(other.token)).owner,actor.owner)
  console.log('Identity passed: invitations, generic challenge, OTP attempts/expiry/replay, dual devices, lock, reauth, refresh, revocation')
  return {auth,now,advance,issue,reauth,token:fresh.token,other:other.token,email}
}
