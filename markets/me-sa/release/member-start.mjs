// Dedicated Linux service. No registration, migrations, default configuration or CLI secrets.
// The binary, read-only install, trust roots and service account are supplied independently.
import {fileURLToPath,pathToFileURL} from 'node:url'
import {dirname,join,resolve} from 'node:path'
import fs,{lstat,realpath} from 'node:fs/promises'
import {constants} from 'node:fs'
import child from 'node:child_process'
import {fingerprint,insist,readRegular,sha} from './manifest.mjs'
import {authenticateMember} from './member-authorization.mjs'
import {memberSocketAddresses} from './member-socket.mjs'

const root=dirname(dirname(fileURLToPath(import.meta.url)))
const trust='/etc/qiyu-sa-member',secrets='/run/credentials/qiyu-sa-member.service',postgres='/run/qiyu-sa-member-pg'
const roles=['identity','app','ops','worker']

export async function installedMember(directory){
  const {buildDigest,entries}=await fingerprint(directory)
  const sourceRevision=sha(JSON.stringify(entries.filter(([name])=>!name.startsWith('node_modules/'))))
  return {buildDigest,sourceRevision}
}

// Linux POSIX ACL xattr, little-endian v2. The mode's group bits are the ACL
// mask, not proof that group access is restricted. Require all five entries.
function expectedAcl(uid,permission){
  const bytes=Buffer.alloc(44)
  bytes.writeUInt32LE(2)
  const entries=[[1,permission],[2,permission,uid],[4,0],[16,permission],[32,0]]
  for(const [i,[tag,access,id=0xffffffff]] of entries.entries()){
    bytes.writeUInt16LE(tag,4+i*8)
    bytes.writeUInt16LE(access,6+i*8)
    bytes.writeUInt32LE(id,8+i*8)
  }
  return bytes.toString('hex')
}

function accessAcls(paths){
  const query='import os,sys\nfor p in sys.argv[1:]: print(os.getxattr(p,"system.posix_acl_access",follow_symlinks=False).hex())'
  return new Promise((resolve,reject)=>{
    child.execFile('/usr/bin/python3',['-I','-S','-c',query,...paths],
      {env:{},shell:false,timeout:3000,maxBuffer:1024,encoding:'utf8'},(error,stdout,stderr)=>{
        if(error||stderr)reject(Error('CREDENTIAL'))
        else resolve(stdout)
      })
  })
}

const sameCredential=(before,after)=>before&&['dev','ino','ctimeMs','uid','gid','mode','nlink','size']
  .every(field=>before[field]===after[field])

export async function verifyCredentialMount(folder){
  try{
    const uid=process.getuid()
    insist(Number.isInteger(uid)&&uid>0&&uid<0xffffffff&&folder===resolve(folder),'CREDENTIAL')
    const paths=[folder,join(folder,'member.json'),join(folder,'tls.key')]
    const stats=await Promise.all(paths.map(async(path,i)=>{
      const stat=await fs.lstat(path)
      insist(await fs.realpath(path)===path&&(i===0?stat.isDirectory():stat.isFile()&&stat.nlink===1),'CREDENTIAL')
      return stat
    }))
    const direct=stats.every((stat,i)=>stat.uid===process.getuid()&&(stat.mode&0o077)===0&&
      (i===0?[0o500,0o700]:[0o400,0o600]).includes(stat.mode&0o7777))
    if(!direct){
      insist(stats.every((stat,i)=>stat.uid===0&&stat.gid===0&&stat.nlink===(i===0?2:1)&&
        (stat.mode&0o7777)===(i===0?0o550:0o440)),'CREDENTIAL')
      const wanted=[5,4,4].map(access=>expectedAcl(uid,access)).join('\n')+'\n'
      insist(await accessAcls(paths)===wanted,'CREDENTIAL')
      for(const [i,path] of paths.entries())insist(sameCredential(stats[i],await fs.lstat(path)),'CREDENTIAL')
    }
    return {'member.json':stats[1],'tls.key':stats[2]}
  }catch{throw Error('CREDENTIAL')}
}

async function load(folder,file,max=4096,mount){
  const path=join(folder,file),stat=await lstat(path)
  insist(path===await realpath(path)&&stat.isFile()&&stat.nlink===1,'PATH')
  if(folder===secrets){
    insist(sameCredential(mount?.[file],stat)&&stat.size>0&&stat.size<=max,'CREDENTIAL')
    const handle=await fs.open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
    try{
      insist(sameCredential(stat,await handle.stat()),'CREDENTIAL')
      const bytes=await handle.readFile()
      insist(bytes.length===stat.size&&sameCredential(stat,await handle.stat()),'CREDENTIAL')
      return bytes
    }finally{await handle.close()}
  }
  insist(stat.uid===0&&(stat.mode&0o022)===0,'TRUST')
  return readRegular(path,max)
}

export function decodeMemberSecrets(raw){
  const c=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw))
  const labels=['identitySecret','webSecret','modelKey','resendKey','feedbackSecret',...roles]
  insist(c&&Object.getPrototypeOf(c)===Object.prototype&&Object.keys(c).length===labels.length&&
    labels.every(k=>typeof c[k]==='string')&&new Set(Object.values(c)).size===labels.length,'CREDENTIAL')
  insist(roles.every(k=>/^[!-~]{32,256}$/.test(c[k]))&&['identitySecret','webSecret'].every(k=>/^[a-f0-9]{64}$/.test(c[k]))&&
    /^sk-[A-Za-z0-9_-]{24,240}$/.test(c.modelKey)&&/^re_[A-Za-z0-9_-]{12,200}$/.test(c.resendKey)&&
    /^whsec_[A-Za-z0-9+/]{32,128}={0,2}$/.test(c.feedbackSecret),'CREDENTIAL')
  return {identitySecret:Buffer.from(c.identitySecret,'hex'),webSecret:Buffer.from(c.webSecret,'hex'),
    modelKey:c.modelKey,resendKey:c.resendKey,feedbackSecret:c.feedbackSecret,
    passwords:Object.fromEntries(roles.map(k=>[k,c[k]]))}
}

// Keep one session until shutdown. An idle pool can otherwise disappear from
// pg_stat_activity before a maintenance transaction checks for live services.
export async function holdMemberRelease(pool,onLoss){
  const client=await pool.connect()
  let closed=false
  const close=()=>{
    if(closed)return
    closed=true
    client.release(true)
  }
  client.on('error',()=>{if(!closed)onLoss()})
  try{
    const result=await client.query('select pg_try_advisory_lock_shared(7182,42) as held')
    insist(result.rows[0]?.held===true,'MEMBER_MAINTENANCE')
    return close
  }catch(error){close();throw error}
}

async function boot(){
  insist(process.platform==='linux'&&process.getuid()!==0&&process.argv.length===2&&!process.execArgv.length&&
    !Object.keys(process.env).some(k=>/^(PG|NODE_|DATABASE_URL$|OPENAI_|RESEND_|QIYU_|https?_proxy|all_proxy|SSL_CERT_)/i.test(k)),'AMBIENT')
  for(const folder of [trust,root,postgres,secrets]){
    const s=await lstat(folder)
    insist(s.isDirectory()&&await realpath(folder)===resolve(folder)&&(s.mode&0o022)===0,'PATH')
    if(folder===root||folder===trust)insist(s.uid===0,'OWNER')
    if(folder===postgres)insist(s.uid!==process.getuid(),'OWNER')
  }
  const approval=async name=>({key:await load(trust,name+'.pub'),signature:await load(trust,name+'.sig',64)})
  const binding=JSON.parse(await load(trust,'binding.json'))
  const {releaseDigest,realm,ingress,publicRegistration,stories}=authenticateMember({binding,data:await load(trust,'manifest.json'),
    legal:await approval('legal'),release:await approval('release'),installed:await installedMember(root),now:Date.now()})
  const addresses=memberSocketAddresses(ingress,process.env,process.pid)
  if(addresses)for(const name of ['LISTEN_PID','LISTEN_FDS','LISTEN_FDNAMES'])delete process.env[name]
  const cert=await load(trust,'chain.pem',32768)
  const mount=await verifyCredentialMount(secrets)
  const raw=await load(secrets,'member.json',8192,mount)
  insist(binding.credentials===sha(raw)&&binding.certificate===sha(cert),'BINDING')
  const key=await load(secrets,'tls.key',16384,mount)
  const {passwords,...settings}=decodeMemberSecrets(raw)
  const socket=await lstat(join(postgres,'.s.PGSQL.'+binding.dbPort))
  insist(socket.isSocket()&&socket.uid===(await lstat(postgres)).uid,'SOCKET')
  const {default:pg}=await import('pg')
  const {startProductionMemberSite,startSocketMemberSite}=await import('../src/member-site.mjs')
  const {sendMemberHttps}=await import('../src/member-https.mjs')
  const {runRetention,scheduleRetention}=await import('../src/member-retention.mjs')
  const stores={}
  let site,stopping,releaseLease,stopRetention,failed=false
  async function drain(){
    const pending=stopRetention?.()
    try{await site?.close()}catch{failed=true}
    try{await pending}catch{failed=true}
    try{releaseLease?.()}catch{failed=true}
    const results=await Promise.allSettled(Object.values(stores).map(pool=>pool.end()))
    if(failed||results.some(r=>r.status==='rejected'))process.exitCode=2
  }
  const stop=()=>stopping??=drain()
  const lost=()=>{failed=true;if(site)void stop()}
  try{
    for(const role of roles){
      const pool=stores[role]=new pg.Pool({host:postgres,port:binding.dbPort,database:'qiyu_sa_member',
        user:'sa_'+role,password:passwords[role],max:role==='app'?5:role==='ops'?3:2,ssl:false,connectionTimeoutMillis:3000,
        statement_timeout:6000,idle_in_transaction_session_timeout:5000,application_name:'sa-member'})
      pool.on('error',lost)
    }
    releaseLease=await holdMemberRelease(stores.ops,lost)
    insist(!failed,'DATABASE')
    const config={...settings,realm,port:binding.listenPort,releaseDigest,key,cert,stores,send:sendMemberHttps,
      ...(publicRegistration?{publicRegistration:true}:{}),...(stories?{stories:true}:{})}
    site=addresses?await startSocketMemberSite(config,addresses):await startProductionMemberSite(config)
    insist(!failed,'DATABASE')
    stopRetention=scheduleRetention(opts=>runRetention(stores.worker,realm,opts))
    process.once('SIGINT',stop)
    process.once('SIGTERM',stop)
    console.log(addresses?'SA_MEMBER_SOCKET_READY':'SA_MEMBER_LOOPBACK_READY')
  }catch(error){await stop();throw error}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  boot().catch(()=>{console.error('SA_MEMBER_START_REFUSED');process.exitCode=2})
}
