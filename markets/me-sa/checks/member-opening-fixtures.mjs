// Disposable WSL drill only. No privileged SQL writes, no live recipients and no signer export.
import {generateKeyPairSync,randomBytes,sign} from 'node:crypto'
import {chmod,lstat,mkdir,readFile,readdir,realpath,statfs,writeFile} from 'node:fs/promises'

const root='/opt/qiyu-sa-member',socket='/run/qiyu-sa-member-pg',fixtures='/fixtures'
const roles=['identity','app','ops','worker']
const candidate=process.argv[3]==='--candidate-050'
const candidate052=process.argv[3]==='--candidate-052'
const hex=()=>randomBytes(32).toString('hex')
const check=ok=>{if(!ok)throw Error('REFUSED')}
const json=value=>Buffer.from(JSON.stringify(value))
let phase='ISOLATION'

async function isolation(setup){
  check(process.platform==='linux'&&process.getuid()===0&&process.getgid()===0&&
    process.execPath==='/usr/local/bin/node'&&process.argv[1]==='/qa/checks/member-opening-fixtures.mjs'&&
    !process.execArgv.length&&!Object.keys(process.env).length&&(await lstat('/.dockerenv')).isFile())
  const kernel=await readFile('/proc/sys/kernel/osrelease','utf8')
  check(/microsoft/i.test(kernel)&&/wsl/i.test(kernel)&&(await readdir('/sys/class/net')).join(',')==='lo')
  const status=await readFile('/proc/self/status','utf8')
  check(/^NoNewPrivs:\s+1$/m.test(status))
  for(const field of ['CapInh','CapPrm','CapEff','CapBnd','CapAmb'])
    check(new RegExp('^'+field+':[ \\t]+0+$','m').test(status))
  const mounts=(await readFile('/proc/self/mountinfo','utf8')).trim().split('\n').map(line=>line.split(' '))
  for(const path of ['/','/qa',root,socket,fixtures]){
    const entries=mounts.filter(parts=>parts[4]===path)
    const write=path===fixtures&&setup
    check(entries.length===1&&entries[0][5].split(',').includes(write?'rw':'ro'))
    const s=await lstat(path),uid=path===socket?25431:0
    check(await realpath(path)===path&&s.isDirectory()&&s.uid===uid&&s.gid===uid&&(s.mode&0o022)===0)
    if(path===fixtures)check((s.mode&0o7777)===0o700&&(await statfs(path)).type===0x01021994)
    if(path!=='/')check(!mounts.some(parts=>parts[4].startsWith(path+'/')))
  }
  const sock=await lstat(socket+'/.s.PGSQL.5432')
  check(sock.isSocket()&&sock.uid===25431&&sock.gid===25431)
  const mark=fixtures+'/local-only',s=await lstat(mark)
  const marker=candidate052?'qiyu-test-052\n':candidate?'qiyu-test-050\n':'qiyu-test-044\n'
  check(s.isFile()&&s.nlink===1&&s.uid===0&&s.gid===0&&(s.mode&0o022)===0&&s.size===14&&
    await realpath(mark)===mark&&await readFile(mark,'utf8')===marker)
  if(setup)check((await readdir(fixtures)).join(',')==='local-only')
}

function client(pg,user,password){
  return new pg.Client({host:socket,port:5432,database:'qiyu_sa_member',user,password,ssl:false,
    connectionTimeoutMillis:5000,statement_timeout:15000,application_name:'sa-isolated-44',
    options:'-c search_path=pg_catalog -c default_transaction_read_only=on'})
}

async function closedRealm(pg){
  const {inspectClosedMember}=await import('../release/member-database.mjs')
  const {sha}=await import('../release/manifest.mjs')
  const db=client(pg,'postgres',()=>{throw Error('PEER_ONLY')})
  try{
    await db.connect()
    const receipt=await inspectClosedMember(db)
    const {rows}=await db.query("select realm_id as realm from sa.realm where current_setting('transaction_read_only')='on'")
    check(receipt.status==='VERIFIED_CLOSED'&&rows.length===1&&
      sha('qiyu-sa-member:closed-realm:v1:'+rows[0].realm)===receipt.realmDigest)
    return rows[0].realm
  }finally{await db.end()}
}

async function save(name,files){
  const dir=fixtures+'/'+name
  await mkdir(dir,{mode:0o700})
  for(const [file,value] of Object.entries(files)){
    await writeFile(dir+'/'+file,value,{flag:'wx',mode:0o400})
    if(name==='trust')await chmod(dir+'/'+file,0o444)
  }
  if(name==='trust')await chmod(dir,0o755)
}

async function setup(pg){
  phase='CLOSED'
  const realm=await closedRealm(pg)
  phase='ARTIFACT'
  const {testCertificate}=await import('./member-cert.mjs')
  const {decodeMemberSecrets,installedMember}=await import('../release/member-start.mjs')
  const {memberCohort}=await import('../release/member-provision.mjs')
  const {permit}=await import('../review/release.mjs')
  const {hash}=await import('../review/evidence-key.mjs')
  const {sha}=await import('../release/manifest.mjs')
  const {saApplicationHost:domain}=await import('../src/site-host.mjs')
  const {lunaReserveNanoUSD}=await import('../src/luna-runtime.mjs')
  const installed=await installedMember(root)
  if(candidate052){
    // The host verifies both archives against the complete build and fixed 043 inputs.
    // This read-only manifest is confined to /qa/checks and never part of deployment.
    const inventory=JSON.parse(await readFile('/qa/checks/runtime-052.json','utf8'))
    const pkg=JSON.parse(await readFile(root+'/package.json','utf8'))
    check(pkg.name==='qiyu-sa-member'&&pkg.version==='0.3.52'&&inventory.entries.length===121&&
      inventory.entries.some(([name])=>name==='src/pilot-disclosure.mjs')&&
      installed.buildDigest===inventory.buildDigest&&installed.sourceRevision===inventory.sourceRevision&&
      sha(json(inventory.entries))===installed.buildDigest)
  }else if(candidate)check(installed.buildDigest==='e9946497b8d7a016012ccd7407102080d720ad63ccde46e27346b6d9f3fa85bb'&&
    installed.sourceRevision==='133df51894b1b52e0464e9ef3a65617a399c2f20afdcbd1cac147b1429456092')
  else check(installed.buildDigest==='c38325b343cd2497dc94d73f1c89bd13203971c821ae31709a050a792114f853')
  phase='TEST_CERT'
  const {cert,key}=await testCertificate()
  let raw,decoded
  try{
    phase='SYNTHETIC'
    const passwords=Object.fromEntries(roles.map(role=>[role,hex()]))
    passwords.app+="'\\!%$;"
    raw=json({identitySecret:hex(),webSecret:hex(),modelKey:'sk-'+hex(),resendKey:'re_'+hex(),
      feedbackSecret:'whsec_'+randomBytes(32).toString('base64'),...passwords})
    decoded=decodeMemberSecrets(raw)
    const now=Date.now(),stamp=ms=>new Date(now+ms).toISOString().slice(0,19)+'Z'
    const cohort={emails:Array.from({length:5},(_,i)=>'member'+(i+1)+'@example.org'),batch:'SA-44',expires:now+1800000}
    const report={status:'REQUIRES_MANUAL_REVIEW',required:1110,scored:1110,sendAllowed:false,stopKeys:[],synthetic:true}
    const application={...permit(),bundle:'sa-prod-isolated-44',incident:false,spendPercent:0,invited:0,reportHash:hash(report)}
    // Compatibility test only. Even a 052 build uses the full legacy dual-signature
    // synthetic route here. A real independent pilot must supply separate evidence.
    if(candidate052)check(report.synthetic===true&&report.sendAllowed===false&&
      application.items.map(x=>x.name).join(',')==='operator,localLaw,controllerMap,processorContracts,'+
      'transferReview,languageReview,emergencyDirectory,onCall24h,backupOnCall,rightsRehearsal,'+
      'downstreamDeletion,rollback,cappedBudget,G0,G1,H3_FB,externalTestPermit')
    for(const item of application.items)Object.assign(item,{bundle:application.bundle,approved:true,withdrawn:false,
      decisionRef:'fixture-only',revocationRef:'fixture-only',owner:'fixture-a',reviewer:'fixture-b',
      effectiveAt:stamp(-60000),expiresAt:stamp(7200000)})
    const binding={market:'SA',environment:'PRODUCTION',domain,issuer:'https://'+domain,project:'sa-prod-fixture',
      keyDomain:application.bundle,bucket:'BUNDLED',realm,listenPort:18443,dbPort:5432,certificate:sha(cert),
      credentials:sha(raw),ingress:{mode:'SYSTEMD_TLS_V1',addresses:['127.0.0.1']}}
    const data=json({...installed,market:'SA',environment:'PRODUCTION',releaseId:application.bundle,
      schemaVersion:14,providerSet:['resend','gpt-6-luna'],policyVersion:'SA-18-v1',contentPack:sha('synthetic-linux-only'),
      evalReport:hash(report),decisionDigest:hash(application),bindingDigest:sha(json(binding)),
      cohortDigest:memberCohort({...cohort,secret:decoded.identitySecret,realm}).digest,limitNano:lunaReserveNanoUSD*8,
      issuedAt:now-1000,expiresAt:now+3600000})
    const trust={'manifest.json':data,'binding.json':json(binding),'chain.pem':cert}
    for(const kind of ['legal','release']){
      const pair=generateKeyPairSync('ed25519')
      trust[kind+'.pub']=pair.publicKey.export({format:'pem',type:'spki'})
      trust[kind+'.sig']=sign(null,data,pair.privateKey)
    }
    phase='WRITE'
    await save('trust',trust)
    await save('opening',{'application.json':json(application),'report.json':json(report),'cohort.json':json(cohort)})
    await save('private',{'member.json':raw,'tls.key':key})
  }finally{
    key.fill(0);raw?.fill(0);decoded?.identitySecret.fill(0);decoded?.webSecret.fill(0)
  }
}

async function prove(pg){
  phase='CREDENTIAL'
  const {decodeMemberSecrets}=await import('../release/member-start.mjs')
  const dir=fixtures+'/private',path=dir+'/member.json',d=await lstat(dir),s=await lstat(path)
  check(await realpath(path)===path&&d.isDirectory()&&d.uid===0&&d.gid===0&&(d.mode&0o7777)===0o700&&
    s.isFile()&&s.uid===0&&s.gid===0&&s.nlink===1&&(s.mode&0o7777)===0o400&&s.size>0&&s.size<=8192)
  const raw=await readFile(path)
  let decoded
  try{
    decoded=decodeMemberSecrets(raw)
    for(const role of roles){
      phase='SCRAM'
      const user='sa_'+role,db=client(pg,user,decoded.passwords[role])
      try{
        await db.connect()
        const {rows}=await db.query(`select current_database()='qiyu_sa_member' and current_user=$1 and
          session_user=current_user and system_user='scram-sha-256:'||current_user and inet_server_addr() is null
          and current_setting('transaction_read_only')='on' and rolcanlogin and not rolsuper and not rolcreaterole
          and not rolcreatedb and not rolreplication and not rolbypassrls and not rolinherit
          and has_function_privilege(current_user,'sa.member_ready()','EXECUTE') and sa.member_ready()
          as ok from pg_roles where rolname=current_user`,[user])
        check(rows.length===1&&rows[0].ok===true)
      }finally{await db.end()}
      phase='WRONG_PASSWORD'
      const wrong=client(pg,user,hex())
      try{
        const refused=await wrong.connect().then(()=>false,error=>error.code==='28P01')
        check(refused)
      }finally{await wrong.end()}
    }
  }finally{raw.fill(0);decoded?.identitySecret.fill(0);decoded?.webSecret.fill(0)}
}

try{
  const mode=process.argv[2]
  check(process.argv.length===(candidate||candidate052?4:3)&&['--setup','--prove','--journey','--persisted'].includes(mode))
  await isolation(mode==='--setup')
  const {default:pg}=await import('pg')
  if(mode==='--journey'||mode==='--persisted'){
    phase='JOURNEY'
    const {exerciseOpening}=await import('./member-opening-journey.mjs')
    await exerciseOpening(pg,mode==='--persisted')
  }else{
    if(mode==='--setup')await setup(pg)
    else await prove(pg)
    console.log(mode==='--setup'?'MEMBER_OPENING_FIXTURES_READY':'MEMBER_OPENING_ROLES_PROVED')
  }
}catch(error){
  if(/^MEMBER_LINUX_[A-Z0-9_]+$/.test(error.message))phase=error.message
  console.error('MEMBER_OPENING_FIXTURES_REFUSED '+phase)
  process.exitCode=2
}
