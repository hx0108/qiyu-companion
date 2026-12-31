import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID,randomBytes} from 'node:crypto'
import * as data from '../src/data.mjs'
import * as entry from '../src/member-site.mjs'

const realm=randomUUID(),digest='a'.repeat(64)
const roles=['identity','app','worker','ops']
function fixtures(patch={},role='app'){
  const queries=[]
  const stores=Object.fromEntries(roles.map(name=>[name,{
    connect:async()=>{throw Error('NO_CONNECTION')},
    query:async sql=>{
      queries.push(sql)
      if(sql.includes('current_database() as db')){
        return {rows:[{db:'qiyu_sa_member',stage:'PRODUCTION',actor:'sa_'+name,realm_id:realm,revision:2,
          market:'SA',login_ready:true,receipt_ready:true,restart_ready:true,activity_ready:true,usage_ready:true,
          erasure_ready:true,consent_ready:true,...(role===name?patch:{})}]}
      }
      return {rows:[{ready:true,ok:true}]}
    }
  }]))
  return {stores,queries}
}
test('the production entry requires its digest and the synthetic entry never accepts one',async()=>{
  const bytes=()=>randomBytes(32)
  const config={realm,stores:fixtures().stores,send:async()=>{},port:0,key:bytes(),cert:bytes(),
    modelKey:'sk-'+bytes().toString('hex'),resendKey:'re_'+bytes().toString('hex'),
    feedbackSecret:'whsec_'+bytes().toString('base64'),identitySecret:bytes(),webSecret:bytes()}
  for(const change of [{},{releaseDigest:digest.toUpperCase()},{releaseDigest:digest.slice(1)},
    {releaseDigest:digest,stage:'PRODUCTION'}])
    await assert.rejects(entry.startProductionMemberSite({...config,...change}),/MEMBER_CONFIG/)
  await assert.rejects(entry.startMemberSite({...config,releaseDigest:digest}),/MEMBER_CONFIG/)
  await assert.rejects(entry.startProductionMemberSite({...config,releaseDigest:digest}),/MEMBER_TLS/)
})

test('a production database is never a lab, with or without a caller-supplied mode',async()=>{
  const {stores}=fixtures()
  await assert.rejects(data.verifyStores(stores),/STORE_MISMATCH/)
  await assert.rejects(data.verifyStores(stores,'PRODUCTION'),/STORE_MISMATCH/)
  assert.equal(entry.productionMemberBinding(stores),undefined)
  assert.equal(entry.productionMemberBinding(stores.identity),undefined)
})

test('verify each production role and the exact SA realm before any attachment',async()=>{
  for(const role of roles){
    for(const patch of [{db:'qiyu_sa_lab'},{market:'CN'},{stage:'SYNTHETIC'},{revision:1},
      {actor:'postgres'},{realm_id:randomUUID()},{login_ready:false},{receipt_ready:false},{usage_ready:false}]){
      const {stores,queries}=fixtures(patch,role)
      await assert.rejects(data.verifyProductionStores(stores,realm),/STORE_MISMATCH/)
      assert.ok(!queries.some(sql=>sql.includes('activate_registered($1)')))
    }
  }
  const {stores}=fixtures()
  await assert.rejects(data.verifyProductionStores(stores,randomUUID()),/STORE_MISMATCH/)
  assert.equal(await data.verifyProductionStores(stores,realm),realm)
  assert.equal(entry.productionMemberBinding(stores),undefined)
  assert.equal(entry.productionMemberBinding(stores.identity),undefined)
})
test('privilege drift or an unready membership makes the production check fail closed',async()=>{
  const {stores}=fixtures()
  const query=stores.worker.query
  stores.worker.query=sql=>sql.includes('sa.member_ready()')?{rows:[{ready:false}]}:query(sql)
  await assert.rejects(data.verifyProductionStores(stores,realm),/STORE_MISMATCH/)
})

test('a pause after tag reservation cannot release invitation mail or an expired member challenge',async()=>{
  const id=randomUUID()
  for(const [enabled,existing,signed,expected] of [
    [true,false,true,true],[false,false,true,false],[false,true,true,true],
    [false,true,false,false],[false,null,true,false],[false,1,true,false],
    [false,true,'true',false],[null,true,true,false]
  ]){
    const calls=[]
    const site={authorized:async()=>{calls.push('active');return enabled},
      releaseValid:async()=>{calls.push('signed');return signed}}
    const db={query:async(sql,args)=>{
      calls.push('old')
      assert.deepEqual(args,[id])
      assert.match(sql,/c\.invite_batch is null/)
      assert.match(sql,/m\.active and m\.session_version=c\.session_version/)
      assert.match(sql,/a\.outcome='PENDING' and a\.delivery_tag is not null/)
      return {rows:[{ok:existing}]}
    }}
    assert.equal(await data.memberMailAllowed(site,db,id),expected)
    assert.deepEqual(calls,enabled!==false?['active']:existing===true?['active','old','signed']:['active','old'])
  }
  await assert.rejects(data.memberMailAllowed({authorized:async()=>{throw Error('OFFLINE')}},{},id),/OFFLINE/)
})
