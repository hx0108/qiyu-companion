// Local-only B2 member environment. Never accepts a DSN, actual mailbox or private-chat transport.
// The sole outbound capability is the explicitly supplied story channel, after both consents.
import {randomBytes,createHash,randomUUID} from 'node:crypto'
import {readFile,mkdir,writeFile,lstat} from 'node:fs/promises'
import {DatabaseSync} from 'node:sqlite'
import {join,resolve} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {once} from 'node:events'
import {one} from '../src/data.mjs'
import {provisionRegisteredIdentity,createRegisteredIdentity} from '../src/registered-identity.mjs'
import {createSaudiApplication} from '../src/sa-application.mjs'
import {saApplicationHost as host} from '../src/site-host.mjs'
import {localRealm} from '../src/isolation.mjs'
import {attachLoginSite} from '../src/login-site.mjs'
import {storyMemberPools} from './story-member-contract.mjs'
import {sweepProfile} from '../src/story/store.mjs'
import {localStoryProxy} from './story-local.mjs'

const runtime=new URL('../../../output/memory-v31-release-6cf69a0e/test-runtime/node_modules/@electric-sql/pglite/dist/index.js',import.meta.url)
const names=['nada','leen','sama','story']
const allowed=new Map(names.map(name=>[name+'@example.test','local-'+name+'@example.org']))
const marker='QIYU_SA_B2_LOCAL_015'
const offline={market:'sa',live:false,generate:async(_,request)=>request.example}
const check=ok=>{if(!ok)throw Error('SA_LOCAL_FIXTURE_REQUIRED')}

async function createDatabase(dir,fresh){
  const {PGlite}=await import(runtime)
  let loadDataDir
  if(fresh){
    const init=await PGlite.create()
    try{
      await init.exec('create database qiyu_sa_lab')
      loadDataDir=await init.dumpDataDir()
    }finally{await init.close()}
  }
  const pg=await PGlite.create({database:'qiyu_sa_lab',...(dir?{dataDir:join(dir,'pg')}:{}),loadDataDir})
  try{
    if(fresh){
      for(let i=1;i<=15;i++)
        await pg.exec(await readFile(new URL('../db/'+String(i).padStart(3,'0')+'.sql',import.meta.url),'utf8'))
    }
    const {admin,stores}=storyMemberPools(pg)
    const {realm_id:realm}=await one(admin,"select realm_id from sa.realm where market='SA' and stage='SYNTHETIC' and current_database()='qiyu_sa_lab'")
    check(realm)
    // An explicit synthetic realm binding permits restarts without storing a key or using any project secrets.
    const synthetic=label=>createHash('sha256').update(JSON.stringify([marker,realm,label])).digest()
    const {proof,cohortProof}=attachLoginSite(stores,{...localRealm,realm},synthetic('login'))
    const identitySecret=synthetic('identity')
    if(fresh){
      await admin.query('insert into sa.login_site(realm_id,proof,cohort_proof) values($1,$2,$3)',[realm,proof,cohortProof])
      await pg.exec(await readFile(new URL('../src/luna-runtime.sql',import.meta.url),'utf8'))
      await provisionRegisteredIdentity({admin,secret:identitySecret,emails:[...allowed.values()],batch:'SA-LOCAL-B2',expires:Date.now()+35*86400000})
      if(dir)await writeFile(join(dir,'fixture'),marker,{flag:'wx'})
    }else check((await one(admin,'select proof from sa.login_site where realm_id=$1',[realm]))?.proof===proof)
    return {pg,stores,realm,identitySecret,admin}
  }catch(error){await pg.close();throw error}
}

export async function startStoryMember({channel=offline,port=41869,dbPath}={}){
  check(typeof dbPath==='string'&&dbPath.trim()&&Number.isInteger(port)&&port>=0&&port<=65535)
  const dir=resolve(dbPath)
  await mkdir(resolve(dir,'..'),{recursive:true})
  let fresh=false
  try{await mkdir(dir);fresh=true}
  catch(error){
    if(error.code!=='EEXIST')throw error
    check(!(await lstat(dir)).isSymbolicLink()&&(await readFile(join(dir,'fixture'),'utf8'))===marker)
    check(!(await lstat(join(dir,'pg'))).isSymbolicLink())
  }
  return runMember({channel,port,dir,fresh})
}

// The single-turn browser checks require a fresh store but no durable copy.
export async function startEphemeralMember(channel=offline){
  return runMember({channel,port:0,dir:null,fresh:true})
}
// The service load check cannot opt into disk, mail, live transport or a DSN.
export async function withFreshStoryStore(work){
  const {pg,stores,admin,realm,identitySecret}=await createDatabase(null,true)
  try{
    await createRegisteredIdentity({stores,realm,secret:identitySecret,mailbox:async()=>{throw Error('LOAD_MAIL_DISABLED')}})
    return await work({pool:stores.app,admin})
  }finally{await pg.close()}
}

// Run only against the fresh synthetic realm. No caller-supplied account,
// credential, database address, mail transport or external client.
export async function withStoryComparisonMembers(work){
  const {pg,stores,admin,realm,identitySecret}=await createDatabase(null,true)
  try{
    const inbox=new Map()
    const auth=await createRegisteredIdentity({stores,realm,secret:identitySecret,
      mailbox:async({id,message})=>{
        const match=message.text.match(/\u2066(\d{6})\u2069/)
        check(match)
        inbox.set(id,match[1])
        return {id,state:'ACCEPTED'}
      }})
    const sessions=[]
    for(const email of [...allowed.values()].slice(0,3)){
      const {id}=await auth.challenge(email,null,{key:randomUUID(),source:'127.0.0.1',locale:'en'})
      check(inbox.has(id))
      const {token}=await auth.login({email,id,code:inbox.get(id)})
      inbox.delete(id)
      sessions.push(token)
    }
    return await work({stores,auth,admin,sessions})
  }finally{await pg.close()}
}
async function runMember({channel,port,dir,fresh}){
  // The OS drops this lease even if a process is terminated without cleanup.
  const lock=new DatabaseSync(dir?join(dir,'lease.sqlite'):':memory:')
  try{lock.exec('BEGIN EXCLUSIVE')}catch(error){lock.close();throw error}
  let app,database,closing,timer,maintenance
  const shutdown=()=>closing??=(async()=>{
    clearTimeout(timer)
    try{await maintenance;await app?.close()}
    finally{
      try{await database?.pg.close()}
      finally{lock.close()}
    }
  })()
  try{
    database=await createDatabase(dir,fresh)
    const {admin,stores,realm,identitySecret}=database
    // Read only the local owner index here. All content access and writes run
    // as sa_app with one bound actor, behind the normal account lock.
    const sweep=async boot=>{
      const {rows}=await admin.query('select owner from sa.story_profiles')
      for(const {owner} of rows)await sweepProfile(stores.app,owner,Date.now(),boot)
    }
    await sweep(true)
    const schedule=()=>{
      if(closing)return
      timer=setTimeout(()=>{
        maintenance=sweep(false).catch(e=>console.error('Story cleanup failed',e.code||e.name)).finally(schedule)
      },15*60*1000)
      timer.unref()
    }
    schedule()
    const inbox=new Map()
    const proxySecret=randomBytes(32)
    const mailbox=async({id,to,message})=>{
      check([...allowed.values()].includes(to))
      const code=message.text.match(/\u2066(\d{6})\u2069/)?.[1]
      check(code)
      inbox.set(id,{to,code,expires:Date.now()+600000})
      return {id,state:'ACCEPTED'}
    }
    // The .test aliases and fixture code never leave this local bridge.
    const exchange=async(body,path)=>{
      const email=allowed.get(body.email)
      check(email)
      if(path.endsWith('email-challenges'))return {...body,email}
      const match=inbox.get(body.id)
      check(body.code==='123456'&&match?.to===email&&match.expires>Date.now())
      check((await one(admin,'select can_verify from sa.challenges where id=$1',[body.id]))?.can_verify)
      return {...body,email,code:match.code}
    }
    const model={config:{QIYU_ME_SA_OPENAI_API_KEY:'sk-'+randomBytes(32).toString('hex')},
      transport:async()=>{throw Error('PRIVATE_TRANSPORT_DISABLED')}}
    app=await createSaudiApplication({host,realm,stores,identitySecret,model,mailbox,proxySecret,webSecret:randomBytes(32),
      storyChannel:channel,storyLocalSession:true,trustedProxy:'127.0.0.1'})
    app.server.listen(0,'127.0.0.1')
    await once(app.server,'listening')
    return await localStoryProxy({port,app:app.server,proxySecret,shutdown,exchange})
  }catch(error){await shutdown();throw error}
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const dbPath=fileURLToPath(new URL('../../../output/story-product/sa-member-offline',import.meta.url))
  const app=await startStoryMember({dbPath})
  console.log('B2 local member · sample dialogue',app.url)
  process.once('SIGINT',()=>app.close())
}
