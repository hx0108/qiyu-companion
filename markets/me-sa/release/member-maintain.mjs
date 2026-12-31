// Root-only offline changeover. The runtime cannot run this tool. The operator
// stages files under fixed, independent paths and replaces them only after commit.
import {createPrivateKey,X509Certificate} from 'node:crypto'
import {createSecureContext} from 'node:tls'
import {lstat,realpath,readFile} from 'node:fs/promises'
import {pathToFileURL} from 'node:url'
import {insist,readRegular,sha} from './manifest.mjs'
import {installedMember} from './member-start.mjs'
import {authorizeRenewal} from './member-renewal.mjs'
import {rotateMemberRelease} from './member-rotate.mjs'
import {saApplicationHost} from '../src/site-host.mjs'

const current='/etc/qiyu-sa-member',staging='/etc/qiyu-sa-maintenance'
const socket='/run/qiyu-sa-member-pg'
const safe=value=>insist(value,'MEMBER_MAINTENANCE')
const parse=bytes=>JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(bytes))

async function pathCheck(path,dir,privateMode=false){
  const s=await lstat(path)
  safe(s.uid===0&&s.gid===0&&await realpath(path)===path&&(s.mode&0o7022)===0&&
    (!privateMode||(s.mode&0o077)===0)&&(dir?s.isDirectory():s.isFile()&&s.nlink===1))
}
async function bytes(folder,name,max=4096,privateMode=false){
  const path=folder+'/'+name
  await pathCheck(path,false,privateMode)
  return readRegular(path,max)
}
async function load(next){
  const root=next?'/opt/qiyu-sa-candidate':'/opt/qiyu-sa-member'
  const records=staging+(next?'/next':'/previous'),folder=next?records:current
  await pathCheck(root,true)
  await pathCheck(records,true,true)
  const data=await bytes(folder,'manifest.json')
  const binding=parse(await bytes(folder,'binding.json'))
  const chain=await bytes(folder,'chain.pem',32768)
  safe(sha(chain)===binding.certificate)
  if(next){
    const key=await bytes(records,'tls.key',16384,true)
    try{
      const leaf=new X509Certificate(chain)
      safe(!leaf.ca&&leaf.checkHost(saApplicationHost,{subject:'never',wildcards:false})===saApplicationHost&&
        leaf.checkPrivateKey(createPrivateKey(key))&&leaf.validFromDate.getTime()<=Date.now()&&
        leaf.validToDate.getTime()>=parse(data).expiresAt)
      createSecureContext({key,cert:chain,minVersion:'TLSv1.2'})
    }finally{key.fill(0)}
  }
  // Never take a public trust anchor from the candidate.
  const signature=async name=>({key:await bytes(current,name+'.pub'),signature:await bytes(folder,name+'.sig',64)})
  return {data,binding,installed:await installedMember(root),legal:await signature('legal'),release:await signature('release'),
    application:parse(await bytes(records,'application.json',65536)),report:parse(await bytes(records,'report.json',4194304))}
}

async function main(){
  safe(process.platform==='linux'&&process.getuid()===0&&!process.execArgv.length&&process.argv.length===3&&
    ['--check','--status','--apply'].includes(process.argv[2])&&Object.keys(process.env).length===0)
  await pathCheck(current,true)
  await pathCheck(staging,true,true)
  const previous=await load(false),next=await load(true)
  const plan=authorizeRenewal(previous,next,Date.now())
  if(process.argv[2]==='--check')return 'MEMBER_FILES_CHECKED'
  const status=process.argv[2]==='--status'
  // The 041 server predates the lifetime DB lock. Its pool can have zero
  // connections when idle. Both the app and its socket unit must be stopped.
  const listen=previous.binding.listenPort.toString(16).toUpperCase().padStart(4,'0')
  if(!status)for(const file of ['tcp','tcp6']){
    const table=await readFile('/proc/self/net/'+file,'utf8')
    safe(table.includes('local_address')&&!table.split('\n').some(line=>{
      const row=line.trim().split(/\s+/,4)
      return row[3]==='0A'&&row[1]?.endsWith(':'+listen)
    }))
  }
  const port=previous.binding.dbPort
  const dir=await lstat(socket),file=await lstat(socket+'/.s.PGSQL.'+port)
  safe(dir.isDirectory()&&dir.uid!==0&&(dir.mode&0o022)===0&&await realpath(socket)===socket&&
    file.isSocket()&&file.uid===dir.uid)
  const {default:pg}=await import('pg')
  const admin=new pg.Pool({host:socket,database:'qiyu_sa_member',port,ssl:false,user:'postgres',max:1,
    connectionTimeoutMillis:4000,statement_timeout:12000,idle_in_transaction_session_timeout:12000,
    options:'-c search_path=pg_catalog'+(status?' -c default_transaction_read_only=on':''),
    application_name:'sa-member-maintenance'})
  try{
    // Resolve an uncertain commit while both trees are still in their original
    // locations. Never infer success from a missing CLI response or a file name.
    if(status){
      const {rows}=await admin.query(`select digest=$2 and expires_at=to_timestamp($3::double precision/1000) as previous,
          digest=$4 and expires_at=to_timestamp($5::double precision/1000) as candidate
        from sa.member_release p join sa.realm r using(realm_id)
        where p.singleton and r.realm_id=$1 and r.market='SA' and r.stage='PRODUCTION' and r.revision=2
          and current_database()='qiyu_sa_member' and inet_server_addr() is null and not pg_is_in_recovery()
          and current_setting('transaction_read_only')='on' and current_user=session_user and current_user='postgres'`,
        [plan.realm,plan.previousDigest,plan.previousExpiresAt,plan.releaseDigest,plan.expiresAt])
      safe(rows.length===1&&rows[0].candidate!==rows[0].previous)
      return rows[0].candidate?'MEMBER_DB_CANDIDATE':'MEMBER_DB_PREVIOUS'
    }
    const {action}=await rotateMemberRelease(admin,previous,next)
    return 'MEMBER_COMMITTED_'+action
  }finally{await admin.end()}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{console.log(await main())}
  catch{
    // No database message, supplied file contents or identifiers in operator logs.
    console.error('MEMBER_MAINTENANCE_UNCONFIRMED')
    process.exitCode=2
  }
}
