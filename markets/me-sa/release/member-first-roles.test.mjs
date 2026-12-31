// Only synthetic inputs. Query recording checks the transaction boundary and
// bind protocol. PG16 catalog and credential behavior require the Linux drill.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,randomBytes,randomUUID,sign} from 'node:crypto'
import {hash} from '../review/evidence-key.mjs'
import {permit} from '../review/release.mjs'
import {sha} from './manifest.mjs'
import * as service from './member-provision.mjs'

const fresh=()=>randomBytes(32).toString('hex')
function fixture({wrongIdentity=false,app=fresh()+"'\\$",dbPort=5432,renewal=false}={}){
  const now=Date.now(),stamp=offset=>new Date(now+offset).toISOString().slice(0,19)+'Z'
  const credentials={identitySecret:fresh(),webSecret:fresh(),modelKey:'sk-'+fresh(),resendKey:'re_'+fresh(),
    feedbackSecret:'whsec_'+fresh(),app,identity:fresh(),ops:fresh(),worker:fresh()}
  const raw=Buffer.from(JSON.stringify(credentials)),realm=randomUUID()
  const cohort={secret:Buffer.from(wrongIdentity?fresh():credentials.identitySecret,'hex'),expires:now+300000,
    emails:Array.from({length:5},(_,i)=>'local-'+i+'@example.org'),batch:'SA-FIRST'}
  const report={status:'REQUIRES_MANUAL_REVIEW',required:1110,scored:1110,sendAllowed:false,stopKeys:[],synthetic:true}
  const bundle='sa-prod-first-test',application={...permit(),bundle,incident:false,invited:0,spendPercent:0,reportHash:hash(report)}
  for(const item of application.items)Object.assign(item,{approved:true,withdrawn:false,owner:'trial-one',reviewer:'trial-two',
    effectiveAt:stamp(-60000),expiresAt:stamp(1200000),decisionRef:'fixture',revocationRef:'fixture',bundle})
  if(renewal)application.renewal={from:sha('previous'),action:'RENEW',existing:5,additional:0}
  const binding={market:'SA',environment:'PRODUCTION',domain:'me.qualisense.top',issuer:'https://me.qualisense.top',
    project:bundle,keyDomain:bundle,bucket:'BUNDLED',realm,listenPort:18443,dbPort,certificate:sha('test-cert'),credentials:sha(raw)}
  const installed={sourceRevision:sha('synthetic'),buildDigest:sha('fixture')}
  const data=Buffer.from(JSON.stringify({...installed,market:'SA',environment:'PRODUCTION',releaseId:bundle,
    schemaVersion:14,providerSet:['resend','gpt-6-luna'],policyVersion:'SA-18-v1',contentPack:sha('fixture'),
    evalReport:hash(report),decisionDigest:hash(application),bindingDigest:sha(JSON.stringify(binding)),
    cohortDigest:service.memberCohort({...cohort,realm}).digest,limitNano:16000000,issuedAt:now-60000,expiresAt:now+600000}))
  const approve=()=>{
    const {publicKey,privateKey}=generateKeyPairSync('ed25519')
    return {key:publicKey.export({type:'spki',format:'pem'}),signature:sign(null,data,privateKey)}
  }
  return {auth:{installed,binding,data,application,report,legal:approve(),release:approve()},cohort,raw,credentials}
}

function recorder(fault){
  const calls=[]
  const row=value=>({rows:[value],rowCount:1})
  let released=0
  const client={release(){released++},async query(sql,params=[]){
    calls.push(sql)
    if(sql.includes(' as ready from sa.realm'))return row({ready:true})
    if(sql.startsWith('select id from sa.switches'))return row({id:fault!=='locked'})
    if(sql.includes(' as first_target'))return row({first_target:fault!=='target'})
    if(sql.includes(' as first_applied'))return row({first_applied:fault!=='post'})
    if(sql.includes(' as cohort_target'))return row({cohort_target:true,sealed:false})
    if(sql.includes(' as cohort_valid'))return row({cohort_valid:true})
    if(sql.includes('alter role')&&fault==='grant')throw Error('private server error')
    if(sql.includes('set_config(')&&fault==='bind')throw Error(String(params[0]))
    if(sql.startsWith('update sa_luna.budget')&&fault==='budget')return {rowCount:0}
    if(sql.startsWith('update sa.switches'))return row({active:true})
    return {rows:[],rowCount:1}
  }}
  return {calls,get released(){return released},connect:async()=>client}
}

test('legacy three-argument provisioning retains its preconfigured roles and never changes passwords',async()=>{
  const {auth,cohort}=fixture(),db=recorder()
  assert.deepEqual(await service.provisionMemberRelease(db,auth,cohort),{count:5})
  assert.equal(db.calls.filter(x=>x==='commit').length,1)
  assert.ok(!db.calls.some(x=>x.includes('alter role')))
})

test('the approved opening plan binds its signed realm, expiry and five recipients without disclosing secrets',()=>{
  const {auth,cohort}=fixture(),realm=auth.binding.realm,m=JSON.parse(auth.data)
  const {digest,proof,recipients}=service.memberCohort({...cohort,realm})
  assert.deepEqual(service.prepareMemberOpening(auth,cohort),{realm,releaseDigest:sha(auth.data),cohortDigest:digest,
    limitNano:m.limitNano,expiresAt:m.expiresAt,expires:cohort.expires,batch:cohort.batch,proof,recipients})
  assert.throws(()=>service.prepareMemberOpening({...auth,legal:auth.release},cohort))
  assert.throws(()=>service.prepareMemberOpening({...auth,application:permit()},cohort))
  assert.throws(()=>service.prepareMemberOpening(auth,{...cohort,batch:'SA-OTHER'}))
})

test('only signed raw credentials, the same identity secret and fresh cleartext passwords reach the database',async()=>{
  for(const options of [{wrongIdentity:true},{app:'md5'+fresh().slice(0,32)},{app:'SCRAM-SHA-256$'+fresh()},
    {dbPort:6543},{renewal:true},{tamper:true}]){
    const {auth,cohort,raw}=fixture(options),db=recorder()
    if(options.tamper)raw[0]=0
    await assert.rejects(service.openMemberRoles(db,auth,cohort,raw),/^Error: MEMBER_OPEN_REFUSED$/)
    assert.equal(db.calls.length,0)
  }
})

test('first opening locks before granting, keeps values out of SQL, and commits the cohort and permissions together',async()=>{
  const {auth,cohort,raw,credentials}=fixture(),db=recorder()
  assert.deepEqual(await service.openMemberRoles(db,auth,cohort,raw),{count:5})
  const statements=db.calls.join('\n')
  for(const secret of [...Object.values(credentials),...cohort.emails])assert.ok(!statements.includes(secret))
  const lock=db.calls.findIndex(x=>x.includes('for update'))
  const grant=db.calls.findIndex(x=>x.includes('alter role'))
  assert.ok(lock>0&&grant>lock&&grant<db.calls.findIndex(x=>x.startsWith('insert into sa.invites')))
  assert.deepEqual(db.calls.filter(x=>['begin','commit','rollback'].includes(x)),['begin','commit'])
  assert.equal(db.released,1)
})

test('unavailable switch, wrong target, bind, grant, budget and final-state errors roll back without returning SQL details',async()=>{
  for(const fault of ['locked','target','bind','grant','budget','post']){
    const {auth,cohort,raw}=fixture(),db=recorder(fault)
    await assert.rejects(service.openMemberRoles(db,auth,cohort,raw),/^Error: MEMBER_OPEN_REFUSED$/)
    assert.deepEqual(db.calls.filter(x=>['begin','commit','rollback'].includes(x)),['begin','rollback'])
    if(['locked','target'].includes(fault))assert.ok(!db.calls.some(x=>x.includes('alter role')))
    if(fault==='budget')assert.ok(db.calls.some(x=>x.includes('alter role')))
    assert.equal(db.released,1)
  }
})
