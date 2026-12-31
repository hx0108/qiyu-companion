// Two starts against the exact same disposable PG16 database. No external provider.
import assert from 'node:assert/strict'
import {randomUUID,randomBytes} from 'node:crypto'
import {withPG} from './isolated-pg.mjs'
import {startLab} from '../src/lab.mjs'
import {one,verifyStores} from '../src/data.mjs'
import {startMailbox} from './mail-relay.mjs'
import {operate,cleanup} from '../src/operations.mjs'
import {attachLoginSite} from '../src/login-site.mjs'
import {localRealm} from '../src/isolation.mjs'
import {fork} from 'node:child_process'

async function independent(stores,realm,siteSeed){
  const child=fork(new URL('./login-process.mjs',import.meta.url),[],{
    windowsHide:true,execArgv:[],silent:true,timeout:60000,env:{SystemRoot:process.env.SystemRoot,PATH:process.env.PATH}})
  const done=new Promise(resolve=>child.once('exit',resolve))
  const talk=value=>new Promise((resolve,reject)=>{
    const detach=()=>{
      child.off('message',answer)
      child.off('exit',fail)
      child.off('error',fail)
    }
    function fail(){detach();reject(Error('LOGIN_PROCESS'))}
    function answer(message){detach();resolve(message)}
    child.once('message',answer).once('exit',fail).once('error',fail)
    child.send(value,err=>{if(err)fail()})
  })
  const pair=['identity','app','ops','worker'].map(role=>stores[role].options)
  try{
    const {origin}=await talk({realm,seed:siteSeed.toString('hex'),port:pair[0].port,access:pair.map(p=>p.password)})
    assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/)
    return {origin,take:async id=>(await talk(id)).code,close:async()=>{
      if(child.connected)child.send('close')
      assert.equal(await done,0,'clean child exit')
    }}
  }catch(error){
    if(child.connected)child.disconnect()
    await done
    throw error
  }
}

const seed=randomBytes(32)
await withPG(async(stores,admin)=>{
  const realm=await verifyStores(stores)
  const inbox=await startMailbox()
  const count=async()=>one(admin,`select (select count(*)::int from sa.invites) invitations,
    (select count(*)::int from sa.members) members,(select count(*)::int from sa.sessions where not revoked) active`)
  const labs=[]
  async function boot(){
    const app=await independent(stores,realm,seed)
    labs.push(app)
    return app
  }
  async function open(){
    const app=await startLab(stores,{mailbox:inbox.send})
    labs.push(app)
    return app.origin
  }
  const init=async origin=>(await (await fetch(origin+'/me/v1/bootstrap')).json()).csrf
  async function post(origin,path,data,session={},key=randomUUID(),expected=200,csrf){
    const res=await fetch(origin+'/me/v1'+path,{method:'POST',headers:{origin,'X-CSRF-Token':csrf??await init(origin),
      'Content-Type':'application/json','Idempotency-Key':key,...session},body:JSON.stringify(data)})
    assert.equal(res.status,expected,path)
    const body=await res.json(),cookie=res.headers.get('set-cookie')
    if(cookie&&body.display)return {body,session:{Cookie:cookie.split(';')[0],'X-SA-Display':body.display}}
    return {body}
  }
  const email='guest1@example.invalid',issue='/auth/email-challenges',exchange='/auth/email-sessions'
  const ask={email,locale:'ar-SA'}
  const state=async(origin,session,status=200)=>{
    const res=await fetch(origin+'/me/v1/state',{headers:session})
    assert.equal(res.status,status,'state')
    return res.json()
  }
  try{
    const profile={...localRealm,realm}
    for(const pool of Object.values(stores))await assert.rejects(pool.query('select 1 from sa.login_site'),/permission denied/)
    await assert.rejects(startLab({...stores}),/LOGIN_BINDING/)
    for(const [site,secret] of [[profile,randomBytes(32)],[{...profile,realm:randomUUID()},seed]]){
      const copy={...stores}
      attachLoginSite(copy,site,secret)
      await assert.rejects(startLab(copy,{mailbox:inbox.send}),/LOGIN_BINDING/)
    }
    await assert.rejects(startLab(stores,{syntheticText:true,mailbox:inbox.send}),/SYNTHETIC_ONLY/)
    assert.deepEqual(await count(),{invitations:0,members:0,active:0})
    const [a]=await Promise.all([open(),open()])
    const csrf=await init(a),key=randomUUID()
    const openings=async()=>(await one(admin,"select count(*)::int n from sa.ops_audit where event='SYNTHETIC_OPEN'")).n
    assert.equal(await openings(),1)
    await assert.rejects(startLab(stores),/LOGIN_BINDING/)
    console.log('PASS wrong key, wrong realm, missing binding, mode changes rejected; concurrent opening once')
    const challenge=(await post(a,issue,ask,{},key)).body
    assert.equal(inbox.count(),1)
    const code=inbox.take(challenge.id).message.text.match(/\u2066(\d{6})\u2069/)[1]
    const input={email,id:challenge.id,code}
    await Promise.all(labs.splice(0).map(app=>app.close()))
    const b=await open()
    assert.deepEqual(await count(),{invitations:5,members:0,active:0},'A restart must not create a second cohort')
    const repeat=(await post(b,issue,ask,{},key,200,csrf)).body
    assert.deepEqual(repeat,challenge)
    assert.equal(inbox.count(),0)
    const {session}=await post(b,exchange,input,{},randomUUID(),201,csrf)
    await state(b,session)
    assert.deepEqual(await count(),{invitations:5,members:1,active:1})
    await post(b,exchange,input,{},randomUUID(),422)
    console.log('PASS same cohort and pre-restart email challenge, no duplicate delivery, single consumption')
    const c=await boot()
    await state(c.origin,session)
    await state(c.origin,{...session,'X-SA-Display':'unbound'},401)
    const refreshed=(await post(c.origin,'/auth/refresh',{},session,randomUUID(),201,csrf)).session
    await state(b,session,401)
    await state(b,refreshed)
    await Promise.all(labs.splice(0).map(app=>app.close()))
    const d=await boot()
    await state(d.origin,refreshed)
    await state(d.origin,session,401)
    const verify=(await post(d.origin,issue,{...ask,reauth:true},refreshed)).body
    const verification=await d.take(verify.id)
    assert.ok(verification)
    const fresh=await post(d.origin,'/auth/reauth',{email,id:verify.id,code:verification},refreshed,randomUUID(),201)
    assert.deepEqual((await admin.query('select generation from sa.sessions order by generation')).rows.map(r=>r.generation),[0,1,2])
    await state(d.origin,refreshed,401)
    assert.deepEqual(await count(),{invitations:5,members:1,active:1})
    console.log('PASS independent Node processes, old and mismatched page binding denied, refresh and reauth rotate one family')
    const preview=(await post(d.origin,'/account-deletion-challenges',{locale:'en',reauth:fresh.body.reauth},fresh.session)).body
    const closed=(await post(d.origin,'/account-deletions',{...preview,confirmed:true},fresh.session,randomUUID(),202)).body
    assert.equal(closed.stage,'ACCEPTED')
    assert.equal(await cleanup(stores.worker,Date.now()),true)
    await labs.pop().close()
    const e=await open()
    assert.deepEqual(await count(),{invitations:4,members:0,active:0})
    await post(e,issue,ask)
    assert.equal(inbox.count(),0)
    const test={email:'guest2@example.invalid',locale:'en'}
    const granted=(await post(e,issue,test)).body
    const ticket=inbox.take(granted.id).message.text.match(/\u2066(\d{6})\u2069/)[1]
    const another=(await post(e,exchange,{id:granted.id,code:ticket,email:test.email},{},randomUUID(),201)).session
    await post(e,'/auth/logout',{scope:'DEVICE'},another)
    await operate(stores.ops).halt()
    await labs.pop().close()
    const f=await open()
    await state(f,another,401)
    await post(f,issue,{...test,email:'guest3@example.invalid'})
    assert.equal(inbox.count(),0)
    await post(f,'/rights/receipt-lookup',{credential:closed.credential})
    assert.deepEqual(await one(admin,'select service,invitations from sa.switches'),{service:false,invitations:false})
    assert.equal(await openings(),1)
    assert.deepEqual(await count(),{invitations:4,members:1,active:0})
    console.log('PASS account cleanup does not re-seed; logout, halt and rights-only lookup survive restart')
  }finally{
    await Promise.all(labs.map(server=>server.close()))
    await inbox.close()
  }
},{siteSeed:seed,beforeLogin:async(stores,admin,sql)=>{
  await assert.rejects(verifyStores(stores),/STORE_MISMATCH/)
  const c=await admin.connect()
  try{
    const stop=sql.replace(/commit;\s*$/,()=>"do $$ begin raise exception 'LOGIN_INTERRUPT'; end $$;")
    assert.notEqual(stop,sql)
    await assert.rejects(c.query(stop),/LOGIN_INTERRUPT/)
    await c.query('rollback')
    const notEmpty=sql.replace('begin;',"begin; insert into sa.members(email_key) values(repeat('a',64));")
    await assert.rejects(c.query(notEmpty),/EMPTY_SA_LAB_LOGIN_REQUIRED/)
    await c.query('rollback')
    assert.equal((await one(c,"select to_regclass('sa.login_site') a")).a,null)
    await assert.rejects(verifyStores(stores),/STORE_MISMATCH/)
    console.log('PASS empty-lab migration only and interrupted migration rollback')
  }finally{c.release()}
}})
