// Disposable, networkless Linux exercise only. Never distributed with the service.
// One invocation per empty container. Only public fixture files leave tmpfs.
import {generateKeyPairSync,randomBytes,sign} from 'node:crypto'
import {chmod,chown,lstat,mkdir,readdir,readFile,realpath,statfs,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {testCertificate} from './member-cert.mjs'
import {decodeMemberSecrets,installedMember} from '../release/member-start.mjs'
import {memberCohort,provisionMemberRelease} from '../release/member-provision.mjs'
import {sha} from '../release/manifest.mjs'
import {permit,soloDraft} from '../review/release.mjs'
import {pilotDisclosure,publicPolicy,publicDisclosure} from '../src/pilot-disclosure.mjs'
import {publicDraft} from '../review/public.mjs'
import {hash} from '../review/evidence-key.mjs'
import {transaction} from '../src/data.mjs'
import {installMemberSchema} from '../src/member-schema.mjs'
import {lunaReserveNanoUSD} from '../src/luna-runtime.mjs'
import {saApplicationHost as host} from '../src/site-host.mjs'

const root='/opt/qiyu-sa-member',trust='/etc/qiyu-sa-member'
const credentials='/run/credentials',secrets=join(credentials,'qiyu-sa-member.service')
const postgres='/run/qiyu-sa-member-pg',storage='/var/lib/postgresql/data'
const roles=['identity','app','ops','worker'],service=15001,listenPort=17446
const hex=()=>randomBytes(32).toString('hex')
const check=value=>{if(!value)throw Error('REFUSED')}

async function exists(path){
  try{await lstat(path);return true}
  catch(error){if(error.code==='ENOENT')return false;throw error}
}

async function directory(path,uid){
  const s=await lstat(path)
  check(s.isDirectory()&&await realpath(path)===path&&s.uid===uid&&(s.mode&0o022)===0)
  return s
}

async function isolated(){
  check(process.platform==='linux'&&process.getuid()===0)
  const mark='/run/qiyu-sa-exercise',m=await lstat(mark)
  check(m.isFile()&&m.uid===0&&m.nlink===1&&(m.mode&0o022)===0&&m.size<=15&&
    await realpath(mark)===mark&&/^SA_ISOLATED_40\n?$/.test(await readFile(mark,'utf8')))
  check((await readdir('/sys/class/net')).join(',')==='lo')
  check(!Object.keys(process.env).some(k=>/^(PG(PASS|HOST|PORT|USER|DATABASE|OPTIONS|SERVICE|SSLMODE)|DATABASE_URL$|OPENAI_|RESEND_)/i.test(k)))
  const run=await directory('/run',0),etc=await directory('/etc',0)
  check(etc.dev===(await lstat('/')).dev)
  check(!(await exists(trust))&&!(await exists(secrets)))
  if(await exists(credentials))check((await directory(credentials,0)).dev===run.dev)
  await directory(root,0)
  const entry=join(root,'release/member-start.mjs'),s=await lstat(entry)
  check(s.isFile()&&s.uid===0&&s.nlink===1&&(s.mode&0o022)===0&&await realpath(entry)===entry)
  const sock=await lstat(join(postgres,'.s.PGSQL.5432'))
  check(sock.isSocket()&&sock.uid!==service&&sock.uid!==0)
  check((await directory(postgres,sock.uid)).dev===run.dev)
  await directory(storage,sock.uid)
  for(const folder of ['/run',storage])check((await statfs(folder)).type===0x01021994)
}

// Same fixture contract as member-production. No review record or private signer is exported.
function syntheticAuthorization({cohort,realm,installed,cert,raw,now,signers}){
  const report={status:'REQUIRES_MANUAL_REVIEW',required:1110,scored:1110,sendAllowed:false,stopKeys:[],synthetic:true}
  const application={...permit(),bundle:'sa-prod-isolated-40',incident:false,spendPercent:0,invited:0,reportHash:hash(report)}
  const stamp=offset=>new Date(now+offset).toISOString().slice(0,19)+'Z'
  for(const item of application.items)Object.assign(item,{bundle:application.bundle,approved:true,withdrawn:false,
    decisionRef:'fixture-only',revocationRef:'fixture-only',owner:'fixture-a',reviewer:'fixture-b',
    effectiveAt:stamp(-60000),expiresAt:stamp(7200000)})
  const binding={market:'SA',environment:'PRODUCTION',domain:host,issuer:'https://'+host,project:'sa-prod-fixture',
    keyDomain:application.bundle,bucket:'BUNDLED',realm,listenPort,dbPort:5432,certificate:sha(cert),credentials:sha(raw)}
  if(['--socket','--socket-solo','--socket-public','--socket-feedback','--renew','--retention','--resume'].includes(process.argv[2])){
    binding.listenPort=18443
    binding.ingress={mode:'SYSTEMD_TLS_V1',addresses:['127.0.0.1','::1']}
  }
  const manifest={...installed,market:'SA',environment:'PRODUCTION',releaseId:application.bundle,
    schemaVersion:14,providerSet:['resend','gpt-6-luna'],policyVersion:'SA-18-v1',contentPack:sha('synthetic-linux-only'),
    evalReport:hash(report),decisionDigest:hash(application),bindingDigest:sha(JSON.stringify(binding)),
    cohortDigest:memberCohort({...cohort,realm}).digest,limitNano:lunaReserveNanoUSD*8,
    issuedAt:now-1000,expiresAt:now+3600000}
  let records={application,report}
  if(process.argv[2]==='--socket-public'){
    manifest.releaseId='sa-prod-public-isolated-055'
    manifest.contentPack=hash(publicDisclosure)
    manifest.cohortDigest=hash(publicPolicy)
    records=publicDraft(manifest)
    records.report.budget={maxFenPerUSD:1000,remainingFen:1000,remainingNanoUSD:1000000000,freeMail:true}
    for(const k of Object.keys(records.report.records))records.report.records[k]=hash('offline-fixture-only-'+k)
    records.report.status='OWNER_REVIEWED'
    Object.assign(records.application,{owner:'isolated',incident:false,approved:true,
      withdrawn:false,revocationRef:'fixture-only',reportHash:hash(records.report)})
    manifest.decisionDigest=hash(records.application)
    manifest.evalReport=hash(records.report)
  }
  if(process.argv[2]==='--socket-solo'){
    // Temporary keys and fixture-only hashes. Never export as evidence for an operator.
    manifest.releaseId='sa-prod-solo-isolated-052'
    manifest.contentPack=hash(pilotDisclosure)
    records=soloDraft(manifest)
    for(const k of Object.keys(records.report.records))records.report.records[k]=hash('isolated-only-'+k)
    Object.assign(records.report,{status:'OWNER_REVIEWED',stopKeys:[]})
    Object.assign(records.application,{owner:'isolated',incident:false,spendPercent:0,approved:true,
      withdrawn:false,revocationRef:'fixture-only',effectiveAt:stamp(-60000),expiresAt:stamp(7200000),
      reportHash:hash(records.report)})
    manifest.decisionDigest=hash(records.application)
    manifest.evalReport=hash(records.report)
  }
  const data=Buffer.from(JSON.stringify(manifest))
  function ephemeral(pair){
    return {key:pair.publicKey.export({format:'pem',type:'spki'}),signature:sign(null,data,pair.privateKey)}
  }
  return {installed,binding,data,legal:ephemeral(signers[0]),release:ephemeral(signers[1]),...records}
}

async function writeFixtures({binding,data,legal,release},cert,key,raw){
  if(!await exists(credentials)){
    await mkdir(credentials,{mode:0o755})
    await chmod(credentials,0o755)
  }
  await mkdir(trust,{mode:0o700})
  await mkdir(secrets,{mode:0o700})
  const files={'binding.json':JSON.stringify(binding),'manifest.json':data,'chain.pem':cert,
    'legal.pub':legal.key,'legal.sig':legal.signature,'release.pub':release.key,'release.sig':release.signature}
  for(const [name,value] of Object.entries(files)){
    const path=join(trust,name)
    await writeFile(path,value,{flag:'wx',mode:0o444})
    await chmod(path,0o444)
  }
  for(const [name,value] of [['tls.key',key],['member.json',raw]]){
    const path=join(secrets,name)
    await writeFile(path,value,{flag:'wx',mode:0o400})
    await chmod(path,0o400)
    await chown(path,service,service)
  }
  await chmod(secrets,0o700)
  await chown(secrets,service,service)
  await chmod(trust,0o755)
}

export async function setupLinuxMember(){
  let phase='ENVIRONMENT',key,raw
  try{
    check(arguments.length===0)
    await isolated()
    phase='INSTALLATION'
    const installed=await installedMember(root)
    const {default:pg}=await import('pg')
    const admin=new pg.Pool({host:postgres,port:5432,database:'qiyu_sa_member',user:'postgres',
      password:hex(),ssl:false,max:1,connectionTimeoutMillis:4000,statement_timeout:20000,
      options:'-c search_path=pg_catalog',application_name:'sa-isolated-40-setup'})
    try{
      phase='DATABASE'
      const {rows}=await admin.query(`select current_database()='qiyu_sa_member' and current_user='postgres'
        and current_user=session_user and inet_server_addr() is null and current_setting('listen_addresses')=''
        and current_setting('data_directory')=$1 and current_setting('server_version_num')::int between 160000 and 169999
        and not exists(select from pg_class where oid>=16384) as isolated`,[storage])
      check(rows.length===1&&rows[0].isolated===true)
      // The installer also checks all databases, roles, objects and active clients before the first DDL.
      phase='SCHEMA'
      const {realm}=await installMemberSchema(admin)
      phase='CERTIFICATE'
      const tls=await testCertificate()
      key=tls.key
      const {cert,pin}=tls
      phase='FIXTURES'
      raw=Buffer.from(JSON.stringify({identitySecret:hex(),webSecret:hex(),modelKey:'sk-'+hex(),resendKey:'re_'+hex(),
        feedbackSecret:'whsec_'+randomBytes(32).toString('base64'),...Object.fromEntries(roles.map(role=>[role,hex()]))}))
      const {identitySecret,passwords}=decodeMemberSecrets(raw)
      const now=Date.now()
      const cohort={secret:identitySecret,batch:'SA-40',expires:now+1800000,
        emails:Array.from({length:5},(_,i)=>'member'+(i+1)+'@example.org')}
      const signers=[generateKeyPairSync('ed25519'),generateKeyPairSync('ed25519')]
      const fixture=syntheticAuthorization({cohort,realm,installed,cert,raw,now,signers})
      phase='ROLES'
      await transaction(admin,null,async db=>{
        await db.query(`set local password_encryption='scram-sha-256'; set local log_statement='none';
          set local log_min_error_statement='panic'; set local log_min_duration_statement=-1`)
        for(const role of roles){
          check(/^[0-9a-f]{64}$/.test(passwords[role]))
          await db.query("alter role sa_"+role+" login password '"+passwords[role]+"'")
        }
      })
      phase='FILES'
      await writeFixtures(fixture,cert,key,raw)
      phase='COHORT'
      if(process.argv[2]==='--socket-public'){
        check((await provisionMemberRelease(admin,fixture,{secret:identitySecret,...publicPolicy})).count===0)
        check((await admin.query('select count(*)::int n from sa.invites')).rows[0].n===0)
      }else check((await provisionMemberRelease(admin,fixture,cohort)).count===5)
      identitySecret.fill(0)
      const result={realm,cert,pin,listenPort:fixture.binding.listenPort}
      if(process.argv[2]==='--renew'){
        const {rehearseUpgrade}=await import('./member-upgrade.mjs')
        result.upgrade=options=>rehearseUpgrade(options,fixture,signers)
      }
      return result
    }finally{await admin.end()}
  }catch{throw Error('SA_LINUX_'+phase)}
  finally{key?.fill(0);raw?.fill(0)}
}
