// Test-only persistent storage. No real addresses, inherited DSNs or runtime environment keys.
import {randomBytes,randomUUID,createHmac} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {join,isAbsolute} from 'node:path'
import {tmpdir} from 'node:os'
import {lstat,readFile,writeFile,mkdir} from 'node:fs/promises'
import {setTimeout as wait} from 'node:timers/promises'
import pg from 'pg'
import {one,verifyStores} from '../src/data.mjs'
import {idValid} from '../src/content.mjs'
import {localRealm} from '../src/isolation.mjs'
import {attachLoginSite} from '../src/login-site.mjs'

const check=(ok,code)=>{if(!ok)throw Error(code)}
export function returnTarget(testId){
  const qa=testId!==undefined
  check(!qa||idValid(testId),'RETURN_TARGET')
  const suffix=qa?'qa_'+testId:'local_v1'
  const names={volume:'qiyu_sa_return_'+suffix,container:'qiyu-sa-return-'+suffix,purpose:qa?'return-qa':'return-mail'}
  if(process.platform!=='win32')return names
  const base=qa?tmpdir():process.env.LOCALAPPDATA
  check(base&&isAbsolute(base)&&/^[A-Za-z]:[\\/]/.test(base),'RETURN_TARGET')
  const dir=join(base,'Qiyu-SA-Mail-'+suffix)
  return {...names,dir,file:join(dir,'site.dpapi')}
}
export function planReturn(profile,volume){
  if(profile===false&&volume===false)return 'CREATE'
  if(profile===true&&volume===true)return 'RESUME'
  throw Error('RETURN_PAIR')
}
export function acceptVolume(target,site,volume){
  check(site&&site.kind==='SA_MAIL_V1'&&site.format==='013'&&Object.keys(site).length===5&&
    site.volume===target.volume&&idValid(site.id)&&typeof site.seed==='string'&&/^[a-f0-9]{64}$/.test(site.seed)&&
    volume?.Name===target.volume&&volume.Driver==='local'&&volume.Scope==='local'&&
    Object.keys(volume.Options??{}).length===0&&volume.Labels?.['qiyu.environment']==='sa-synthetic'&&
    volume.Labels['qiyu.purpose']===target.purpose&&volume.Labels['qiyu.site']===site.id,'RETURN_BINDING')
  return true
}
export function assertRoute(target,site,nonce,meta){
  const ports=meta.ports?.['5432/tcp'],mount=meta.mounts?.[0]
  check(meta.name==='/'+target.container&&meta.auto===true&&meta.site===site.id&&meta.nonce===nonce&&
    meta.mounts?.length===1&&mount?.Name===target.volume&&mount.Type==='volume'&&mount.RW===true&&
    mount.Destination==='/var/lib/postgresql/data'&&Object.keys(meta.ports??{}).length===1&&
    ports?.length===1&&ports[0].HostIp==='127.0.0.1'&&/^[1-9]\d{3,4}$/.test(ports[0].HostPort)&&
    Number(ports[0].HostPort)<=65535,'RETURN_ROUTE')
  return Number(ports[0].HostPort)
}
const safeEnv=()=>Object.fromEntries(['SystemRoot','WINDIR','PATH','PATHEXT','ProgramFiles','TEMP','TMP','USERPROFILE',
  'LOCALAPPDATA','APPDATA','ProgramData','COMSPEC','PROCESSOR_ARCHITECTURE'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]))
function binary(program,args,input,code){
  try{
    return execFileSync(program,args,{env:safeEnv(),stdio:['pipe','pipe','pipe'],input,windowsHide:true,timeout:90000,maxBuffer:1048576})
  }catch{throw Error(code)}
}
const docker=(...args)=>binary('docker',['--context','desktop-linux',...args],undefined,'RETURN_DOCKER').toString().trim()
function protect(bytes,seal){
  // Bind the random site secret to the current Windows user. Binary in/out only, no key arguments.
  const ps=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
  const script="$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;"+
    "$b=New-Object System.IO.MemoryStream;[Console]::OpenStandardInput().CopyTo($b);"+
    "$p=[System.Security.Cryptography.ProtectedData]::"+(seal?'Protect':'Unprotect')+
    "($b.ToArray(),[Text.Encoding]::UTF8.GetBytes('SA_MAIL_V1'),[System.Security.Cryptography.DataProtectionScope]::CurrentUser);"+
    "[Console]::OpenStandardOutput().Write($p,0,$p.Length)"
  return binary(ps,['-NoLogo','-NonInteractive','-NoProfile','-Command',script],bytes,'RETURN_PROFILE')
}
async function stat(path){
  try{return await lstat(path)}catch(e){if(e.code==='ENOENT')return null;throw Error('RETURN_PROFILE')}
}
async function readProfile(target){
  const file=await stat(target.file)
  check(file?.isFile()&&!file.isSymbolicLink()&&file.nlink===1&&file.size>0&&file.size<=8192,'RETURN_PROFILE')
  try{return JSON.parse(protect(await readFile(target.file),false).toString())}
  catch{throw Error('RETURN_PROFILE')}
}
function volumeInfo(target){
  const info=JSON.parse(docker('volume','inspect',target.volume))
  check(info.length===1,'RETURN_BINDING')
  return info[0]
}
async function provision(target){
  const dir=await stat(target.dir)
  check(!dir||dir.isDirectory()&&!dir.isSymbolicLink(),'RETURN_PROFILE')
  const exists=docker('volume','ls','--filter','name=^'+target.volume+'$','--format','{{.Name}}')
  check(!exists||exists===target.volume,'RETURN_BINDING')
  const mode=planReturn(!!await stat(target.file),!!exists)
  if(mode==='CREATE'){
    check(!dir,'RETURN_PAIR')
    const site={kind:'SA_MAIL_V1',volume:target.volume,id:randomUUID(),format:'013',seed:randomBytes(32).toString('hex')}
    const sealed=protect(Buffer.from(JSON.stringify(site)),true)
    check(sealed.length>0&&sealed.length<=8192,'RETURN_PROFILE')
    await mkdir(target.dir)
    await writeFile(target.file,sealed,{flag:'wx',mode:0o600})
    const saved=await readProfile(target)
    check(saved.id===site.id&&saved.seed===site.seed,'RETURN_PROFILE')
    docker('volume','create','--driver','local','--label','qiyu.environment=sa-synthetic','--label',
      'qiyu.purpose='+target.purpose,'--label','qiyu.site='+site.id,target.volume)
  }
  const site=await readProfile(target)
  acceptVolume(target,site,volumeInfo(target))
  return {site,mode}
}
function inspect(id){
  const template=['{{.Name}}','{{.HostConfig.AutoRemove}}','{{index .Config.Labels "qiyu.site"}}',
    '{{index .Config.Labels "qiyu.nonce"}}','{{json .Mounts}}','{{json .NetworkSettings.Ports}}'].join('|')
  const [name,auto,site,nonce,mounts,ports]=docker('inspect','--format',template,id).split('|')
  return {name,auto:auto==='true',site,nonce,mounts:JSON.parse(mounts),ports:JSON.parse(ports)}
}
const roles=['identity','app','worker','ops']
const paths=Array.from({length:13},(_,i)=>new URL('../db/'+String(i+1).padStart(3,'0')+'.sql',import.meta.url))
const material=(site,label)=>createHmac('sha256',Buffer.from(site.seed,'hex')).update('return-sa-v1|'+site.id+'|'+label).digest()
async function serve(work,site,mode,port){
  const derive=label=>material(site,label)
  const pools=[]
  const open=user=>{
    const pool=new pg.Pool({host:'127.0.0.1',port,database:'qiyu_sa_lab',user,password:derive(user).toString('hex'),
      ssl:false,max:4,connectionTimeoutMillis:3000,idle_in_transaction_session_timeout:6000,statement_timeout:7000,
      application_name:'sa_local_return'})
    pools.push(pool)
    return pool
  }
  try{
    const create=mode==='CREATE'
    const ready=open(create?'postgres':'sa_identity')
    for(let n=0;;n++){
      try{
        const row=await one(ready,"select current_database() as name, current_setting('server_version_num')::int as version")
        check(row.name==='qiyu_sa_lab'&&Math.floor(row.version/10000)===16,'RETURN_DATABASE')
        break
      }catch(e){
        if(!['ECONNRESET','ECONNREFUSED','57P03','EPIPE','08006'].includes(e.code)&&
           !/connection terminated|timeout|closed unexpectedly/i.test(e.message)||n>=60)throw Error('RETURN_DATABASE')
        await wait(500)
      }
    }
    if(create){
      for(const path of paths)await ready.query(await readFile(path,'utf8'))
      for(const role of roles){
        const user='sa_'+role
        await ready.query("alter role "+user+" login password '"+derive(user).toString('hex')+"'")
      }
    }
    const stores=Object.fromEntries(roles.map(r=>[r,!create&&r==='identity'?ready:open('sa_'+r)]))
    const realm=await verifyStores(stores)
    const {proof,cohortProof}=attachLoginSite(stores,{...localRealm,realm},derive('site'))
    if(create){
      await ready.query('insert into sa.login_site(realm_id,proof,cohort_proof) values($1,$2,$3)',[realm,proof,cohortProof])
      await ready.end()
      pools.shift()
    }
    return await work(stores,mode)
  }finally{await Promise.all(pools.map(p=>p.end()))}
}

// A second invocation cannot open the same data directory. Only this run owns the random nonce.
function current(target){
  return docker('ps','-a','--no-trunc','--filter','name=^/'+target.container+'$','--format','{{.ID}}')
}
function closeOwned(target,site,nonce){
  const id=current(target)
  if(!id)return
  check(/^[a-f0-9]{64}$/.test(id),'RETURN_CLEANUP')
  const meta=inspect(id)
  if(meta.nonce!==nonce)return
  check(meta.name==='/'+target.container&&meta.site===site.id&&meta.auto,'RETURN_CLEANUP')
  docker('stop','--time','20',id)
  check(!current(target),'RETURN_CLEANUP')
}
export async function withReturnSite(work,testId){
  check(process.platform==='win32','RETURN_WINDOWS_REQUIRED')
  const target=returnTarget(testId)
  check(!current(target),'RETURN_IN_USE')
  const image=docker('image','inspect','--format','{{.Id}}','postgres:16')
  check(/^sha256:[0-9a-f]{64}$/.test(image),'RETURN_IMAGE')
  const {site,mode}=await provision(target)
  const nonce=randomUUID()
  const entry=mode==='CREATE'?
    'set -eu; test ! -e "$PGDATA/PG_VERSION"; n=0; while [ ! -s /dev/shm/sa_ready ]; do n=$((n+1)); [ "$n" -lt 120 ]; sleep 1; done; '+
      'IFS= read -r POSTGRES_PASSWORD < /dev/shm/sa_ready; unlink /dev/shm/sa_ready; export POSTGRES_PASSWORD; ':
    'set -eu; test "$(cat "$PGDATA/PG_VERSION")" = 16; '
  try{
    const id=docker('run','--rm','--detach','--pull=never','--name',target.container,'--label','qiyu.environment=sa-synthetic',
      '--label','qiyu.site='+site.id,'--label','qiyu.nonce='+nonce,'--log-driver','none','--memory','512m','--cpus','1',
      '--mount','type=volume,src='+target.volume+',dst=/var/lib/postgresql/data','-e','POSTGRES_DB=qiyu_sa_lab',
      '-p','127.0.0.1::5432','--entrypoint','/bin/sh',image,'-c',entry+'exec docker-entrypoint.sh postgres')
    check(/^[0-9a-f]{64}$/.test(id),'RETURN_ROUTE')
    const port=assertRoute(target,site,nonce,inspect(id))
    acceptVolume(target,site,volumeInfo(target))
    if(mode==='CREATE'){
      binary('docker',['--context','desktop-linux','exec','-i',id,'/bin/sh','-c',
        'set -eu; umask 077; cat > /dev/shm/sa_boot; mv /dev/shm/sa_boot /dev/shm/sa_ready'],
        Buffer.from(material(site,'postgres').toString('hex')+'\n'),'RETURN_BOOT')
    }
    return await serve(work,site,mode,port)
  }finally{closeOwned(target,site,nonce)}
}

// Deliberately excludes the interactive site. Used only for a random test fixture created in this run.
export async function verifiedTestFixture(testId){
  check(process.platform==='win32'&&idValid(testId),'RETURN_TARGET')
  const target=returnTarget(testId)
  const site=await readProfile(target)
  acceptVolume(target,site,volumeInfo(target))
  check(!current(target),'RETURN_IN_USE')
  return {volume:target.volume,dir:target.dir,file:target.file}
}
