// Only ever starts a new, locally available image. No host directories or persistent volumes.
import { execFileSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import pg from 'pg'
import {attachLoginSite} from '../src/login-site.mjs'
import {localRealm} from '../src/isolation.mjs'

// The Docker control plane can stall independently of the measured workload.
// Keep timeouts on database statements, service responses and tests independent.
const docker = (args, options={})=>execFileSync('docker',args,{encoding:'utf8',timeout:120000,...options}).trim()
const local=(args,options)=>docker(['--context','desktop-linux',...args],options)
const password=()=>randomBytes(32).toString('hex')
// Both targets are created by this module in a fresh tmpfs. No DSN or existing pool is accepted.
export const withMemberCluster=work=>withFreshCluster('qiyu_sa_member',false,work)
async function withFreshCluster(database,measureStatements,run){
  if (docker(['context','show'])!=='desktop-linux') throw new Error('LOCAL_DOCKER_ONLY')
  const tag = 'qiyu-sa-synthetic-'+randomUUID()
  const adminSecret=password()
  let id
  try{
    id=local(['run','--rm','-d','--pull=never','--name',tag,'--label','qiyu.environment=sa-synthetic',
    '--tmpfs','/var/lib/postgresql/data:rw,noexec,nosuid,size=384m','--memory','512m','--cpus','1',
    '-e','POSTGRES_PASSWORD','-e','POSTGRES_DB='+database,'-p','127.0.0.1::5432','postgres:16',
    ...(measureStatements?['-c','shared_preload_libraries=pg_stat_statements','-c','pg_stat_statements.track_planning=on',
      '-c','pg_stat_statements.save=off','-c','track_io_timing=on']:[])],
      {env:{...process.env,POSTGRES_PASSWORD:adminSecret}})
  }catch(error){
    // On CLI timeout the engine may still have created the exact disposable lab.
    if(error.code==='ETIMEDOUT'){
      const orphan=local(['ps','-a','--no-trunc','--filter','name='+tag,'--filter','label=qiyu.environment=sa-synthetic',
        '--format','{{.ID}} {{.Names}} {{.Image}}'])
      if(orphan){
        const [ref,name,image,...rest]=orphan.split(/\s+/)
        if(!/^[a-f0-9]{64}$/.test(ref)||name!==tag||image!=='postgres:16'||rest.length)throw Error('Container ownership mismatch')
        const info=local(['inspect','--format','{{.Name}} {{.HostConfig.AutoRemove}} {{.State.Status}}',ref])
        if(info==='/'+tag+' true running')local(['stop','--time','3',ref])
        else if(info==='/'+tag+' true created')local(['container','rm',ref])
        else throw Error('Confirm lab state: '+tag)
      }
    }
    throw error
  }
  if (!/^[a-f0-9]{64}$/.test(id)) throw Error('Unexpected container identifier')
  const pools=[]
  try {
    const port=local(['port',id,'5432/tcp']).match(/^127\.0\.0\.1:(\d+)$/)
    if (!port) throw Error('Loopback port required')
    const open=(user,secret)=>{
      const pool=new pg.Pool({user,password:secret,database,host:'127.0.0.1',
        port:Number(port[1]),ssl:false,connectionTimeoutMillis:3000,max:8,
        statement_timeout:6000,idle_in_transaction_session_timeout:5000,application_name:'me-sa-isolated'})
      pools.push(pool)
      return pool
    }
    const admin=open('postgres',adminSecret)
    // A published TCP port can precede PG readiness on a busy Docker Desktop host.
    // Retry only the initial read on this new container. No SQL writes or application calls are replayed.
    const startup=performance.now()
    for(let attempt=0;;attempt++) {
      try {
        const {rows}=await admin.query("select current_database() as db, to_regnamespace('sa') as existing")
        if(rows[0].db!==database || rows[0].existing!==null) throw Error('Not empty')
        if(attempt>0)console.log('PG16 initial ready ms',Math.round(performance.now()-startup),'attempts',attempt+1)
        break
      } catch(error) {
        const pending=['ECONNREFUSED','ECONNRESET','ETIMEDOUT','57P03','EPIPE'].includes(error.code)||
          ['Connection terminated unexpectedly','Connection terminated due to connection timeout','timeout exceeded when trying to connect'].includes(error.message)
        if(!pending||performance.now()-startup>=120000)throw error
        await wait(Math.min(1200,400+attempt*50))
      }
    }
    await run(admin,open,id,tag)
  } finally {
    try { await Promise.all(pools.map(pool=>pool.end())) }
    finally {
      const identity=local(['inspect','--format','{{.Name}}',id])
      if(identity!=='/'+tag) throw Error('Container ownership mismatch')
      local(['stop','--time','3',id])
    }
  }
}

export async function withPG(work,{beforeOutbox,beforeUsage,beforeReview,beforeConsent,beforeReentry,beforePersona,beforeMail,beforeNames,beforeActivity,beforeRestart,beforeReceipt,beforeLogin,beforeDeclaration,siteSeed=randomBytes(32),reviewers=false,measureStatements=false}={}) {
  return withFreshCluster('qiyu_sa_lab',measureStatements,async(admin,open,id,tag)=>{
    const schema=await readFile(new URL('../db/001.sql',import.meta.url),'utf8')
    await admin.query(schema)
    const stores={}
    for(const role of ['identity','app','ops','worker']) {
      const secret=password()
      await admin.query("alter role sa_"+role+" login password '"+secret+"'")
      stores[role]=open('sa_'+role,secret)
    }
    const outbox=await readFile(new URL('../db/002.sql',import.meta.url),'utf8')
    if(beforeOutbox)await beforeOutbox(stores,admin,outbox)
    await admin.query(outbox)
    const usage=await readFile(new URL('../db/003.sql',import.meta.url),'utf8')
    if(beforeUsage)await beforeUsage(stores,admin,usage)
    await admin.query(usage)
    const review=await readFile(new URL('../db/004.sql',import.meta.url),'utf8')
    if(beforeReview)await beforeReview(stores,admin,review)
    await admin.query(review)
    const consent=await readFile(new URL('../db/005.sql',import.meta.url),'utf8')
    if(beforeConsent)await beforeConsent(stores,admin,consent)
    await admin.query(consent)
    const reentry=await readFile(new URL('../db/006.sql',import.meta.url),'utf8')
    if(beforeReentry)await beforeReentry(stores,admin,reentry)
    await admin.query(reentry)
    const persona=await readFile(new URL('../db/007.sql',import.meta.url),'utf8')
    if(beforePersona)await beforePersona(stores,admin,persona)
    await admin.query(persona)
    const mail=await readFile(new URL('../db/008.sql',import.meta.url),'utf8')
    if(beforeMail)await beforeMail(stores,admin,mail)
    await admin.query(mail)
    const names=await readFile(new URL('../db/009.sql',import.meta.url),'utf8')
    if(beforeNames)await beforeNames(stores,admin,names)
    await admin.query(names)
    const activity=await readFile(new URL('../db/010.sql',import.meta.url),'utf8')
    if(beforeActivity)await beforeActivity(stores,admin,activity)
    await admin.query(activity)
    const restart=await readFile(new URL('../db/011.sql',import.meta.url),'utf8')
    if(beforeRestart)await beforeRestart(stores,admin,restart)
    await admin.query(restart)
    const receipt=await readFile(new URL('../db/012.sql',import.meta.url),'utf8')
    if(beforeReceipt)await beforeReceipt(stores,admin,receipt)
    await admin.query(receipt)
    const login=await readFile(new URL('../db/013.sql',import.meta.url),'utf8')
    if(beforeLogin)await beforeLogin(stores,admin,login)
    await admin.query(login)
    const declaration=await readFile(new URL('../db/014.sql',import.meta.url),'utf8')
    if(beforeDeclaration)await beforeDeclaration(stores,admin,declaration)
    await admin.query(declaration)
    const {realm_id:realm}=(await admin.query('select realm_id from sa.realm')).rows[0]
    const {proof,cohortProof}=attachLoginSite(stores,{...localRealm,realm},siteSeed)
    await admin.query('insert into sa.login_site(realm_id,proof,cohort_proof) values($1,$2,$3)',[realm,proof,cohortProof])
    const duty={}
    if(reviewers===true){
      duty.replace=async kind=>{
        if(!['safety','release'].includes(kind))throw Error('UNKNOWN_REVIEWER')
        const role='sa_'+kind+'_review',secret=password()
        await admin.query("alter role "+role+" login password '"+secret+"'")
        await admin.query(`insert into sa.restart_leases(role_name,subject,expires_at) values($1,$2,clock_timestamp()+interval '15 minutes')
          on conflict(role_name) do update set subject=excluded.subject,expires_at=excluded.expires_at`,[role,randomUUID()])
        return open(role,secret)
      }
      for(const kind of ['safety','release'])duty[kind]=await duty.replace(kind)
    }
    if(measureStatements)await admin.query('create extension pg_stat_statements')
    // The recovery harness may only dump the exact disposable instance it was handed.
    const dump=()=>{
      const identity=local(['inspect','--format','{{.Name}} {{index .Config.Labels "qiyu.environment"}} {{.HostConfig.AutoRemove}}',id])
      if(identity!=='/'+tag+' sa-synthetic true')throw Error('SOURCE_MISMATCH')
      try{
        return execFileSync('docker',['--context','desktop-linux','exec','--user','postgres',id,'pg_dump',
          '-U','postgres','-d','qiyu_sa_lab','-n','sa','-Fc','--no-owner','--no-privileges','--exclude-table-data=sa.activity_windows',
          '--exclude-table-data=sa.restart_cases','--exclude-table-data=sa.restart_leases','--exclude-table-data=sa.rights_limits',
          '--exclude-table-data=sa.login_site'],
          {stdio:['ignore','pipe','pipe'],timeout:90000,maxBuffer:32*1024*1024,windowsHide:true})
      }catch{throw Error('SYNTHETIC_DUMP_FAILED')}
    }
    await work(stores,admin,dump,duty)
  })
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const { verify }=await import('./verify-pg.mjs')
  await withPG(verify)
}
