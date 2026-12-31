// Offline operator only. No listeners, schema creation, credentials in argv or automatic retry.
import {lstat,readFile,readdir,realpath,statfs} from 'node:fs/promises'
import {pathToFileURL} from 'node:url'
import {checkIsolation,inspectClosedMember} from './member-database.mjs'
import {readOpeningFiles} from './member-opening-files.mjs'
import {openMemberRoles,prepareMemberOpening} from './member-provision.mjs'
import {sha} from './manifest.mjs'

const socket='/run/qiyu-sa-member-pg'
const assert=ok=>{if(!ok)throw Error('REFUSED')}

// An observed commit does not imply the public site is reachable. Never use a generic
// "site has a row" test to recover a lost response. A partial state is inconclusive.
export async function openingStatus(db,plan){
  try{
    await db.query('begin isolation level repeatable read read only')
    const seal=plan.publicRegistration?
      'select singleton,policy_digest as cohort_digest from sa.public_registration where release_digest=$2':
      'select singleton,cohort_digest from sa.member_cohort where original_count=5 and remaining_count between 0 and 5'
    const {rows}=await db.query(`select
      current_database()='qiyu_sa_member' and session_user='postgres' and current_user=session_user
      and system_user='peer:root' and inet_server_addr() is null and not pg_is_in_recovery()
      and current_setting('transaction_read_only')='on' and current_setting('port')='5432'
      and current_setting('listen_addresses')='' and current_setting('unix_socket_directories')='/run/qiyu-sa-member-pg'
      and current_setting('server_version_num')::int between 160000 and 169999
      and current_setting('data_directory')='/var/lib/postgresql/data'
      and current_setting('data_checksums')='on' and r.realm_id=$1 and r.market='SA'
      and r.stage='PRODUCTION' and r.revision=2 and p.singleton and p.digest=$2
      and p.expires_at=to_timestamp($3::double precision/1000)
      and p.expires_at>clock_timestamp() and b.enabled and b.limit_nano=$4
      and s.singleton and s.initialized and s.proof=$5 and c.cohort_digest=$6
      and w.id and w.service and w.invitations
      and (select count(*)=6 and bool_and(not rolsuper and not rolinherit and not rolcreatedb and
          not rolcreaterole and not rolreplication and not rolbypassrls and
          case when rolname in ('sa_release_review','sa_safety_review')
            then not rolcanlogin and rolpassword is null
            else rolcanlogin and rolpassword is not null and rolpassword like 'SCRAM-SHA-256$%' end)
        from pg_authid where rolname in ('sa_app','sa_identity','sa_worker','sa_ops','sa_release_review','sa_safety_review'))
      as committed from sa.realm r join sa.member_release p using(realm_id)
        join sa.registered_site s using(realm_id) join sa_luna.budget b using(realm_id)
        cross join (${seal}) c cross join sa.switches w where c.singleton`,
      [plan.realm,plan.releaseDigest,plan.expiresAt,plan.limitNano,plan.proof,plan.cohortDigest])
    assert(rows.length===1&&rows[0].committed===true)
    return 'MEMBER_OPENING_COMMITTED'
  }finally{await db.query('rollback')}
}

async function environment(mode){
  assert(['--check','--status','--apply'].includes(mode)&&process.argv.length===3&&process.execArgv.length===0&&
    process.platform==='linux'&&process.getuid()===0&&process.getgid()===0&&process.execPath==='/usr/local/bin/node'&&
    process.argv[1]==='/qa/release/member-opening.mjs'&&Object.keys(process.env).length===0)
  const mounts=await readFile('/proc/self/mountinfo','utf8')
  checkIsolation({status:await readFile('/proc/self/status','utf8'),net:await readdir('/sys/class/net'),mounts})
  for(const path of ['/','/qa']){
    const rows=mounts.split('\n').map(line=>line.split(' ')).filter(parts=>parts[4]===path)
    assert(rows.length===1&&rows[0][5].split(',').includes('ro'))
  }
  const dir=await lstat(socket),file=await lstat(socket+'/.s.PGSQL.5432')
  assert((await lstat('/.dockerenv')).isFile()&&await realpath(socket)===socket&&dir.isDirectory()&&
    dir.uid===25431&&dir.gid===25431&&(dir.mode&0o7777)===0o755&&file.isSocket()&&
    file.uid===dir.uid&&file.gid===dir.gid&&(file.mode&0o7777)===0o777)
}

async function main(){
  let phase='ENVIRONMENT',files
  try{
    const mode=process.argv[2]
    await environment(mode)
    phase='FILES'
    files=await readOpeningFiles()
    const {authorization,cohort,raw}=files
    phase='AUTHORIZATION'
    if(authorization.report.synthetic===true){
      const kernel=await readFile('/proc/sys/kernel/osrelease','utf8')
      const addresses=authorization.binding.ingress.addresses
      assert(/microsoft/i.test(kernel)&&/wsl/i.test(kernel)&&addresses.length===1&&addresses[0]==='127.0.0.1'&&
        (await statfs('/etc/qiyu-sa-opening')).type===0x01021994&&authorization.application.bundle==='sa-prod-isolated-44')
    }
    const plan=prepareMemberOpening(authorization,cohort)
    phase='CONNECT'
    const {default:pg}=await import('pg')
    const db=new pg.Client({host:socket,port:5432,user:'postgres',database:'qiyu_sa_member',ssl:false,
      password:()=>{throw Error('REFUSED')},application_name:'sa-opening',connectionTimeoutMillis:4000,
      statement_timeout:15000,idle_in_transaction_session_timeout:15000,lock_timeout:4000,
      options:'-c search_path=pg_catalog'+(mode==='--apply'?'':' -c default_transaction_read_only=on')})
    try{
      await db.connect()
      if(mode==='--status'){
        phase='RECEIPT'
        return await openingStatus(db,plan)
      }
      phase='LOCK'
      const {rows}=await db.query('select pg_try_advisory_lock(7182,42) as held')
      assert(rows[0]?.held===true)
      phase='CLOSED'
      const checked=await inspectClosedMember(db)
      assert(checked.realmDigest===sha('qiyu-sa-member:closed-realm:v1:'+plan.realm))
      if(mode==='--check')return 'MEMBER_OPENING_CHECKED'
      // The existing provisioner owns the sole transaction. Reuse the verified
      // backend and hold the maintenance lock until after commit observation.
      phase='APPLY'
      const admin={connect:async()=>({query:db.query.bind(db),release(){}})}
      assert((await openMemberRoles(admin,authorization,cohort,raw)).count===(plan.publicRegistration?0:5))
      phase='RECEIPT'
      return await openingStatus(db,plan)
    }finally{await db.end()}
  }catch{throw Error(phase)}
  finally{files?.raw.fill(0);files?.cohort.secret.fill(0)}
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  main().then(outcome=>console.log(outcome),error=>{
    console.error('MEMBER_OPENING_REFUSED '+error.message)
    process.exitCode=2
  })
}
