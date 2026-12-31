// Simulate a lost attempt just before COMMIT on a fresh, synthetic WSL cluster.
// This module never issues COMMIT. Keep it outside both admin and runtime bundles.
import {readFile,readdir,statfs} from 'node:fs/promises'
import {readOpeningFiles} from '../release/member-opening-files.mjs'
import {checkIsolation,inspectClosedMember} from '../release/member-database.mjs'
import {openMemberRoles} from '../release/member-provision.mjs'
import pg from 'pg'

let files,db
const check=ok=>{if(!ok)throw Error('REFUSED')}
try{
  const kernel=await readFile('/proc/sys/kernel/osrelease','utf8')
  check(/microsoft/i.test(kernel)&&/wsl/i.test(kernel)&&process.getuid()===0&&Object.keys(process.env).length===0&&
    (await statfs('/etc/qiyu-sa-opening')).type===0x01021994)
  checkIsolation({status:await readFile('/proc/self/status','utf8'),net:await readdir('/sys/class/net'),
    mounts:await readFile('/proc/self/mountinfo','utf8')})
  files=await readOpeningFiles()
  const {authorization,cohort,raw}=files
  check(authorization.report.synthetic===true&&authorization.application.bundle==='sa-prod-isolated-44'&&
    authorization.binding.ingress.addresses.join(',')==='127.0.0.1'&&cohort.emails.every(x=>x.endsWith('@example.org')))
  db=new pg.Client({host:'/run/qiyu-sa-member-pg',port:5432,user:'postgres',database:'qiyu_sa_member',
    ssl:false,password:()=>{throw Error('REFUSED')},options:'-c search_path=pg_catalog',statement_timeout:15000})
  await db.connect()
  const before=await inspectClosedMember(db)
  let forced=false,rolled=false
  const query=async(sql,params)=>{
    if(/^commit$/i.test(sql.trim())){
      const {rows}=await db.query("select (select count(*) from pg_authid where rolname like 'sa\\_%' and rolcanlogin)=4 and (select count(*) from sa.invites)=5 and (select service and invitations from sa.switches) and (select enabled from sa_luna.budget) as pending")
      forced=rows[0].pending===true
      throw Error('INJECTED')
    }
    const result=await db.query(sql,params)
    if(sql==='rollback')rolled=true
    return result
  }
  const admin={connect:async()=>({query,release(){}})}
  const failed=await openMemberRoles(admin,authorization,cohort,raw).then(()=>false,e=>e.message==='MEMBER_OPEN_REFUSED')
  check(failed&&forced&&rolled)
  const after=await inspectClosedMember(db)
  check(before.realmDigest===after.realmDigest&&before.clusterDigest===after.clusterDigest)
  const {rows}=await db.query("select count(*)=6 and bool_and(not rolcanlogin and rolpassword is null) as clean from pg_authid where rolname like 'sa\\_%'")
  check(rows[0].clean===true)
  console.log('MEMBER_PRECOMMIT_ROLLBACK_PROVED')
}catch{
  console.error('MEMBER_PRECOMMIT_REFUSED')
  process.exitCode=2
}finally{
  files?.raw.fill(0)
  files?.cohort.secret.fill(0)
  if(db)await db.end()
}
