// Lab-only proofs, local HTTP and PostgreSQL. No external accounts, keys or personal data.
import {decision} from '../src/consent.mjs'
import assert from 'node:assert/strict'
import {randomUUID,randomBytes} from 'node:crypto'
import {withPG} from './isolated-pg.mjs'
import {createIdentity} from '../src/identity.mjs'
import {createService} from '../src/service.mjs'
import {syntheticAgeSource} from '../src/age.mjs'
import {startLab} from '../src/lab.mjs'
import {operate} from '../src/operations.mjs'
import {one} from '../src/data.mjs'

await withPG(async(stores,admin)=>{
  const {origin,close}=await startLab(stores)
  try{
    const base=origin+'/me/v1'
    const {csrf}=await (await fetch(base+'/bootstrap')).json()
    const person=async number=>{
      const headers={Origin:origin,'Content-Type':'application/json','X-CSRF-Token':csrf}
      const api=async(path,body,expected=200,id=randomUUID())=>{
        const res=await fetch(base+path,{headers:{...headers,'Idempotency-Key':id},method:body?'POST':'GET',
          body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(8000)})
        assert.equal(res.status,expected,path)
        const cookie=res.headers.get('set-cookie')
        if(cookie)headers.Cookie=cookie.split(';')[0]
        return res.json()
      }
      const email='guest'+number+'@example.invalid'
      const login=async(renew=false)=>{
        const {id,labCode}=await api('/auth/email-challenges',{email,reauth:renew})
        const result=await api(renew?'/auth/reauth':'/auth/email-sessions',{email,id,code:labCode},201)
        headers['X-SA-Display']=result.display
        return result.reauth
      }
      await login()
      return {api,login}
    }
    const first=await person(1),a=first.api
    const {api:b}=await person(2)
    const {api:c}=await person(3)
    assert.equal((await fetch(base+'/age/status')).status,401)
    assert.deepEqual(await a('/age/status'),{age:'PENDING',appeal:null})
    for(const assertion of ['VERIFIED',true,{decision:'VERIFIED'},'2000-01-01'])
      await a('/age/checks',{assertion},422)
    await a('/age/appeals',{},403)
    const key=randomUUID()
    const denied=()=>a('/age/checks',{assertion:'fixture-minor'},200,key)
    assert.deepEqual(await Promise.all([denied(),denied()]),[{age:'MINOR'},{age:'MINOR'}])
    await a('/age/checks',{assertion:'fixture-adult'},409,key)
    await a('/age/checks',{assertion:'fixture-adult'},409)
    assert.equal((await b('/age/checks',{assertion:'fixture-unknown'})).age,'REVIEW')
    assert.equal((await c('/age/checks',{assertion:'fixture-adult'})).age,'VERIFIED')
    await c('/age/appeals',{},403)
    await c('/complaints',{category:'AGE_APPEAL'},403)
    for(const api of [a,b]){
      await api('/consents',decision('SERVICE',true,0),403)
      await api('/characters',{template:'leen'},403)
      await api('/conversations',{mode:'MANUAL'},403)
      const state=await api('/state')
      for(const k of ['threads','turns','assets','personas','candidates'])assert.deepEqual(state[k],[])
      assert.equal((await api('/entitlements')).endsAt,null)
      assert.equal((await api('/help/safety')).chatRequired,false)
    }
    console.log('PASS age status, fixed test selections, min age, review and adult separation, duplicate results and restricted data')
    await a('/age/appeals',{email:'not-allowed'},422)
    const [ticket,other]=await Promise.all([a('/age/appeals',{},202),a('/complaints',{category:'AGE_APPEAL'})])
    assert.equal(ticket.id,other.id)
    assert.equal((await a('/age/status')).appeal.id,ticket.id)
    assert.equal((await b('/age/status')).appeal,null)
    await b('/complaints/'+ticket.id,undefined,404)
    const ops=operate(stores.ops)
    await ops.transition(ticket.id,'ACKNOWLEDGED')
    await ops.transition(ticket.id,'SUPPLEMENT')
    await a('/complaints/supplement',{id:ticket.id,detail:'NO_EMAIL'})
    await ops.transition(ticket.id,'ACKNOWLEDGED')
    await ops.transition(ticket.id,'CLOSED','ACTION_TAKEN')
    assert.equal((await a('/age/status')).age,'MINOR')
    await a('/characters',{template:'leen'},403)
    await a('/complaints/appeal',{id:ticket.id})
    assert.equal((await a('/age/status')).appeal.state,'APPEAL')
    assert.equal((await one(admin,"select count(*)::int as n from sa.tickets where category='AGE_APPEAL'")).n,1)
    const proof=await first.login(true)
    const {grant}=await a('/data-exports',{reauth:proof},201)
    const file=await a('/data-exports/download',{grant})
    assert.deepEqual(file.turns,[])
    assert.ok(!/fixture-|signature|birth|nonce|transaction/.test(JSON.stringify(file)))
    await a('/auth/logout',{scope:'DEVICE'})
    await a('/age/status',undefined,401)
    console.log('PASS dedicated and legacy appeals coalesce, other account denied, ticket closure never approves age, re-review, export and logout')
    const codes=new Map()
    const auth=createIdentity({stores,secret:randomBytes(32),deliver:(to,code)=>codes.set(to,code)})
    const email='age-probe@example.invalid'
    await auth.invite(email)
    const {id}=await auth.challenge(email)
    const {token}=await auth.login({id,email,code:codes.get(email)})
    const actor=await auth.session(token)
    const source=syntheticAgeSource()
    let previous,count=0,blocked,observed
    const engine=createService({stores,auth,ageSource:{publicKey:source.publicKey,attest:async(...args)=>{
      const [q,sample]=args
      observed={fields:Object.keys(q).sort(),sample}
      count++
      const res=source.attest(...args)
      if(count===1){
        previous=res
        blocked.entered.resolve()
        await blocked.resume.promise
        return res
      }
      return previous
    }}})
    blocked={entered:Promise.withResolvers(),resume:Promise.withResolvers()}
    const attempt=()=>engine.write(token,'age',{assertion:'fixture-adult'},randomUUID())
    const waiting=attempt()
    try{
      await Promise.race([blocked.entered.promise,waiting.then(()=>{throw Error('AGE_PROOF_SKIPPED')})])
      assert.deepEqual(observed,{fields:['aud','expires','iss','issued','nonce','policy','transaction'],sample:'fixture-adult'})
      const tx=await admin.connect()
      try{
        await tx.query('begin')
        await tx.query("set local lock_timeout='1500ms'")
        await tx.query('update sa.accounts set epoch=epoch+1 where owner=$1',[actor.owner])
        await tx.query('commit')
      }catch(err){await tx.query('rollback');throw err}finally{tx.release()}
    }finally{blocked.resume.resolve()}
    await assert.rejects(waiting,/VERSION/)
    assert.equal((await engine.state(token)).age,'PENDING')
    assert.deepEqual(await attempt(),{age:'REVIEW',unavailable:true})
    assert.equal((await engine.state(token)).age,'REVIEW')
    assert.equal(count,2)
    const saved=(await admin.query('select result from sa.commands where owner=$1',[actor.owner])).rows
    assert.deepEqual(saved,[{result:{age:'REVIEW',unavailable:true}}])
    console.log('PASS no SQL lock while awaiting issuer, changed authorization rejected, prior signed result never reused, minimum stored result')
    const delayed='age-logout@example.invalid'
    await auth.invite(delayed)
    const challenge=await auth.challenge(delayed)
    const device=await auth.login({email:delayed,id:challenge.id,code:codes.get(delayed)})
    const {owner}=await auth.session(device.token)
    const ready=Promise.withResolvers(),resume=Promise.withResolvers()
    const stale=createService({stores,auth,ageSource:{publicKey:source.publicKey,attest:async(...args)=>{
      const receipt=source.attest(...args)
      ready.resolve()
      await resume.promise
      return receipt
    }}})
    const pending=stale.write(device.token,'age',{assertion:'fixture-adult'},randomUUID())
    try{
      await Promise.race([ready.promise,pending.then(()=>{throw Error('AGE_PROOF_SKIPPED')})])
      await auth.logout(device.token,'DEVICE')
    }finally{resume.resolve()}
    await assert.rejects(pending,/AUTH/)
    assert.equal((await one(admin,'select age from sa.accounts where owner=$1',[owner])).age,'PENDING')
    assert.equal((await one(admin,'select count(*)::int as n from sa.commands where owner=$1',[owner])).n,0)
    console.log('PASS sign-out while awaiting a valid signed result leaves the account pending and no saved authorization')
  }finally{await close()}
})
