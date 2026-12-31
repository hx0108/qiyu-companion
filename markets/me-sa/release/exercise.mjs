// Local release acceptance only. No network except the two loopback listeners and one disposable PG16.
import {execFileSync,fork} from 'node:child_process'
import {generateKeyPairSync,sign,randomUUID,randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {mkdtemp,mkdir,readFile,writeFile,unlink,rmdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {request,createServer as http} from 'node:http'
import {createServer as https} from 'node:https'
import {setTimeout as wait} from 'node:timers/promises'
import assert from 'node:assert/strict'
import pg from 'pg'
import {sha,seal,fingerprint} from './manifest.mjs'
import {marker} from './gateway.mjs'

const root=resolve(process.argv[2])
const host='127.0.0.1',db='qiyu_sa_stage',domain='pre.qiyu-example.test'
const files=await fingerprint(root)
assert.ok(files.entries.length>50)
assert.ok(files.entries.every(([file])=>!/\.env|\.test\.|playwright|^(?:test|web|checks|review|db|src|apps|deploy)\/|lab\.mjs|fixture|\.pem|\.key/i.test(file)))
console.log('PASS restricted package',files.buildDigest,files.entries.length,'files')
const docker=(args,options={})=>execFileSync('docker',['--context','desktop-linux',...args],{
  encoding:'utf8',timeout:90000,windowsHide:true,stdio:['ignore','pipe','pipe'],...options}).trim()
const name='qiyu-sa-stage-check-'+randomUUID()
const scratch=await mkdtemp(join(tmpdir(),'qiyu-stage-'))
const trust=join(scratch,'trust'),signatures=join(scratch,'release')
const paths=new Set()
const save=async(base,file,data)=>{
  assert.ok(base===trust||base===signatures)
  const path=join(base,file)
  assert.equal(path,join(scratch,base===trust?'trust':'release',file))
  await writeFile(path,data,{mode:0o600,flag:paths.has(path)?'w':'wx'})
  paths.add(path)
}
const listen=async srv=>{
  srv.listen(0,host)
  await once(srv,'listening')
  return srv.address().port
}
let id,admin,web,processHandle
const stop=async()=>{
  if(!processHandle)return
  const child=processHandle
  if(child.exitCode===null&&child.signalCode===null){
    const done=once(child,'close')
    if(child.connected)child.send('STOP')
    const timer=setTimeout(()=>child.kill(),5500)
    try{await done}finally{clearTimeout(timer)}
  }
  processHandle=undefined
}
async function boot(expected,extra={}){
  const child=fork(join(root,'start.mjs'),[trust,signatures],{cwd:root,silent:true,execArgv:[],
    env:{SystemRoot:process.env.SystemRoot,PATH:process.env.PATH,...extra}})
  processHandle=child
  const state=await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('START_TIMEOUT')),14000)
    const result=v=>{clearTimeout(timer);resolve(v)}
    let diagnostic=''
    child.stderr.on('data',chunk=>{diagnostic+=chunk})
    child.stdout.on('data',chunk=>result(chunk.toString().trim()==='STAGING_RESTRICTED'?'up':'unexpected'))
    child.once('close',code=>result(code===2&&diagnostic.trim()==='STAGE_START_REFUSED'?'refused':'unexpected'))
    child.once('error',reject)
  })
  assert.equal(state,expected)
  if(state==='refused')processHandle=undefined
}
async function exercise(){
  await mkdir(trust)
  await mkdir(signatures)
  const adminPassword=randomBytes(32).toString('hex')
  id=docker(['run','--rm','-d','--pull=never','--name',name,'--label','qiyu.environment=sa-synthetic',
    '--tmpfs','/var/lib/postgresql/data:rw,noexec,nosuid,size=320m','--tmpfs','/tmp:rw,noexec,nosuid,size=16m',
    '--memory','512m','--cpus','1','-e','POSTGRES_PASSWORD','-e','POSTGRES_DB='+db,'-p',host+'::5432','postgres:16'],
    {env:{...process.env,POSTGRES_PASSWORD:adminPassword}})
  assert.match(id,/^[a-f0-9]{64}$/)
  const port=Number(docker(['port',id,'5432/tcp']).match(/^127\.0\.0\.1:(\d+)$/)?.[1])
  assert.ok(port)
  admin=new pg.Pool({host,port,user:'postgres',database:db,password:adminPassword,ssl:false,max:1,connectionTimeoutMillis:3000})
  for(let i=0;;i++){
    try{await admin.query('select 1');break}
    catch{if(i>45)throw Error('POSTGRES_START');await wait(350)}
  }
  // An expected migration error evicts a Pool.query connection. Keep SET and ROLLBACK on one session.
  const session=await admin.connect()
  const q=(sql,values)=>session.query(sql,values)
  releaseSession=()=>session.release()
  const sql=await readFile(join(root,'schema.sql'),'utf8')
  const realm=randomUUID()
  const failSchema=async()=>{
    await assert.rejects(q(sql),/EMPTY_BOUND_SA_STAGE_REQUIRED/)
    await q('rollback')
    assert.equal((await q("select count(*)::int n from pg_roles where rolname='sa_stage_probe'")).rows[0].n,0)
  }
  await failSchema()
  await q("select set_config('qiyu.target_realm',$1,false)",[realm])
  await failSchema()
  await q("comment on database qiyu_sa_stage is 'qiyu:SA:STAGING:"+realm+"'")
  await q('create database occupied')
  await failSchema()
  await q('drop database occupied')
  await q('create table public.unrelated(i int)')
  await failSchema()
  await q('drop table public.unrelated')
  await q(sql)
  await assert.rejects(q(sql),/EMPTY_BOUND_SA_STAGE_REQUIRED/)
  await q('rollback')
  console.log('PASS reject unbound, wrong sentinel, other database, occupied schema and repeated install')
  const rolePassword=randomBytes(32).toString('hex')
  await q("alter role sa_stage_probe login password '"+rolePassword+"'")
  const ssl=(...args)=>docker(['exec','--user','postgres',id,...args])
  const certFor=purpose=>{
    const path='/tmp/'+purpose,subject=purpose+'.'+domain
    ssl('openssl','req','-newkey','rsa:2048','-nodes','-x509','-days','1','-subj','/CN='+subject,
      '-addext','subjectAltName=DNS:'+subject,'-keyout',path+'.key','-out',path+'.pem')
    ssl('chmod','600',path+'.key')
    return ssl('cat',path+'.pem')+'\n'
  }
  const dbCA=certFor('db'),assetCA=certFor('assets')
  await q("alter system set ssl_cert_file='/tmp/db.pem'")
  await q("alter system set ssl_key_file='/tmp/db.key'")
  await q("alter system set ssl='on'")
  await q('select pg_reload_conf()')
  for(let i=0;(await q('show ssl')).rows[0].ssl!=='on';i++){if(i===40)throw Error('TLS_TIMEOUT');await wait(150)}
  const tls={ca:dbCA,servername:'db.'+domain,rejectUnauthorized:true}
  const reader=new pg.Client({host,port,user:'sa_stage_probe',database:db,password:rolePassword,ssl:tls})
  await reader.connect()
  try{
    assert.equal((await reader.query('select enabled from sa_release.boundary')).rows[0].enabled,false)
    await reader.query('set default_transaction_read_only=off')
    await assert.rejects(reader.query('update sa_release.boundary set enabled=false'),{code:'42501'})
    await assert.rejects(reader.query('create table sa_release.forbidden (a text)'),{code:'42501'})
  }finally{await reader.end()}
  console.log('PASS TLS database and minimum read-only grants independent of driver settings')

  let fault='',stamp,binding,assetChecks=0
  web=https({cert:assetCA,key:ssl('cat','/tmp/assets.key')+'\n'},(req,res)=>{
    assetChecks++
    if(req.headers.host!=='assets.'+domain||req.url!=='/.well-known/qiyu-sa/'+stamp+'.json'){
      res.writeHead(404);return res.end()
    }
    if(fault==='redirect'){res.writeHead(302,{location:'https://invalid.invalid/'});return res.end()}
    res.end(fault==='wrong'?'{}':marker(binding,stamp))
  })
  const assetPort=await listen(web)
  const reserve=http()
  const listenPort=await listen(reserve)
  await new Promise(done=>reserve.close(done))
  binding={market:'SA',environment:'STAGING',realm,domain,issuer:'https://'+domain,project:'sa-stg-platform',
    bucket:'sa-stg-public',keyDomain:'sa-stg-vault',dbPort:port,assetPort,listenPort,dbCA:sha(dbCA),assetCA:sha(assetCA)}
  const {publicKey,privateKey}=generateKeyPairSync('ed25519')
  const sourceRevision=sha(JSON.stringify(files.entries.filter(([name])=>!name.startsWith('node_modules/'))))
  const data=Buffer.from(JSON.stringify({market:'SA',environment:'STAGING',releaseId:'sa-stg-local',sourceRevision,
    buildDigest:files.buildDigest,schemaVersion:1,policyVersion:'restricted-1',providerSet:[],contentPack:'disabled',
    evalReport:'incomplete',bindingDigest:seal(binding),issuedAt:Date.now()-60000,expiresAt:Date.now()+3600000}))
  stamp=sha(data)
  await save(trust,'db-ca.pem',dbCA)
  await save(trust,'asset-ca.pem',assetCA)
  await save(trust,'release.pub',publicKey.export({format:'pem',type:'spki'}))
  await save(trust,'db-password',rolePassword)
  await save(trust,'binding.json',JSON.stringify(binding))
  await save(signatures,'manifest.json',data)
  await save(signatures,'manifest.sig',sign(null,data,privateKey))
  const enable=digest=>q('update sa_release.boundary set enabled=true,manifest_hash=$1',[digest])
  await boot('refused')
  await enable(sha('wrong'))
  await boot('refused')
  await enable(stamp)
  await boot('refused',{PGHOST:'localhost'})
  await save(signatures,'manifest.sig',randomBytes(64))
  await boot('refused')
  await save(signatures,'manifest.sig',sign(null,data,privateKey))
  await save(trust,'db-ca.pem',assetCA)
  await boot('refused')
  await save(trust,'db-ca.pem',dbCA)
  fault='wrong'
  await boot('refused')
  fault='redirect'
  await boot('refused')
  fault=''
  console.log('PASS startup refusals for disabled, hash mismatch, ambient PG, signature, CA, asset content and redirect')
  const hit=(path,expected,headers={},method='GET')=>new Promise((done,fail)=>{
    const r=request({host,port:listenPort,path,headers:{host:domain,...headers},method,agent:false,
      signal:AbortSignal.timeout(5000)},res=>{
      let raw=''
      res.on('data',data=>{raw+=data})
      res.on('error',fail)
      res.on('end',()=>{
        try{
          assert.equal(res.statusCode,expected)
          assert.equal(res.headers['cache-control'],'no-store')
          assert.ok(!res.headers['set-cookie']&&!res.headers['access-control-allow-origin'])
          assert.ok(![stamp,realm,adminPassword,rolePassword].some(v=>raw.includes(v)))
          const payload=JSON.parse(raw)
          assert.match(payload.request_id,/^[0-9a-f-]{36}$/)
          done(payload)
        }catch(e){fail(e)}
      })
    })
    r.on('error',fail)
    r.end()
  })
  const ready='/health/ready',bootstrap='/me/v1/bootstrap'
  await boot('up')
  assert.equal((await hit(ready,200)).status,'STAGING_RESTRICTED')
  const first=await hit(bootstrap,200,{origin:binding.issuer})
  assert.deepEqual(first.capabilities,{preview:true,registration:false,chat:false,memory:false,voice:false,payment:false})
  assert.deepEqual(first.locales,['ar-SA','en'])
  for(const [url,name] of [['/','index.html'],['/app.mjs','app.mjs'],['/style.css','style.css'],
    ['/samarna.png','samarna.png'],['/oasis.webp','oasis.webp'],['/scenes.webp','scenes.webp']]){
    const req=request({host,port:listenPort,path:url,headers:{host:domain},agent:false,signal:AbortSignal.timeout(5000)})
    const response=once(req,'response')
    req.end()
    const [res]=await response
    assert.equal(res.statusCode,200)
    assert.equal(res.headers['cache-control'],'no-store')
    const body=[]
    for await(const bytes of res)body.push(bytes)
    assert.deepEqual(Buffer.concat(body),await readFile(join(root,'preview',name)))
  }
  const count=assetChecks
  for(const h of [{host:'wrong.test'},{origin:'https://wrong.test'},{cookie:'sid=synthetic'},{'x-user-id':'x'},
    {authorization:'Bearer synthetic'},{'sec-fetch-site':'cross-site'},{forwarded:'for=127.0.0.1'}])await hit(bootstrap,403,h)
  for(const route of ['/lab.mjs','/api','/me/v1/auth','/me/v1/chat','/lab',bootstrap+'?token=demo'])await hit(route,404)
  await hit(bootstrap,405,{},'POST')
  assert.equal(assetChecks,count)
  console.log('PASS restricted capabilities and 14 rejected requests without upstream access')
  await q('update sa_release.boundary set enabled=false')
  await hit(ready,503)
  await hit(bootstrap,503)
  await hit('/',503)
  await hit('/health/live',200)
  await enable(stamp)
  await hit(ready,200)
  await q('grant update on sa_release.boundary to sa_stage_probe')
  await hit(bootstrap,503)
  await q('revoke update on sa_release.boundary from sa_stage_probe')
  fault='wrong'
  await hit(ready,503)
  fault=''
  await hit(ready,200)
  console.log('PASS live revocation, excess privilege, asset drift and recovery')
  const times=[],before=assetChecks,start=performance.now()
  for(let i=0;i<100;i++){
    const then=performance.now()
    await hit(bootstrap,200)
    times.push(performance.now()-then)
  }
  const elapsed=performance.now()-start
  times.sort((a,b)=>a-b)
  assert.equal(assetChecks-before,100)
  const sessions=(await q("select count(*)::int n from pg_stat_activity where application_name='sa_stage_boundary'")).rows[0].n
  assert.ok(sessions>0&&sessions<=2)
  console.log('MEASURE loopback bootstrap n=100 sequential p50_ms=%s p95_ms=%s max_ms=%s requests_per_s=%s db_sessions=%d',
    ...[times[49],times[94],times[99],100000/elapsed].map(x=>x.toFixed(2)),sessions)
  assert.ok(times[94]<=1000)
  await stop()
  assert.equal((await q("select count(*)::int n from pg_stat_activity where application_name='sa_stage_boundary'")).rows[0].n,0)
  console.log('PASS clean stop and no remaining probe sessions')
}
let releaseSession
function failed(error){
  process.exitCode=1
  const location=String(error.stack).split('\n').filter(line=>line.includes('exercise.mjs:')).map(line=>line.match(/exercise\.mjs:\d+:\d+/)?.[0])
  console.error('FAILED',error.name,/^[A-Z0-9_]+$/.test(error.code)?error.code:'',location)
}
try{await exercise()}catch(error){failed(error)}
finally{
  await stop().catch(failed)
  if(web?.listening)await new Promise(done=>{web.close(done);web.closeAllConnections()})
  releaseSession?.()
  if(admin)await admin.end().catch(failed)
  if(id)try{
    assert.match(id,/^[a-f0-9]{64}$/)
    assert.equal(docker(['inspect','-f','{{.Name}}',id]),'/'+name)
    docker(['stop','--time','3',id])
  }catch(error){failed(error)}
  for(const path of paths)await unlink(path).catch(failed)
  for(const path of [trust,signatures,scratch])await rmdir(path).catch(failed)
  if(!process.exitCode)console.log('PASS disposable environment cleaned')
}
