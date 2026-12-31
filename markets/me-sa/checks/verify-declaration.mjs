// Disposable PG16, synthetic age decisions and a local model response only.
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {withPG} from './isolated-pg.mjs'
import {one,transaction,verifyStores,verifyAgeDeclaration} from '../src/data.mjs'
import {activateLogin} from '../src/login-site.mjs'
import {createIdentity} from '../src/identity.mjs'
import {createService} from '../src/service.mjs'
import {createLunaRuntime,createLunaLedger,lunaReserveNanoUSD} from '../src/luna-runtime.mjs'
import {syntheticAgeSource} from '../src/age.mjs'
import {decision} from '../src/consent.mjs'
import {planTurn} from '../src/policy.mjs'
import {cleanup} from '../src/operations.mjs'

const yes={adult:true,locale:'ar-SA',version:'SA-18-v1'},no={...yes,adult:false,locale:'en'}
const ready={market:'SA',risk:'R0',account:'OPEN',access:'ACTIVE',locked:false,consent:true,
  inputApproved:true,boundary:'CLEAR',providerApproved:true,quotaAvailable:true}
for(const age of ['VERIFIED','DECLARED','REVIEW','MINOR','PENDING',undefined,'UNKNOWN']){
  assert.equal(planTurn({...ready,age}).allowOrdinary,['VERIFIED','DECLARED'].includes(age))
  assert.equal(planTurn({...ready,age,consent:false}).allowOrdinary,false)
}
await withPG(async(stores,admin)=>{
  await verifyAgeDeclaration(stores)
  await admin.query(await readFile(new URL('../src/luna-runtime.sql',import.meta.url),'utf8'))
  const {secret}=await activateLogin(stores,await verifyStores(stores),'SAMPLES')
  const codes=new Map()
  const auth=createIdentity({stores,secret,deliver:(to,code)=>codes.set(to,code)})
  let calls=0,containsStatement=false
  const generate=createLunaRuntime({config:{QIYU_ME_SA_OPENAI_API_KEY:'sk-'+randomBytes(32).toString('hex')},
    ledger:createLunaLedger(stores.worker),review:async({phase,proof})=>({phase,proof,decision:'ALLOW'}),
    transport:async(_url,{body})=>{
      calls++
      containsStatement||=/SA-18-v1|AGE_ELIGIBILITY|DECLARED|declared_at|declaration_/i.test(body)
      return Response.json({id:'resp_'+randomUUID(),model:'gpt-6-luna',status:'completed',
        usage:{input_tokens:110,output_tokens:12,total_tokens:122,input_tokens_details:{cached_tokens:0,cache_write_tokens:0}},
        output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'I am listening.'}]}]})
    }})
  const service=createService({stores,auth,generate,allowAgeDeclaration:true})
  const original=createService({stores,auth,ageSource:syntheticAgeSource()})
  async function member(n){
    const email='guest'+n+'@example.invalid'
    const {id}=await auth.challenge(email)
    const {token}=await auth.login({email,id,code:codes.get(email)})
    return {token,email,owner:(await auth.session(token)).owner,
      write:(action,body,key=randomUUID())=>service.write(token,action,body,key)}
  }
  const a=await member(1),b=await member(2),signed=await member(3),review=await member(4)
  const permit=()=>decision('SERVICE',true,0,'en')
  const declare=(body,key)=>a.write('declareAge',body,key)
  await assert.rejects(original.write(a.token,'declareAge',yes,randomUUID()),/UNAVAILABLE/)
  await assert.rejects(service.write(a.token,'age',{assertion:'fixture-adult'},randomUUID()),/UNAVAILABLE/)
  await assert.rejects(a.write('consent',permit()),/ELIGIBILITY/)
  for(const invalid of [{},{...yes,birth:'ignored'},{...yes,id:'ignored'},{...yes,adult:'true'},
    {...yes,locale:'ar'},{...yes,purpose:'SERVICE'},{...yes,assertion:'fixture-adult'}]){
    await assert.rejects(declare(invalid),/INVALID/)
  }
  await assert.rejects(declare({...yes,version:'SA-18-v0'}),/VERSION/)
  assert.equal((await service.ageStatus(a.token)).age,'PENDING')
  await assert.rejects(admin.query("update sa.accounts set age='DECLARED' where owner=$1",[a.owner]),{code:'23514'})
  const key=randomUUID()
  const started=performance.now()
  assert.deepEqual(await Promise.all([declare(yes,key),declare(yes,key)]),[{age:'DECLARED'},{age:'DECLARED'}])
  console.log('MEASURE two concurrent declarations ms',(performance.now()-started).toFixed(1))
  await assert.rejects(declare(no,key),/KEY_CONFLICT/)
  await assert.rejects(declare(no),/REVIEW/)
  const proof=await one(admin,'select age,declared_at,declaration_version,declaration_locale,declaration_purpose,epoch from sa.accounts where owner=$1',[a.owner])
  assert.ok(Number.isSafeInteger(Number(proof.declared_at))&&Number(proof.declared_at)>0)
  assert.deepEqual(proof,{age:'DECLARED',declared_at:proof.declared_at,declaration_version:yes.version,
    declaration_locale:yes.locale,declaration_purpose:'AGE_ELIGIBILITY',epoch:2})
  const personal=await service.state(a.token)
  assert.equal(personal.consent,false)
  assert.ok(!Object.keys(personal).some(k=>k.startsWith('declar')))
  await assert.rejects(a.write('character',{template:'leen'}),/ELIGIBILITY/)
  await assert.rejects(a.write('thread',{mode:'NO_MEMORY'}),/ELIGIBILITY/)
  await assert.rejects(original.write(a.token,'age',{assertion:'fixture-adult'},randomUUID()),/REVIEW/)
  console.log('PASS opt-in only, strict declaration, concurrent retry, minimal proof kept separate from consent and verification')
  assert.deepEqual(await b.write('declareAge',no),{age:'MINOR'})
  assert.equal((await one(admin,'select declaration_locale from sa.accounts where owner=$1',[b.owner])).declaration_locale,'en')
  assert.equal(await transaction(stores.app,b.owner,c=>one(c,'select declared_at from sa.accounts where owner=$1',[a.owner])),undefined)
  assert.equal((await original.write(review.token,'age',{assertion:'fixture-unknown'},randomUUID())).age,'REVIEW')
  assert.equal((await original.write(signed.token,'age',{assertion:'fixture-adult'},randomUUID())).age,'VERIFIED')
  for(const m of [b,review,signed])await assert.rejects(m.write('declareAge',yes),/REVIEW/)
  for(const m of [b,review]){
    await assert.rejects(m.write('consent',permit()),/ELIGIBILITY/)
    await assert.rejects(m.write('character',{template:'leen'}),/ELIGIBILITY/)
  }
  await signed.write('consent',permit())
  await signed.write('character',{template:'leen'})
  assert.equal((await one(admin,'select declared_at from sa.accounts where owner=$1',[signed.owner])).declared_at,null)
  console.log('PASS self-reported minor and provider review cannot upgrade, signed adults still eligible, cross-account proof hidden')
  await a.write('consent',permit())
  await a.write('character',{template:'leen'})
  const {id:thread}=await a.write('thread',{mode:'NO_MEMORY'})
  await a.write('style',{locale:'en',reply:'en',address:'NEUTRAL',few:false,distance:'NATURAL',
    expected:(await service.state(a.token)).epoch,names:{nicknamePermission:true,nickname:'Noor',characterLabel:'Dawn'}})
  await service.heartbeat(a.token,{})
  const windows=async()=>(await one(admin,'select count(*)::int n from sa.activity_windows where owner=$1',[a.owner])).n
  assert.equal(await windows(),1)
  await admin.query('update sa_luna.budget set enabled=true,limit_nano=$1',[lunaReserveNanoUSD])
  const send=text=>service.send(a.token,{thread,text,language:'en',id:randomUUID()})
  assert.equal((await send('I had a long day and only want to be heard.')).state,'COMMITTED')
  assert.equal((await service.state(a.token)).turns.length,1)
  assert.equal(containsStatement,false)
  assert.equal(calls,1)
  assert.equal((await send('عمري ١٦')).state,'BLOCKED')
  assert.deepEqual(await declare(yes,key),{age:'REVIEW'})
  await assert.rejects(declare(yes),/REVIEW/)
  await assert.rejects(send('Can we talk?'),/ELIGIBILITY/)
  await assert.rejects(service.heartbeat(a.token,{}),/ELIGIBILITY/)
  const held=await service.state(a.token)
  assert.equal(held.age,'REVIEW')
  assert.deepEqual(held.turns,[])
  assert.equal(calls,1)
  assert.equal(await windows(),0)
  assert.deepEqual(await one(admin,'select nickname,character_label,active_ms from sa.accounts where owner=$1',[a.owner]),
    {nickname:null,character_label:null,active_ms:0})
  await assert.rejects(admin.query("update sa.accounts set age='DECLARED' where owner=$1",[a.owner]),/AGE_DECLARATION_LOCKED/)
  console.log('PASS declared adult chat via local transport, conflict clears names and activity, blocks chat and stale replay')
  const challenge=await auth.challenge(a.email,a.token)
  const fresh=await auth.reauthenticate({email:a.email,id:challenge.id,code:codes.get(a.email)},a.token)
  const preview=await service.previewClose(fresh.token,fresh.reauth,'en')
  await service.close(fresh.token,{...preview,confirmed:true})
  assert.ok(await cleanup(stores.worker,Date.now()))
  assert.equal(await one(admin,'select declared_at from sa.accounts where owner=$1',[a.owner]),undefined)
  console.log('PASS rights remain available, account cleanup removes declaration, zero external requests')
},{beforeDeclaration:async(stores,admin,sql)=>{
  await verifyStores(stores)
  await assert.rejects(verifyAgeDeclaration(stores),/STORE_MISMATCH/)
  const c=await admin.connect()
  try{
    const interrupted=sql.replace(/commit;\s*$/,()=>"do $$ begin raise exception 'AGE_INTERRUPT'; end $$;")
    assert.notEqual(interrupted,sql)
    await assert.rejects(c.query(interrupted),/AGE_INTERRUPT/)
    await c.query('rollback')
    await assert.rejects(c.query(sql.replace('begin;','begin; insert into sa.accounts(owner) values(gen_random_uuid());')),/EMPTY_SA_LAB_DECLARATION_REQUIRED/)
    await c.query('rollback')
    await assert.rejects(verifyAgeDeclaration(stores),/STORE_MISMATCH/)
    console.log('PASS existing 013 remains lab-compatible, 014 missing, interrupted or nonempty is rejected')
  }finally{c.release()}
}})
