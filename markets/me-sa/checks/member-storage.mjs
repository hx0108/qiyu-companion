// Independent local member fixtures. No DSN, operator credential, provider key, or arbitrary Docker target.
import {execFileSync} from 'node:child_process'
import {createHmac,randomBytes,randomUUID} from 'node:crypto'
import {lstat,mkdir,readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import pg from 'pg'
import {one,verifyStores,verifyAgeDeclaration} from '../src/data.mjs'
import {registeredEmailIndex,provisionRegisteredIdentity} from '../src/registered-identity.mjs'
import {lunaReserveNanoUSD} from '../src/luna-runtime.mjs'

const check=(ok,code)=>{if(!ok)throw Error(code)}
const kind='SA_MEMBER_V1',format='014',destination='/var/lib/postgresql/data'
const uuid=id=>typeof id==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)
const imageId=id=>typeof id==='string'&&/^sha256:[0-9a-f]{64}$/.test(id)
const roles=['identity','app','worker','ops'],emails=[1,2,3].map(n=>'member'+n+'@example.org')
const budget=lunaReserveNanoUSD*24
const material=(site,purpose)=>createHmac('sha256',Buffer.from(site.seed,'hex'))
  .update([kind,format,site.id,site.volume,site.image,purpose].join('|')).digest()
const labels=(target,site)=>({'qiyu.environment':'sa-synthetic','qiyu.purpose':target.purpose,
  'qiyu.site':site.id,'qiyu.image':site.image,'qiyu.format':format})
const matches=(actual,expected)=>Object.entries(expected).every(([k,v])=>actual?.[k]===v)
export function memberTarget(run){
  const qa=run!==undefined
  check(!qa||uuid(run),'MEMBER_TARGET')
  const suffix=qa?'qa_'+run:'local_014'
  return Object.freeze({volume:'qiyu_sa_member_'+suffix,container:'qiyu-sa-member-'+suffix,
    purpose:qa?'member-qa':'member-local',qa})
}
export function planMemberVolume(profile,volume,install){
  if(profile===false&&volume===false&&install===true)return 'CREATE'
  if(profile===true&&volume===true&&install===false)return 'ATTACH'
  throw Error('MEMBER_PAIR')
}
function validSite(target,site){
  return site&&Object.keys(site).length===6&&site.kind===kind&&site.format===format&&site.volume===target.volume&&
    uuid(site.id)&&imageId(site.image)&&typeof site.seed==='string'&&/^[a-f0-9]{64}$/.test(site.seed)
}
export function assertMemberVolume(target,site,volume){
  check(validSite(target,site)&&volume?.Name===target.volume&&volume.Scope==='local'&&volume.Driver==='local'&&
    Object.keys(volume.Options??{}).length===0&&matches(volume.Labels,labels(target,site)),'MEMBER_BINDING')
  return true
}
export function assertMemberRoute(target,site,nonce,meta){
  const mount=meta?.mounts?.[0],ports=meta?.ports?.['5432/tcp'],port=ports?.[0]?.HostPort
  check(validSite(target,site)&&uuid(nonce)&&meta?.name==='/'+target.container&&meta.image===site.image&&
    meta.auto===true&&meta.running===true&&matches(meta.labels,{...labels(target,site),'qiyu.nonce':nonce})&&
    meta.mounts?.length===1&&mount?.Type==='volume'&&mount.Name===target.volume&&mount.RW===true&&
    mount.Destination===destination&&Object.keys(meta.ports??{}).length===1&&ports?.length===1&&
    ports[0].HostIp==='127.0.0.1'&&typeof port==='string'&&/^[1-9]\d{3,4}$/.test(port)&&
    Number(port)>=1024&&Number(port)<=65535,'MEMBER_ROUTE')
  return Number(port)
}
export function assertMemberDatabase(mode,row){
  check(row?.db==='qiyu_sa_lab'&&row.role==='postgres'&&row.major===16&&
    (mode==='CREATE'&&row.empty===true&&row.installed===false||
     mode==='ATTACH'&&row.empty===false&&row.installed===true),'MEMBER_DATABASE')
  return true
}

// Only the in-process QA harness can use this facade. No pool, client, credentials or raw PG diagnostics escape.
export function memberReader(pool){
  return Object.freeze({async query(text,values=[]){
    check(typeof text==='string'&&Array.isArray(values)&&/^\s*select\b/i.test(text)&&
      !/;|--|\/\*|\b(?:into|insert|update|delete|truncate|copy|call|set_config|dblink\w*|lo_\w+|pg_(?!postmaster_start_time\b)\w+)\b/i.test(text),
      'MEMBER_READ_ONLY')
    try{
      const c=await pool.connect()
      try{
        await c.query('begin read only')
        const {rows}=await c.query({text,values,queryMode:'extended'})
        return {rows,rowCount:rows.length}
      }finally{
        try{await c.query('rollback')}finally{c.release()}
      }
    }catch{throw Error('MEMBER_READ_FAILED')}
  }})
}

const childEnv=()=>Object.fromEntries(['SystemRoot','WINDIR','PATH','PATHEXT','ProgramFiles','TEMP','TMP',
  'USERPROFILE','LOCALAPPDATA','APPDATA','ProgramData','COMSPEC','PROCESSOR_ARCHITECTURE']
  .filter(k=>process.env[k]).map(k=>[k,process.env[k]]))
function binary(program,args,input,code){
  try{return execFileSync(program,args,{env:childEnv(),input,stdio:['pipe','pipe','pipe'],windowsHide:true,
    timeout:120000,maxBuffer:1048576})}catch{throw Error(code)}
}
const cli=(args,input)=>binary('docker',['--context','desktop-linux',...args],input,'MEMBER_DOCKER').toString().trim()
function localImage(){
  check(process.platform==='win32','MEMBER_WINDOWS_REQUIRED')
  const endpoint=cli(['context','inspect','desktop-linux','--format','{{.Endpoints.docker.Host}}'])
  check(endpoint==='npipe:////./pipe/dockerDesktopLinuxEngine','MEMBER_DOCKER_CONTEXT')
  const image=cli(['image','inspect','--format','{{.Id}}','postgres:16'])
  check(imageId(image),'MEMBER_IMAGE')
  return image
}
const volumeExists=t=>cli(['volume','ls','--filter','name=^'+t.volume+'$','--format','{{.Name}}'])===t.volume
const current=t=>cli(['ps','-a','--no-trunc','--filter','name=^/'+t.container+'$','--format','{{.ID}}'])
const mounted=t=>cli(['ps','-a','--no-trunc','--filter','volume='+t.volume,'--format','{{.ID}}'])
function volumeInfo(target,site){
  const rows=JSON.parse(cli(['volume','inspect',target.volume]))
  check(rows.length===1,'MEMBER_BINDING')
  assertMemberVolume(target,site,rows[0])
}
function provision(target,site){
  check(!current(target)&&!volumeExists(target)&&!mounted(target),'MEMBER_IN_USE')
  const args=Object.entries(labels(target,site)).flatMap(([k,v])=>['--label',k+'='+v])
  check(cli(['volume','create','--driver','local',...args,target.volume])===target.volume,'MEMBER_BINDING')
  volumeInfo(target,site)
}
function inspect(id){
  // Select only public routing metadata. Never request the container environment or command.
  check(/^[a-f0-9]{64}$/.test(id),'MEMBER_ROUTE')
  const template=['{{.Name}}','{{.Image}}','{{.HostConfig.AutoRemove}}','{{.State.Running}}',
    '{{json .Config.Labels}}','{{json .Mounts}}','{{json .NetworkSettings.Ports}}'].join('|')
  const [name,image,auto,running,marks,mounts,ports]=cli(['inspect','--format',template,id]).split('|')
  return {name,image,auto:auto==='true',running:running==='true',labels:JSON.parse(marks),mounts:JSON.parse(mounts),ports:JSON.parse(ports)}
}
function siteFor(target,image){
  return Object.freeze({kind,format,volume:target.volume,image,id:randomUUID(),seed:randomBytes(32).toString('hex')})
}

async function ready(admin,mode){
  // Docker can publish the port before PG is ready. Retry only this first read, never a migration or application call.
  const start=performance.now()
  for(let n=0;;n++){
    try{
      const row=await one(admin,`select current_database() as db,current_user as role,
        current_setting('server_version_num')::int/10000 as major,pg_postmaster_start_time() as started,
        not exists(select from pg_namespace where nspname not in ('public','information_schema')
          and nspname not like 'pg_%') and not exists(select from pg_tables where schemaname='public') as empty,
        to_regclass('sa.registered_site') is not null and to_regclass('sa.login_site') is not null
          and to_regclass('sa_luna.budget') is not null as installed`)
      assertMemberDatabase(mode,row)
      return row.started.toISOString()
    }catch(error){
      const transient=['ECONNREFUSED','ECONNRESET','ETIMEDOUT','57P03','EPIPE'].includes(error.code)||
        ['Connection terminated unexpectedly','Connection terminated due to connection timeout',
         'timeout exceeded when trying to connect'].includes(error.message)
      if(!transient||performance.now()-start>=120000)throw Error('MEMBER_DATABASE')
      await wait(Math.min(1200,400+50*n))
    }
  }
}
const sql=file=>readFile(new URL('../'+file,import.meta.url),'utf8')
async function install(admin,site){
  for(let n=1;n<=14;n++)await admin.query(await sql('db/'+String(n).padStart(3,'0')+'.sql'))
  for(const role of roles){
    const user='sa_'+role
    await admin.query("alter role "+user+" login password '"+material(site,user).toString('hex')+"'")
  }
}
async function bind(admin,site,mode,realm,identitySecret){
  const proof=material(site,'login:'+realm).toString('hex')
  const indices=emails.map(address=>registeredEmailIndex(identitySecret,address,realm))
  const cohort=material(site,'cohort:'+indices.join('|')).toString('hex')
  if(mode==='CREATE'){
    await admin.query('insert into sa.login_site(realm_id,proof,cohort_proof) values($1,$2,$3)',[realm,proof,cohort])
    for(const file of ['db/resend-feedback.sql','src/luna-runtime.sql'])await admin.query(await sql(file))
    const initial=await admin.query(`update sa_luna.budget set enabled=true,limit_nano=$1
      where singleton and realm_id=$2 and not enabled and limit_nano=0 and held_nano=0 and observed_nano=0`,[budget,realm])
    check(initial.rowCount===1,'MEMBER_BUDGET')
    // This transaction is the last installation step. A half-processed volume cannot qualify for reattachment.
    await provisionRegisteredIdentity({admin,secret:identitySecret,emails,batch:'SA-01',expires:Date.now()+86400000})
  }
  const result=await one(admin,`select l.proof=$2 and l.cohort_proof=$3 and l.mode is null and
      b.limit_nano<=$4 and b.held_nano+b.observed_nano<=b.limit_nano and
      not has_function_privilege('sa_ops',to_regprocedure('sa.activate_login(text,text,text[])'),'EXECUTE') and
      not has_table_privilege('sa_identity','sa.invites','INSERT') and
      has_column_privilege('sa_identity','sa.mail_attempts','delivery_tag','UPDATE')
      and not exists(select from sa.invites where not (email_key=any($5::text[])))
      and not exists(select from sa.members where not (email_key=any($5::text[]))) as bound
    from sa.login_site l join sa.registered_site s using(realm_id) join sa_luna.budget b using(realm_id)
    where l.realm_id=$1`,[realm,proof,cohort,budget,indices])
  check(result?.bound===true,'MEMBER_BINDING')
}
async function serve(work,target,site,mode,port,start){
  const pools=[]
  const connect=user=>{
    const pool=new pg.Pool({user,password:material(site,user).toString('hex'),database:'qiyu_sa_lab',
      host:'127.0.0.1',port,ssl:false,max:4,options:'-c search_path=pg_catalog,public',
      connectionTimeoutMillis:3000,statement_timeout:10000,idle_in_transaction_session_timeout:6000,
      application_name:'sa_member_fixture'})
    pools.push(pool)
    return pool
  }
  let runtime
  try{
    try{
      const admin=connect('postgres'),postmasterStartedAt=await ready(admin,mode)
      if(mode==='CREATE')await install(admin,site)
      const stores=Object.fromEntries(roles.map(role=>[role,connect('sa_'+role)]))
      const realm=await verifyStores(stores)
      await verifyAgeDeclaration(stores)
      const identitySecret=material(site,'identity'),webSecret=material(site,'web')
      await bind(admin,site,mode,realm,identitySecret)
      runtime={stores,realm,identitySecret,webSecret,mode,postmasterStartedAt}
      if(target.qa)runtime.admin=memberReader(admin)
      else{await admin.end();pools.shift()}
    }catch(e){
      if(/^MEMBER_[A-Z_]+$/.test(e.message))throw e
      const state=/^[A-Z0-9]{5}$/.test(e.code)?'_'+e.code:''
      throw Error('MEMBER_BOOT'+state)
    }
    return await work({...runtime,startupMs:Math.round(performance.now()-start)})
  }finally{await Promise.all(pools.map(pool=>pool.end()))}
}
async function cycle(work,target,site,mode){
  const start=performance.now(),nonce=randomUUID()
  check(!current(target)&&!mounted(target),'MEMBER_IN_USE')
  volumeInfo(target,site)
  const entry=mode==='CREATE'?
    'set -eu; test -z "$(ls -A "$PGDATA")"; n=0; while [ ! -s /dev/shm/member_ready ]; do n=$((n+1)); [ "$n" -lt 120 ]; sleep 1; done; '+
      'IFS= read -r POSTGRES_PASSWORD < /dev/shm/member_ready; unlink /dev/shm/member_ready; export POSTGRES_PASSWORD; ':
    'set -eu; test "$(cat "$PGDATA/PG_VERSION")" = 16; test -s "$PGDATA/global/pg_control"; '
  const marks=Object.entries({...labels(target,site),'qiyu.nonce':nonce}).flatMap(([k,v])=>['--label',k+'='+v])
  try{
    const id=cli(['run','--rm','--detach','--pull=never','--name',target.container,...marks,'--log-driver','none',
      '--memory','512m','--cpus','1','--mount','type=volume,src='+target.volume+',dst='+destination+',volume-nocopy',
      '-e','POSTGRES_DB=qiyu_sa_lab','-p','127.0.0.1::5432','--entrypoint','/bin/sh',site.image,
      '-c',entry+'exec docker-entrypoint.sh postgres'])
    const port=assertMemberRoute(target,site,nonce,inspect(id))
    volumeInfo(target,site)
    check(mounted(target)===id,'MEMBER_ROUTE')
    if(mode==='CREATE'){
      // Pass only the new setup password through stdin and a private in-memory file, never CLI args or host env.
      cli(['exec','-i',id,'/bin/sh','-c',
        'set -eu; umask 077; cat > /dev/shm/member_boot; mv /dev/shm/member_boot /dev/shm/member_ready'],
        Buffer.from(material(site,'postgres').toString('hex')+'\n'))
    }
    return await serve(work,target,site,mode,port,start)
  }finally{
    const owned=current(target)
    if(owned){
      assertMemberRoute(target,site,nonce,inspect(owned))
      volumeInfo(target,site)
      cli(['stop','--time','20',owned])
      for(let n=0;n<20&&current(target);n++)await wait(150)
      check(!current(target)&&!mounted(target),'MEMBER_CLEANUP')
    }
  }
}

// Only QA targets are deleted, only once, by the invocation that created and validated the random volume.
export async function withMemberVolume(work){
  check(typeof work==='function'&&arguments.length===1,'MEMBER_OPTIONS')
  const target=memberTarget(randomUUID()),site=siteFor(target,localImage())
  provision(target,site)
  let mode='CREATE',active,closed=false
  function open(callback){
    check(!closed&&!active&&typeof callback==='function','MEMBER_IN_USE')
    const currentMode=mode
    // Even a failed install must not re-run its migrations or seed a replacement.
    mode='ATTACH'
    active=cycle(callback,target,site,currentMode).finally(()=>{active=undefined})
    return active
  }
  try{return await work({open})}
  finally{
    closed=true
    try{if(active)await active}finally{
      check(target.qa&&!current(target)&&!mounted(target),'MEMBER_CLEANUP')
      volumeInfo(target,site)
      check(cli(['volume','rm',target.volume])===target.volume&&!volumeExists(target),'MEMBER_CLEANUP')
    }
  }
}

// Separate optional local synthetic fixture. It has no cleanup operation and never reinitializes on failure.
function protect(input,seal){
  const ps=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
  const script="$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;"+
    "$b=New-Object System.IO.MemoryStream;[Console]::OpenStandardInput().CopyTo($b);"+
    "$p=[System.Security.Cryptography.ProtectedData]::"+(seal?'Protect':'Unprotect')+
    "($b.ToArray(),[Text.Encoding]::UTF8.GetBytes('SA_MEMBER_V1_014'),[System.Security.Cryptography.DataProtectionScope]::CurrentUser);"+
    "[Console]::OpenStandardOutput().Write($p,0,$p.Length)"
  return binary(ps,['-NoLogo','-NonInteractive','-NoProfile','-Command',script],input,'MEMBER_PROFILE')
}
async function stat(path){
  try{return await lstat(path)}catch(e){if(e.code==='ENOENT')return null;throw Error('MEMBER_PROFILE')}
}
async function loadProfile(file){
  const entry=await stat(file)
  check(entry?.isFile()&&!entry.isSymbolicLink()&&entry.nlink===1&&entry.size>0&&entry.size<=8192,'MEMBER_PROFILE')
  try{return JSON.parse(protect(await readFile(file),false).toString('utf8'))}catch{throw Error('MEMBER_PROFILE')}
}
export async function withLocalMemberVolume(work,options={}){
  check(typeof work==='function'&&arguments.length<=2&&options&&Object.getPrototypeOf(options)===Object.prototype&&
    Reflect.ownKeys(options).every(k=>k==='install'&&typeof options.install==='boolean'),'MEMBER_OPTIONS')
  const target=memberTarget(),image=localImage(),base=process.env.LOCALAPPDATA
  check(typeof base==='string'&&/^[A-Za-z]:[\\/]/.test(base),'MEMBER_PROFILE')
  const dir=join(base,'Qiyu-SA-Member-014'),file=join(dir,'site.dpapi')
  const folder=await stat(dir)
  check(!folder||folder.isDirectory()&&!folder.isSymbolicLink(),'MEMBER_PROFILE')
  const profile=await stat(file)
  check(Boolean(profile)===Boolean(folder),'MEMBER_PAIR')
  const mode=planMemberVolume(!!profile,volumeExists(target),options.install??false)
  check(!current(target)&&!mounted(target),'MEMBER_IN_USE')
  let site
  if(mode==='CREATE'){
    const fresh=siteFor(target,image)
    const sealed=protect(Buffer.from(JSON.stringify(fresh)),true)
    check(sealed.length>0&&sealed.length<=8192,'MEMBER_PROFILE')
    await mkdir(dir)
    await writeFile(file,sealed,{flag:'wx',mode:0o600})
    site=await loadProfile(file)
    check(validSite(target,site)&&site.id===fresh.id&&site.image===image&&site.seed===fresh.seed,'MEMBER_PROFILE')
    provision(target,site)
  }else{
    site=await loadProfile(file)
    check(validSite(target,site)&&site.image===image,'MEMBER_BINDING')
  }
  return cycle(work,target,site,mode)
}
