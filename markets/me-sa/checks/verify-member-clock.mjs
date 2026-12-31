// A synthetic clock belongs to this service instance only. Never change either host clock.
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {withPG} from './isolated-pg.mjs'
import {one,verifyStores} from '../src/data.mjs'
import {activateLogin} from '../src/login-site.mjs'
import {createIdentity} from '../src/identity.mjs'
import {createService} from '../src/service.mjs'
import {createMemberLunaRuntime,createLunaLedger,lunaReserveNanoUSD} from '../src/luna-runtime.mjs'
import {decision} from '../src/consent.mjs'

await withPG(async(stores,admin)=>{
  await admin.query(await readFile(new URL('../src/luna-runtime.sql',import.meta.url),'utf8'))
  const {secret}=await activateLogin(stores,await verifyStores(stores),'SAMPLES')
  const stamp=async()=>Number((await one(admin,'select floor(extract(epoch from clock_timestamp())*1000) as ms')).ms)
  let code,calls=0,reservations=0,earliest
  const auth=createIdentity({stores,secret,deliver:(_,otp)=>{code=otp}})
  const email='guest1@example.invalid'
  const {id}=await auth.challenge(email)
  const {token}=await auth.login({email,id,code})
  const db=createLunaLedger(stores.worker)
  const ledger={...db,reserve:async(...args)=>{
    reservations++
    return db.reserve(...args)
  }}
  const generate=createMemberLunaRuntime({config:{QIYU_ME_SA_OPENAI_API_KEY:'sk-'+randomBytes(32).toString('hex')},
    ledger,transport:async()=>{
      calls++
      earliest=await stamp()
      return Response.json({id:'resp_'+randomUUID(),model:'gpt-6-luna',status:'completed',
        usage:{input_tokens:110,output_tokens:12,total_tokens:122,input_tokens_details:{cached_tokens:0,cache_write_tokens:0}},
        output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'أنا هنا وأسمعك.'}]}]})
    }})
  let skewed
  const service=createService({stores,auth,generate,allowAgeDeclaration:true,now:()=>skewed?skewed():Date.now()})
  const write=(action,body)=>service.write(token,action,body,randomUUID())
  await write('declareAge',{adult:true,locale:'ar-SA',version:'SA-18-v1'})
  await write('consent',decision('SERVICE',true,0,'ar-SA'))
  await write('character',{template:'leen'})
  const {id:thread}=await write('thread',{mode:'NO_MEMORY'})
  await admin.query('update sa_luna.budget set enabled=true,limit_nano=$1',[lunaReserveNanoUSD*2])
  const sample=async lead=>{
    const ms=await stamp(),tick=performance.now()
    skewed=()=>ms+lead+Math.floor(performance.now()-tick)
    const id=randomUUID()
    const {state}=await service.send(token,{id,thread,text:'أفضل الردود القصيرة',language:'ar'})
    const {created}=await one(admin,'select created from sa.turns where id=$1',[id])
    console.log('CLOCK synthetic lead ms',lead,'turn',state,'total reservations',reservations,'provider calls',calls)
    return {state,created:Number(created)}
  }
  const normal=await sample(650)
  assert.equal(normal.state,'COMMITTED')
  assert.ok(earliest>=normal.created)
  assert.equal(calls,1)
  assert.equal(reservations,1)
  const excessive=await sample(5000)
  assert.equal(excessive.state,'BLOCKED')
  assert.equal(calls,1)
  assert.equal(reservations,1)
  const counts=await one(admin,'select count(*)::int n,count(receipt_hash)::int receipts from sa_luna.charges')
  assert.deepEqual(counts,{n:1,receipts:1})
  console.log('PASS no early dispatch. Single reservation, single synthetic receipt, large clock gap denied. No host clock changes.')
})
