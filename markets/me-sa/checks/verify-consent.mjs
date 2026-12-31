import {decision} from '../src/consent.mjs'
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {withPG} from './isolated-pg.mjs'
import {verifyStores,transaction} from '../src/data.mjs'
import {createIdentity} from '../src/identity.mjs'
import {createService} from '../src/service.mjs'
import {syntheticAgeSource} from '../src/age.mjs'
import {startLab} from '../src/lab.mjs'

await withPG(async(stores,admin)=>{
  await verifyStores(stores)
  await stores.ops.query('update sa.switches set service=true,invitations=true where updated=0')
  let code,hook,last
  const auth=createIdentity({stores,secret:randomBytes(32),deliver:(_,x)=>{code=x}})
  const email='choices@example.invalid'
  await auth.invite(email)
  const challenge=await auth.challenge(email)
  const {token}=await auth.login({email,id:challenge.id,code})
  const engine=createService({stores,auth,ageSource:syntheticAgeSource(),generate:async payload=>{
    last=payload
    if(hook)await hook()
    return {text:'Noted.',inputTokens:30}
  }})
  const act=(key,body)=>engine.write(token,key,body,randomUUID())
  await act('age',{assertion:'fixture-adult'})
  await act('consent',decision('SERVICE',true,0))
  await act('character',{template:'leen'})
  const {id:thread}=await act('thread',{mode:'NO_MEMORY'})
  const send=()=>engine.send(token,{id:randomUUID(),thread,text:'I had a long day.'})
  assert.equal((await send()).state,'COMMITTED')
  const before=await engine.state(token)
  let index=0
  for(const allowed of [false,true,false]){
    hook=()=>act('consent',decision('ANALYTICS',allowed,index++,'en'))
    assert.equal((await send()).state,'COMMITTED','Statistics must not cancel a reply')
    hook=null
    await send()
    assert.ok(last.history.length>=2,'Statistics must not discard prior conversation')
    const result=await engine.state(token)
    assert.deepEqual([result.analytics,result.epoch,result.locale],[allowed,before.epoch,before.locale])
  }
  console.log('PASS optional statistics preserve in-flight replies, conversation history, locale and chat epoch')
  const {owner}=await auth.session(token)
  for(const sql of ['delete from sa.consents','update sa.consents set allowed=true','select notice_digest from sa.consents'])
    await assert.rejects(transaction(stores.app,owner,c=>c.query(sql)),{code:'42501'})
  await assert.rejects(stores.ops.query('select allowed from sa.consents'),{code:'42501'})
  const evidence=await admin.query('select revision,access_epoch,notice_digest from sa.consents where owner=$1 and purpose=$2 order by revision',[owner,'ANALYTICS'])
  assert.deepEqual(evidence.rows,[1,2,3].map(revision=>({revision,access_epoch:before.epoch,notice_digest:decision('ANALYTICS',false,0,'en').notice})))
  console.log('PASS new decisions are append-only with restricted read permissions')
},{beforeConsent:async(stores,admin,sql)=>{
  await assert.rejects(verifyStores(stores),/STORE_MISMATCH/)
  const id=randomUUID()
  const c=await admin.connect()
  try{
    // Run each legacy fixture inside its own 005 transaction. 009+ must receive an empty lab.
    const migration=sql.replace(/^begin;/m,'').replace(/commit;\s*$/,'')
    assert.doesNotMatch(migration,/^\s*(begin|commit);/im)
    async function fixture(active){
      await c.query('begin')
      await c.query('insert into sa.accounts(owner,consent) values($1,$2)',[id,active])
      await c.query("insert into sa.consents(owner,purpose,allowed,version,locale,changed) values($1,'ANALYTICS',false,'lab-1','en',1)",[id])
    }
    await fixture(true)
    await assert.rejects(c.query(migration),/SA_LAB_ACTIVE_LEGACY_CHOICES/)
    await c.query('rollback')
    await fixture(false)
    const interrupted=migration+"\ndo $$ begin raise exception 'INTERRUPT'; end $$;"
    assert.notEqual(interrupted,migration)
    await assert.rejects(c.query(interrupted),/INTERRUPT/)
    await c.query('rollback')
    assert.equal((await c.query("select to_regclass('sa.consent_by_purpose') as ready")).rows[0].ready,null)
    await fixture(false)
    await c.query(migration)
    const prior=(await c.query("select revision,notice_digest from sa.consents where version='lab-1'")).rows
    assert.deepEqual(prior,[{revision:null,notice_digest:null}])
    await c.query('rollback')
    assert.equal((await c.query('select count(*)::int n from sa.accounts')).rows[0].n,0)
    assert.equal((await c.query('select count(*)::int n from sa.consents')).rows[0].n,0)
    await assert.rejects(verifyStores(stores),/STORE_MISMATCH/)
    console.log('PASS 005 rejects active choices, rollback leaves no rows, old records retain unknown evidence')
  }finally{c.release(true)}
}})

await withPG(async stores=>{
  const {origin,close}=await startLab(stores)
  try{
    const base=origin+'/me/v1'
    const {csrf,notices}=await (await fetch(base+'/bootstrap')).json()
    const login=async n=>{
      const headers={Origin:origin,'X-CSRF-Token':csrf,'Content-Type':'application/json'}
      const api=async(path,body,expected=200,id=randomUUID(),method=body?'POST':'GET')=>{
        const response=await fetch(base+path,{method,headers:{...headers,'Idempotency-Key':id},body:JSON.stringify(body)})
        if(expected===null)assert.ok([200,409].includes(response.status))
        else assert.equal(response.status,expected,path)
        if(response.headers.has('set-cookie'))headers.Cookie=response.headers.get('set-cookie').split(';')[0]
        return response.json()
      }
      const email='guest'+n+'@example.invalid'
      const {id,labCode}=await api('/auth/email-challenges',{email})
      const result=await api('/auth/email-sessions',{email,id,code:labCode},201)
      headers['X-SA-Display']=result.display
      api.bindDisplay=value=>{headers['X-SA-Display']=value}
      return api
    }
    assert.equal((await fetch(base+'/consents')).status,401)
    const a=await login(1),b=await login(2)
    await b('/device/privacy',{shared:true,family:randomUUID()},422,undefined,'PUT')
    await b('/device/privacy',{shared:false},403,undefined,'PUT')
    assert.deepEqual(await b('/device/privacy',{shared:true},200,undefined,'PUT'),{shared:true})
    await b('/privacy/lock',{})
    await b('/device/privacy',{shared:true},401,undefined,'PUT')
    const email='guest2@example.invalid'
    const lockCode=await b('/auth/email-challenges',{email,reauth:true})
    const unlocked=await b('/privacy/unlock',{email,id:lockCode.id,code:lockCode.labCode},201)
    await b('/state',undefined,401)
    assert.ok(unlocked.reauth)
    b.bindDisplay(unlocked.display)
    assert.equal((await b('/state')).shared,true)
    assert.deepEqual(await b('/device/privacy',{shared:false,reauth:unlocked.reauth},200,undefined,'PUT'),{shared:false})
    const put=(p,body,status,key)=>a('/consents/'+p,body,status,key,'PUT')
    const {purpose,...body}=decision('SERVICE',true,0,'en')
    assert.equal(body.notice,notices.SERVICE.en.notice)
    await put(purpose,body,403)
    await a('/age/checks',{assertion:'fixture-adult'})
    await a('/characters',{template:'leen'},405,undefined,'PUT')
    await put(purpose,{...body,purpose},422)
    await put(purpose,{...body,locale:'ar-SA'},409)
    await put(purpose,{...body,version:'lab-1'},409)
    await put(purpose,{...body,notice:'wrong'},409)
    await a('/consents',{purpose,allowed:true,version:'lab-1'},422)
    await a('/consents',decision('MEMORY',true,0),403)
    assert.deepEqual(await a('/consents'),{})
    const id=randomUUID()
    const accept=()=>put(purpose,body,200,id)
    assert.deepEqual(await Promise.all([accept(),accept()]),[{ok:true,revision:1},{ok:true,revision:1}])
    await put(purpose,{...body,allowed:false},409,id)
    await put(purpose,body,409)
    const first=(await a('/consents')).SERVICE
    assert.deepEqual(Object.keys(first).sort(),['allowed','changed','locale','revision','version'])
    assert.ok(Number(first.changed)>0&&first.allowed&&first.locale==='en'&&first.version===body.version)
    assert.deepEqual(await b('/consents'),{})
    const simultaneous=await Promise.all([true,false].map(async allowed=>{
      const r=await a('/consents',decision('ANALYTICS',allowed,0),null)
      return r.code??r.revision
    }))
    assert.equal(simultaneous.filter(r=>r==='VERSION').length,1)
    assert.equal(simultaneous.filter(r=>r===1).length,1)
    await a('/consents',decision('SERVICE',false,1))
    await accept()
    assert.equal((await a('/state')).consent,false)
    assert.equal((await a('/consents')).SERVICE.revision,2)
    await a('/characters',{template:'leen'},403)
    await a('/complaints',{category:'PRIVACY'})
    console.log('PASS HTTP scope, age, notice/version/language, isolated accounts, idempotent retries, concurrent changes and rights after withdrawal')
  }finally{await close()}
})
