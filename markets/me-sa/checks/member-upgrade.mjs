// Never shipped to the VPS. Run after an isolated synthetic 041 login and logout.
import {readFile,readdir,rename,chmod,writeFile,mkdir} from 'node:fs/promises'
import {sign} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {installedMember} from '../release/member-start.mjs'
import {rotateMemberRelease} from '../release/member-rotate.mjs'
import {sha} from '../release/manifest.mjs'
import {hash} from '../review/evidence-key.mjs'
import {testCertificate} from './member-cert.mjs'
import {verifyRenewedMember} from './member-renewal-flow.mjs'
import {verifyRenewalCleanup} from './member-renewal-cleanup.mjs'

const root='/opt/qiyu-sa-member',candidate='/opt/qiyu-sa-candidate',swap='/opt/qiyu-sa-swap'
const stage='/etc/qiyu-sa-maintenance',trust='/etc/qiyu-sa-member',keyFile='/run/credentials/qiyu-sa-member.service/tls.key'
const check=(ok,name)=>{if(!ok)throw Error('SA_LINUX_RENEW_'+name)}
const write=(name,value)=>writeFile(name,value,{flag:'wx',mode:0o400})
const pinned='02b2c921362bf15b4ddce5186295b6ff994c3f0df419b0a021eb31c1d74481c6'

let sequence=0
function tool(option,expect){
  sequence++
  const child=spawnSync(process.execPath,['/qa/release/member-maintain.mjs',option],{
    env:{},cwd:'/qa',encoding:'utf8',timeout:20000})
  const code='CLI_'+sequence+'_'+(child.status??'ERR')
  if(expect)check(child.status===0&&child.stdout.trim()===expect&&!child.stderr,code+'_'+expect)
  else check(child.status===2&&!child.stdout&&child.stderr.trim()==='MEMBER_MAINTENANCE_UNCONFIRMED',code+'_REFUSE')
}
async function prepare(old,tls,action,version,signers){
  const installed=await installedMember(candidate),now=Date.now()
  const prior=JSON.parse(old.data)
  const binding={...old.binding,certificate:sha(tls.cert)}
  const application=structuredClone(old.application)
  application.bundle='sa-prod-rotation-'+version
  application.renewal={from:sha(old.data),action,existing:5,additional:0}
  for(const row of application.items)row.bundle=application.bundle
  const data=Buffer.from(JSON.stringify({...prior,...installed,releaseId:application.bundle,issuedAt:now-100,
    expiresAt:prior.expiresAt+60000,bindingDigest:hash(binding),decisionDigest:hash(application)}))
  const approval=(name,index)=>({key:old[name].key,signature:sign(null,data,signers[index].privateKey)})
  const next={data,installed,binding,legal:approval('legal',0),release:approval('release',1),application,report:old.report}
  if(version>1)await rename(stage,stage+'-history-'+(version-1))
  await mkdir(stage,{mode:0o700})
  for(const [label,record] of [['previous',old],['next',next]]){
    const folder=stage+'/'+label
    await mkdir(folder,{mode:0o700})
    for(const name of ['application','report'])await write(folder+'/'+name+'.json',JSON.stringify(record[name]))
  }
  const files={'binding.json':JSON.stringify(binding),'manifest.json':data,'chain.pem':tls.cert,
    'legal.sig':next.legal.signature,'release.sig':next.release.signature}
  for(const [name,bytes] of Object.entries(files))await write(stage+'/next/'+name,bytes)
  await write(stage+'/next/tls.key',tls.key)
  return {next,files}
}

async function switchFiles(files,tls,setCert){
  await rename(root,swap)
  await rename(candidate,root)
  await rename(swap,candidate)
  for(const [name,value] of Object.entries(files))await writeFile(trust+'/'+name,value)
  await writeFile(keyFile,tls.key)
  setCert(tls.cert)
}

export async function rehearseUpgrade({request,admin,inbox,startService,stopService,setCert,refuse,login},first,signers){
  check(process.platform==='linux'&&process.getuid()===0&&process.argv[2]==='--renew'&&
    (await readdir('/sys/class/net')).join(',')==='lo'&&await readFile('/run/qiyu-sa-exercise','utf8')==='SA_ISOLATED_40'&&
    first.installed.buildDigest===pinned&&(await installedMember(root)).buildDigest===pinned,'ENV')
  async function snapshot(){
    const {rows}=await admin.query(`select (select count(*) from sa.members) members,
      (select count(*) from sa.sessions where not revoked) active,
      (select count(*) from sa.turns where state='COMMITTED') turns,
      (select count(*) from sa.invites) invites,(select count(*) from sa.invites where claimed) claimed,
      (select count(*) from sa.ops_audit where event='MEMBER_OPEN') opens,
      (select count(*) from sa_luna.charges) charges,b.held_nano,b.observed_nano,b.limit_nano
      from sa_luna.budget b`)
    check(rows.length===1&&rows[0].members==='1'&&rows[0].active==='0'&&rows[0].turns==='1'&&rows[0].invites==='5'&&
      rows[0].claimed==='1'&&rows[0].opens==='1'&&rows[0].charges==='1'&&Number(rows[0].observed_nano)>0,'DATA')
    return JSON.stringify(rows[0])
  }
  const initial=await snapshot()
  const tls=await testCertificate()
  check(first.binding.certificate!==sha(tls.cert),'NEW_CERT')
  const {next,files}=await prepare(first,tls,'RENEW',1,signers)
  check(next.installed.buildDigest!==pinned,'NEW_BUILD')
  const unchanged=async(record,n)=>{
    const {rows}=await admin.query('select digest=$1 as ok from sa.member_release',[sha(record.data)])
    check(rows.length===1&&rows[0].ok&&await snapshot()===initial,'UNCHANGED')
    if(n){
      const {rows}=await admin.query(`select count(*)=$1 and count(distinct previous_digest)=$1 and
        count(distinct release_digest)=$1 and count(*) filter(where action='RENEW')=1
        and count(*) filter(where action='ROLLBACK')=$1-1 as ok from sa.member_renewals`,[n])
      check(rows[0].ok,'AUDIT')
    }else check((await admin.query("select to_regclass('sa.member_renewals') is null ok")).rows[0].ok,'NO_AUDIT')
  }
  // A second operator connection is deliberately closed before any real application.
  // The tool's active-client check must distinguish this from a stopped service.
  const operate=async result=>{
    const client=await admin.connect()
    client.release(true)
    await new Promise(resolve=>setImmediate(resolve))
    tool('--apply',result)
  }
  await chmod(stage+'/next/tls.key',0o644)
  tool('--check',null)
  await chmod(stage+'/next/tls.key',0o400)
  await writeFile(stage+'/next/tls.key',await readFile(keyFile))
  tool('--check',null)
  await writeFile(stage+'/next/tls.key',tls.key)
  tool('--check','MEMBER_FILES_CHECKED')
  await operate(null)
  console.log('PASS unsafe credential metadata, nonmatching leaf key and running legacy listener rejected')
  await unchanged(first,0)
  await stopService()
  // Simulate interruption at COMMIT. All DDL, audit rows and authorization must roll back together.
  let injected=false
  const fault={...admin,options:admin.options,connect:async()=>{
    const c=await admin.connect()
    return {release:()=>c.release(),query:(sql,...args)=>{
      if(typeof sql==='string'&&sql.trim().toLowerCase()==='commit'){injected=true;throw Error('INJECT')}
      return c.query(sql,...args)
    }}
  }}
  try{await rotateMemberRelease(fault,first,next)}catch(error){
    if(!injected)throw Error('SA_LINUX_RENEW_TX_'+(/^[A-Z0-9_]+$/.test(error.message)?error.message:error.code??'SQL'))
  }
  check(injected,'FAULT')
  await unchanged(first,0)
  tool('--status','MEMBER_DB_PREVIOUS')
  console.log('PASS wide key mode, wrong TLS key, running prior service and interrupted commit rejected, unchanged live row')
  const start=performance.now()
  await operate('MEMBER_COMMITTED_RENEW')
  const elapsed=Math.round(performance.now()-start)
  await unchanged(next,1)
  tool('--status','MEMBER_DB_CANDIDATE')
  await operate(null)
  await refuse()
  await switchFiles(files,tls,setCert)
  // A maintenance transaction already holding the lock prevents boot.
  const locked=await admin.connect()
  try{
    await locked.query('begin')
    await locked.query('select pg_advisory_xact_lock(7182,42)')
    await refuse()
  }finally{await locked.query('rollback');locked.release()}
  await startService()
  const held=await admin.query('select not pg_try_advisory_xact_lock(7182,42) as held')
  check(held.rows[0].held,'LEASE')
  console.log('PASS 041 to current candidate, certificate and runtime changed, replay and stale boot denied, mutual exclusion, admin_ms',elapsed)
  const summary=await verifyRenewedMember({request,admin,login,inbox})
  await unchanged(next,1)
  console.log('PASS renewed login',JSON.stringify(summary))
  const rollback=await prepare(next,tls,'ROLLBACK',2,signers)
  check(rollback.next.installed.buildDigest===pinned&&sha(rollback.next.data)!==sha(first.data),'ROLLBACK_BUILD')
  tool('--check','MEMBER_FILES_CHECKED')
  await operate(null)
  await stopService()
  await operate('MEMBER_COMMITTED_ROLLBACK')
  await refuse()
  await switchFiles(rollback.files,tls,setCert)
  await startService()
  check((await request('/me/v1/bootstrap')).status===200,'RESTORED')
  await unchanged(rollback.next,2)
  console.log('PASS read-only recovery identified both previous and candidate authorization after fault and commit')
  console.log('PASS signed rollback to pinned 041 code with new approval, two audit rows, no data or budget reset')
  const cleared=await verifyRenewalCleanup({admin,request,inbox,login})
  console.log('PASS real local cleanup after simulated member erasure',JSON.stringify(cleared))
  const afterCleanup=async record=>{
    const {rows}=await admin.query(`select
      (select count(*)=4 and not bool_or(claimed) from sa.invites)
      and not exists(select from sa.members) and not exists(select from sa.accounts)
      and not exists(select from sa.sessions) and not exists(select from sa.turns)
      and (select count(*)=1 and bool_and(stage='LOCAL_ERASED') from sa.receipts)
      and (select count(*)=1 from sa.ops_audit where event='MEMBER_OPEN')
      and (select count(*)=1 from sa_luna.charges) and (select count(*)=3 from sa.member_renewals)
      and (select original_count=5 and remaining_count=4 from sa.member_cohort)
      and (select digest=$1 from sa.member_release)
      and b.held_nano=0 and b.observed_nano=$2 and b.limit_nano=$3 as ok from sa_luna.budget b`,
      [sha(record.data),JSON.parse(initial).observed_nano,JSON.parse(initial).limit_nano])
    check(rows.length===1&&rows[0].ok,'AFTER_ERASURE')
  }
  const forward=await prepare(rollback.next,tls,'RENEW',3,signers)
  tool('--check','MEMBER_FILES_CHECKED')
  await stopService()
  await operate('MEMBER_COMMITTED_RENEW')
  await switchFiles(forward.files,tls,setCert)
  await startService()
  await afterCleanup(forward.next)
  check((await request('/me/v1/bootstrap')).status===200,'AFTER_ERASURE_START')
  console.log('PASS deletion-safe upgrade, 4 remaining invites, no recreated account, downstream still pending')
  return async()=>{
    await prepare(forward.next,tls,'ROLLBACK',4,signers)
    tls.key.fill(0)
    tool('--check','MEMBER_FILES_CHECKED')
    await operate(null)
    await afterCleanup(forward.next)
    tool('--status','MEMBER_DB_PREVIOUS')
    console.log('PASS halted renewal refused, no restart or additional invitation')
  }
}
