// Offline transaction contract only. Actual catalog checks run in the isolated PG16 exercise.
import test from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,randomUUID,sign} from 'node:crypto'
import {permit} from '../review/release.mjs'
import {hash} from '../review/evidence-key.mjs'
import {sha} from './manifest.mjs'
import {rotateMemberRelease} from './member-rotate.mjs'

const roots=[generateKeyPairSync('ed25519'),generateKeyPairSync('ed25519')]
const now=Math.floor(Date.now()/1000)*1000
const stamp=ms=>new Date(now+ms).toISOString().replace('.000Z','Z')
const binding={market:'SA',environment:'PRODUCTION',domain:'me.qualisense.top',issuer:'https://me.qualisense.top',
  project:'sa-prod-fixture',keyDomain:'sa-prod-test',bucket:'BUNDLED',realm:randomUUID(),dbPort:5432,listenPort:18443,
  ingress:{mode:'SYSTEMD_TLS_V1',addresses:['127.0.0.1','::1']},credentials:sha('synthetic-keys'),certificate:sha('cert')}
function fixture(n,prior){
  const bundle='sa-prod-trial-'+n
  const report={status:'REQUIRES_MANUAL_REVIEW',required:1110,scored:1110,sendAllowed:false,stopKeys:[],synthetic:true}
  const application={...permit(),bundle,incident:false,spendPercent:0,invited:0,reportHash:hash(report)}
  for(const row of application.items)Object.assign(row,{bundle,owner:'fixture-a',reviewer:'fixture-b',approved:true,
    withdrawn:false,effectiveAt:stamp(-60000),expiresAt:stamp(900000),decisionRef:'trial',revocationRef:'trial'})
  if(prior)application.renewal={from:sha(prior.data),action:n===3?'ROLLBACK':'RENEW',existing:5,additional:0}
  const source=n===3?'sa-prod-trial-1':bundle
  const installed={sourceRevision:sha(source),buildDigest:sha('build-'+source)}
  const data=Buffer.from(JSON.stringify({...installed,market:'SA',environment:'PRODUCTION',releaseId:bundle,
    schemaVersion:14,policyVersion:'SA-18-v1',providerSet:['resend','gpt-6-luna'],contentPack:sha('fixture'),
    cohortDigest:sha('original-five'),limitNano:25255750,issuedAt:now-5000+n*1000,expiresAt:now+n*180000,
    decisionDigest:hash(application),evalReport:hash(report),bindingDigest:sha(JSON.stringify(binding))}))
  const approve=pair=>({key:pair.publicKey.export({type:'spki',format:'pem'}),signature:sign(null,data,pair.privateKey)})
  return {data,legal:approve(roots[0]),release:approve(roots[1]),binding,installed,application,report}
}
const first=fixture(1),second=fixture(2,first),third=fixture(3,second)

function pool({reject,existing=false,brokenRollback=false,sealed=true}={}){
  const calls=[],released=[]
  const client={
    async query(sql,args=[]){
      calls.push({sql,args})
      if(sql==='rollback'&&brokenRollback)throw Error('must not leak server text')
      if(sql.includes(' as correct_target'))return {rows:[{correct_target:reject!=='TARGET'}]}
      if(sql.includes(' as can_rotate'))return {rows:[{can_rotate:reject!=='STATE',has_audit:existing}]}
      if(sql.includes(' as cohort_target'))return {rows:[{cohort_target:true,sealed}]}
      if(sql.includes('insert into sa.member_cohort'))return {rowCount:reject==='INCOMPLETE'?0:1}
      if(sql.includes(' as cohort_valid'))return {rows:[{cohort_valid:reject!=='COHORT'}]}
      if(sql.includes(' as valid_history'))return {rows:[{valid_history:reject!=='HISTORY'}]}
      if(sql.includes('insert into sa.member_renewals')){
        if(reject==='EXCEPTION')throw Error('must not leak server text')
        return {rowCount:reject==='COMPARE'?0:1}
      }
      if(sql.includes(' as completed'))return {rows:[{completed:reject!=='FINAL'}]}
      return {rows:[]}
    },
    release(discard){released.push(discard)}
  }
  const options={host:'/run/qiyu-sa-member-pg',database:'qiyu_sa_member',port:5432,user:'postgres',ssl:false,max:1}
  const admin={options,async connect(){calls.push({sql:'connect'});return client}}
  return {admin,calls,released}
}

test('bad signature, expired predecessor or non-local pool is rejected before dialing',async t=>{
  const {admin,calls}=pool()
  for(const patch of [{host:'localhost'},{user:'sa_ops'},{database:'qiyu_sa_lab'},{max:2},
    {port:6000},{connectionString:'invalid'}]){
    await assert.rejects(rotateMemberRelease({...admin,options:{...admin.options,...patch}},first,second))
  }
  await assert.rejects(rotateMemberRelease(admin,first,{...second,legal:first.legal}))
  t.mock.method(Date,'now',()=>now+180000)
  await assert.rejects(rotateMemberRelease(admin,first,second))
  assert.deepEqual(calls,[])
})

test('fresh approval updates exactly one digest and appends only a private administrative audit entry',async()=>{
  const {admin,calls,released}=pool()
  const result=await rotateMemberRelease(admin,first,second)
  assert.deepEqual(result,{action:'RENEW',count:5})
  assert.ok(Object.isFrozen(result))
  assert.deepEqual(released,[false])
  const sql=calls.map(c=>c.sql).join('\n')
  assert.equal(calls.filter(c=>c.sql==='connect').length,1)
  assert.ok(sql.indexOf('begin')<sql.indexOf('pg_try_advisory_xact_lock(7182,42)'))
  assert.match(sql,/inet_server_addr\(\) is null/)
  assert.match(sql,/pg_stat_activity/)
  assert.match(sql,/lock table[\s\S]*nowait/)
  assert.match(sql,/held_nano=0/)
  assert.match(sql,/sa\.usage_alerts/)
  assert.match(sql,/RESERVED.*DISPATCHED.*UNKNOWN/)
  assert.match(sql,/PENDING.*UNKNOWN/)
  assert.match(sql,/create table sa\.member_renewals/)
  assert.match(sql,/revoke all on sa\.member_renewals from public/)
  assert.match(sql,/update sa\.member_release set digest=/)
  assert.match(sql,/insert into sa\.member_renewals/)
  assert.doesNotMatch(sql,/delete from|truncate |grant |(?:update|insert into) sa(?:_luna)?\.(?!member_release|member_renewals)/i)
  assert.ok(!sql.includes(sha(first.data))&&!sql.includes(sha(second.data)))
  const update=calls.find(c=>c.sql.includes('insert into sa.member_renewals'))
  assert.ok(update.args.includes(sha(first.data))&&update.args.includes(sha(second.data)))
  assert.match(update.sql,/clock_timestamp\(\)/)
  assert.equal(calls.at(-1).sql,'commit')
})

test('rollback requires the prior audit tip, uses a new digest and cannot recreate a missing audit',async()=>{
  const {admin,calls}=pool({existing:true})
  assert.deepEqual(await rotateMemberRelease(admin,second,third),{action:'ROLLBACK',count:5})
  assert.ok(!calls.some(c=>c.sql.includes('create table')))
  const history=calls.find(c=>c.sql.includes(' as valid_history'))
  for(const item of [first,second,third])assert.ok(history.args.includes(sha(item.data)))
  const missing=pool()
  await assert.rejects(rotateMemberRelease(missing.admin,second,third))
  assert.ok(!missing.calls.some(c=>c.sql.includes('create table')))
  assert.equal(missing.calls.at(-1).sql,'rollback')
})

test('failed site, budget, audit, compare-and-swap or final clock check aborts without exposing SQL errors',async()=>{
  for(const reject of ['TARGET','STATE','COHORT','HISTORY','COMPARE','EXCEPTION','FINAL']){
    const {admin,calls,released}=pool({reject})
    await assert.rejects(rotateMemberRelease(admin,first,second),error=>/^MEMBER_ROTATE_[A-Z]+$/.test(error.message))
    assert.equal(calls.at(-1).sql,'rollback')
    assert.ok(!calls.some(c=>c.sql==='commit'))
    assert.deepEqual(released,[false])
  }
  const broken=pool({reject:'EXCEPTION',brokenRollback:true})
  await assert.rejects(rotateMemberRelease(broken.admin,first,second),/^Error: MEMBER_ROTATE_ROLLBACK$/)
  assert.deepEqual(broken.released,[true])
})

test('an unsealed old installation must authenticate all five original invitations before changing release',async()=>{
  const legacy=pool({sealed:false})
  await rotateMemberRelease(legacy.admin,first,second)
  const index=legacy.calls.findIndex(c=>c.sql.includes('insert into sa.member_cohort'))
  assert.ok(index>0&&index<legacy.calls.findIndex(c=>c.sql.includes('insert into sa.member_renewals')))
  assert.ok(legacy.calls[index].args.includes(JSON.parse(first.data).cohortDigest))
  const missing=pool({sealed:false,reject:'INCOMPLETE'})
  await assert.rejects(rotateMemberRelease(missing.admin,first,second),/MEMBER_ROTATE_COHORT/)
  assert.ok(!missing.calls.some(c=>c.sql.includes('insert into sa.member_renewals')))
  assert.equal(missing.calls.at(-1).sql,'rollback')
})

for(const stage of ['LOCK','WRITE']){
  test('the predecessor expiring immediately after '+stage+' aborts before commit',async t=>{
    let clock=now
    t.mock.method(Date,'now',()=>clock)
    const {admin,calls,released}=pool()
    const connect=admin.connect
    admin.connect=async()=>{
      const db=await connect(),query=db.query
      db.query=async(sql,args)=>{
        const result=await query(sql,args)
        if(sql.includes(stage==='LOCK'?'lock table sa.switches':'insert into sa.member_renewals'))clock=now+180000
        return result
      }
      return db
    }
    await assert.rejects(rotateMemberRelease(admin,first,second),
      error=>error.message===(stage==='LOCK'?'MEMBER_ROTATE_SWAP':'MEMBER_ROTATE_VERIFY'))
    assert.equal(calls.some(c=>c.sql.includes('insert into sa.member_renewals')),stage==='WRITE')
    assert.equal(calls.at(-1).sql,'rollback')
    assert.ok(!calls.some(c=>c.sql==='commit'))
    assert.deepEqual(released,[false])
  })
}
