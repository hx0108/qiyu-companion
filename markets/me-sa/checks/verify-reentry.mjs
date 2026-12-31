// Synthetic identities, no credentials or external services.
import assert from 'node:assert/strict'
import {randomUUID,randomBytes} from 'node:crypto'
import {withPG} from './isolated-pg.mjs'
import {createIdentity} from '../src/identity.mjs'
import {createService} from '../src/service.mjs'
import {verifyStores} from '../src/data.mjs'
import {syntheticAgeSource} from '../src/age.mjs'
import {decision} from '../src/consent.mjs'

await withPG(async(stores,admin)=>{
  await verifyStores(stores)
  await assert.rejects(stores.ops.query("select sa.verification_floor('fixture')"),{code:'42501'})
  await assert.rejects(stores.app.query('select sa.credential_floor(gen_random_uuid())'),{code:'42501'})
  await stores.ops.query('update sa.switches set service=true,invitations=true')
  let time=Date.now(),code,last
  const now=()=>time
  const auth=createIdentity({stores,now,secret:randomBytes(32),deliver:(_,x)=>{code=x}})
  const engine=createService({stores,auth,now,ageSource:syntheticAgeSource(),generate:async p=>{
    last=p
    return {text:'I hear you.',inputTokens:26}
  }})
  const email='reentry@example.invalid'
  await auth.invite(email)
  const challenge=async token=>{
    const {id}=await auth.challenge(email,token)
    return {id,code,email}
  }
  const signIn=async token=>token?auth.reauthenticate(await challenge(token),token):auth.login(await challenge())
  let {token}=await signIn()
  const act=(key,b,id=randomUUID(),t=token)=>engine.write(t,key,b,id)
  const grant=(on,n,id,t)=>act('consent',decision('SERVICE',on,n,'en'),id,t)
  await act('age',{assertion:'fixture-adult'})
  await grant(true,0)
  await act('consent',decision('MEMORY',true,0))
  await act('character',{template:'leen'})
  const {id:thread}=await act('thread',{mode:'MANUAL'})
  const send=(text='I had a long day.',t=token,extra={})=>engine.send(t,{id:randomUUID(),thread,text,...extra})
  for(const [dimension,value,text] of [['REPLY_LENGTH','SHORT','I prefer short replies.'],['QUESTION_FREQUENCY','FEWER','I prefer fewer questions.']]){
    const msg=await send(text)
    const item=await act('candidate',{source:msg.id,dimension,value})
    await act('confirm',{id:item.id,version:item.version})
  }
  await send()
  assert.equal(last.preferences.length,2)
  const temp=await act('temporary',{thread,dimension:'REPLY_LENGTH',value:'DETAILED',confirmed:true,zone:'Asia/Riyadh'})
  time+=61000
  const second=(await signIn()).token
  const prior=await signIn(token)
  token=prior.token
  await auth.setShared(token,true)
  time+=61000
  const oldChallenge=await challenge(token)
  const staleLogin=await challenge()
  const revokeKey=randomUUID()
  await grant(false,1,revokeKey)
  await assert.rejects(auth.setShared(token,false,prior.reauth),/REAUTH/)
  await assert.rejects(auth.logout(token,'ALL_MARKET_DEVICES',prior.reauth),/REAUTH/)
  await assert.rejects(engine.createExport(token,prior.reauth),/REAUTH/)
  await assert.rejects(engine.previewClose(token,prior.reauth,'en'),/REAUTH/)
  assert.equal((await auth.session(token)).shared,true)
  await assert.rejects(grant(true,2),/REAUTH/)
  await assert.rejects(grant(true,2,randomUUID(),second),/REAUTH/)
  await assert.rejects(auth.reauthenticate(oldChallenge,token),/INVALID/)
  await assert.rejects(auth.login(staleLogin),/INVALID/)
  token=(await auth.refresh(token)).token
  await assert.rejects(grant(true,2),/REAUTH/)
  assert.equal((await engine.state(token)).consent,false)
  assert.equal((await engine.state(token)).memory,false)
  await assert.rejects(send(),/ELIGIBILITY/)
  await act('complaint',{category:'PRIVACY'})
  console.log('PASS prior verification, pending codes, second device and cookie renewal cannot restore consent. Rights still work')
  time+=61000
  const authenticated=await signIn(token)
  token=authenticated.token
  const withdrawn=await engine.state(token)
  assert.equal(withdrawn.canReagree,true)
  assert.equal('credential_floor' in withdrawn||'service_floor' in withdrawn,false)
  assert.equal(withdrawn.consent,false)
  assert.equal(withdrawn.choices.MEMORY.reason,'SERVICE_WITHDRAWAL')
  assert.equal(withdrawn.choices.MEMORY.allowed,false)
  await assert.rejects(send(),/ELIGIBILITY/)
  const proof=await engine.createExport(token,authenticated.reauth)
  const packet=await engine.download(token,proof)
  assert.ok(packet.consents.some(c=>c.reason==='SERVICE_WITHDRAWAL'&&c.purpose==='MEMORY'))
  assert.ok(packet.preferences.every(x=>x.state==='PAUSED'))
  const id=randomUUID()
  const replies=await Promise.all([grant(true,2,id),grant(true,2,id)])
  assert.deepEqual(replies,[{ok:true,revision:3},{ok:true,revision:3}])
  await grant(false,1,revokeKey)
  const restored=await engine.state(token)
  assert.equal(restored.consent,true)
  assert.equal(restored.memory,false)
  assert.equal(restored.assets.filter(x=>x.state==='PAUSED').length,2)
  await assert.rejects(engine.state(second),/AUTH/)
  await assert.rejects(auth.devices(second),/AUTH/)
  await assert.rejects(auth.refresh(second),/AUTH/)
  assert.equal((await auth.devices(token)).length,1)
  await assert.rejects(send('I had a long day.',second),/AUTH/)
  await assert.rejects(send(undefined,token,{instance:temp.instance}),/EXPIRED/)
  await send()
  assert.equal(last.history.length,0)
  assert.equal(last.preferences.length,0)
  await act('consent',decision('MEMORY',true,2))
  await send()
  assert.equal(last.preferences.length,0)
  const first=restored.assets.find(a=>a.value==='SHORT')
  await act('suspend',{id:first.id,version:first.version,paused:false})
  await send()
  assert.equal(last.preferences.length,1)
  assert.equal(last.preferences[0].value,'SHORT')
  assert.equal((await engine.state(token)).assets.filter(x=>x.state==='PAUSED').length,1)
  console.log('PASS separate agreement, stale device denied, previous context excluded, old preferences stay paused until individually restored')
  await grant(false,3)
  await assert.rejects(auth.devices(second),/AUTH/)
  await assert.rejects(grant(true,4),/REAUTH/)
  time+=61000
  token=(await signIn()).token
  assert.equal((await engine.state(token)).canReagree,true)
  time-=1
  await assert.rejects(grant(true,4),/REAUTH/)
  time+=300001
  await assert.rejects(grant(true,4),/REAUTH/)
  token=(await signIn(token)).token
  await grant(true,4)
  assert.equal((await engine.state(token)).consent,true)
  console.log('PASS a second withdrawal invalidates the first recovery. Clock rollback and the exact five-minute boundary fail closed')
  time+=61000
  const peer=(await signIn()).token
  await auth.setShared(token,true)
  assert.equal((await auth.session(token)).shared,true)
  assert.equal((await auth.session(peer)).shared,false)
  await assert.rejects(auth.setShared(token,false),/REAUTH/)
  await assert.rejects(auth.setShared(token,'false'),/INVALID/)
  token=(await auth.refresh(token)).token
  assert.equal((await auth.session(token)).shared,true)
  await auth.lock(token)
  await assert.rejects(auth.setShared(token,false),/AUTH/)
  const verified=await signIn(token)
  assert.equal((await auth.session(verified.token)).shared,true)
  await assert.rejects(auth.setShared(verified.token,false,'wrong'),/REAUTH/)
  await auth.setShared(verified.token,false,verified.reauth)
  assert.equal((await auth.session(verified.token)).shared,false)
  assert.equal((await auth.session(peer)).shared,false)
  console.log('PASS shared-device protection is family-local, persists on refresh and needs fresh proof to switch off')
},{beforeReentry:async(stores,admin,sql)=>{
  await assert.rejects(verifyStores(stores),/STORE_MISMATCH/)
  const c=await admin.connect()
  try{
    const stopped=sql.replace(/commit;\s*$/,()=>"do $$ begin raise exception 'REENTRY_INTERRUPT'; end $$;")
    assert.notEqual(sql,stopped)
    await assert.rejects(c.query(stopped),/REENTRY_INTERRUPT/)
    await c.query('rollback')
    assert.equal((await c.query("select to_regprocedure('sa.verification_floor(text)') as installed")).rows[0].installed,null)
    const legacy=sql.replace('begin;',`begin;
      with person as (insert into sa.members(email_key) values ('synthetic-legacy') returning owner),
      account as (insert into sa.accounts(owner) select owner from person returning owner)
      insert into sa.consents(owner,purpose,allowed,version,locale,changed,revision,access_epoch,notice_digest)
        select owner,'SERVICE',false,'lab-2','en',1,1,1,repeat('0',64) from account;`)
    await assert.rejects(c.query(legacy),/SA_LAB_LEGACY_WITHDRAWAL/)
    await c.query('rollback')
    assert.equal((await c.query("select to_regprocedure('sa.credential_floor(uuid)') as installed")).rows[0].installed,null)
    await assert.rejects(verifyStores(stores),/STORE_MISMATCH/)
  }finally{c.release()}
}})
