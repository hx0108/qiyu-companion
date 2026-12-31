// This is a disposable container driver. Never copy to the runtime tree.
import {spawn,execFileSync} from 'node:child_process'
import {once} from 'node:events'
import {readFile,chmod,writeFile,stat,readdir} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {request as https} from 'node:https'
import {createServer} from 'node:net'
import {Webhook} from 'svix'
import {verifyMemberSources} from './member-source-flow.mjs'
import pg from 'pg'
import {setupLinuxMember} from './member-linux-setup.mjs'
import {verifyLinuxMember} from './member-linux-flow.mjs'
import {decodeMemberSecrets} from '../release/member-start.mjs'
import {startProductionMemberSite} from '../src/member-site.mjs'
import {sha} from '../release/manifest.mjs'
import {saApplicationHost as host} from '../src/site-host.mjs'

const root='/opt/qiyu-sa-member',mount='/run/credentials/qiyu-sa-member.service',trust='/etc/qiyu-sa-member'
const pgOptions={host:'/run/qiyu-sa-member-pg',database:'qiyu_sa_member',port:5432,ssl:false,
  connectionTimeoutMillis:4000,statement_timeout:7000,max:2}
const check=(condition,phase)=>{if(!condition)throw Error('SA_LINUX_'+phase)}
const command=['release/member-start.mjs']
const inbox=[],times=[],resident=[]
let processState,stub,modelCount=0,admin,phase='INIT'
const feedbackMode=process.argv[2]==='--socket-feedback'
const publicMode=process.argv[2]==='--socket-public'
const socketMode=publicMode||feedbackMode||['--socket','--socket-solo','--renew','--retention','--resume'].includes(process.argv[2])
const ready=socketMode?'SA_MEMBER_SOCKET_READY':'SA_MEMBER_LOOPBACK_READY',refused='SA_MEMBER_START_REFUSED'

// This test process stands in for PID 1 in the disposable, networkless PG container.
// Spawn duplicates the two already-bound descriptors. Drop both parent copies immediately.
async function activate(extra,variant){
  const sockets=[]
  try{
    for(const address of ['127.0.0.1','::1']){
      const socket=createServer(stream=>stream.destroy())
      sockets.push(socket)
      socket.listen({host:address,port:18443,exclusive:true,ipv6Only:address==='::1'})
      await once(socket,'listening')
    }
    const descriptors=sockets.map(s=>s._handle.fd)
    check(descriptors.every(fd=>Number.isSafeInteger(fd)&&fd>=3),'DESCRIPTOR')
    if(variant==='reversed')descriptors.reverse()
    const name='qiyu-sa-member-tls'
    return spawn('/usr/bin/setpriv',['--reuid=15001','--regid=15001','--clear-groups','--','/bin/sh','-c',
      'export LISTEN_PID=$$; exec /usr/local/bin/node release/member-start.mjs'],
      {cwd:root,env:{LISTEN_FDS:'2',LISTEN_FDNAMES:name+':'+name,...extra},stdio:['ignore','pipe','pipe',...descriptors]})
  }finally{for(const socket of sockets)socket.close()}
}

async function launch(expected,extra={},variant='normal'){
  check(!processState&&!stub,'OVERLAP')
  const time=performance.now()
  const child=socketMode&&variant!=='missing'?await activate(extra,variant):
    spawn(process.execPath,command,{cwd:root,uid:15001,gid:15001,env:extra,stdio:['ignore','pipe','pipe']})
  let out='',err=''
  const signal=Promise.withResolvers()
  const closed=once(child,'close')
  child.stdout.on('data',chunk=>{out+=chunk;if(out.includes('\n'))signal.resolve()})
  child.stderr.on('data',chunk=>{err+=chunk})
  const timer=setTimeout(()=>{child.kill('SIGKILL')},15000)
  try{
    const result=()=>({out:out.trim(),err:err.trim()})
    processState={child,closed,result}
    if(expected===refused){
      const [code]=await closed
      processState=null
      check(code===2&&!out&&result().err===refused,'REFUSAL')
      return
    }
    await Promise.race([signal.promise,closed])
    check(result().out===ready&&!err&&child.exitCode===null,'BOOT')
    const metrics=await readFile('/proc/'+child.pid+'/status','utf8')
    check(/^Uid:\s+15001\s+15001\s+15001\s+15001$/m.test(metrics)&&/^CapEff:\s+0+$/m.test(metrics),'PROCESS')
    const listeners=(await readFile('/proc/net/tcp','utf8')).trim().split('\n').slice(1).map(line=>line.trim().split(/\s+/))
    const v6=(await readFile('/proc/net/tcp6','utf8')).trim().split('\n').slice(1)
    const listening=listeners.filter(row=>row[3]==='0A')
    if(socketMode){
      const six=v6.map(s=>s.trim().split(/\s+/)).filter(row=>row[3]==='0A')
      check(six.length===1&&six[0][1]==='00000000000000000000000001000000:480B'&&six[0][7]==='0'&&
        listening.length===3&&listening.some(row=>row[1]==='0100007F:480B'&&row[7]==='0')&&
        listening.filter(row=>row[1].startsWith('0100007F:')&&row[7]==='15001').length===2,'SOCKET_LISTEN')
    }else check(listening.length===3&&listening.every(row=>row[1].startsWith('0100007F:')&&Number(row[7])===15001)&&
      listening.some(row=>parseInt(row[1].split(':')[1],16)===17446)&&!v6.some(line=>line.trim().split(/\s+/)[3]==='0A'),'LOOPBACK')
    times.push(Math.round(performance.now()-time))
    resident.push(Number(metrics.match(/^VmRSS:\s+(\d+) kB$/m)?.[1]))
    check(resident.at(-1)>0,'RSS')
  }finally{clearTimeout(timer)}
}
const startService=()=>launch(ready)
async function stopService(){
  const state=processState
  check(state?.child.exitCode===null,'EXITED')
  state.child.kill('SIGTERM')
  const [code]=await state.closed
  processState=null
  check(code===0&&state.result().out===ready&&!state.result().err,'DRAIN')
}
function request(path,{method='GET',headers={},body,localAddress,asIs=false}={}){
  return new Promise((resolve,reject)=>{
    const active=socketMode&&!stub,authority=active?host+':18443':host
    const sent={host:authority,...headers}
    if(!asIs&&active&&sent.origin==='https://'+host)sent.origin='https://'+authority
    const req=https({host:localAddress==='::1'?'::1':'127.0.0.1',localAddress,port:active?18443:17446,method,path,agent:false,servername:host,
      headers:sent,ca:cert,rejectUnauthorized:true,signal:AbortSignal.timeout(12000)},reply=>{
      const data=[],ok=reply.socket.authorized
      reply.on('error',reject)
      reply.on('data',chunk=>data.push(chunk))
      reply.on('end',()=>ok?resolve({headers:reply.headers,status:reply.statusCode,body:Buffer.concat(data)}):reject(Error('TLS')))
    })
    req.on('error',reject)
    req.end(body)
  })
}
async function send(url,init){
  const data=JSON.parse(init.body)
  if(url==='https://api.resend.com/emails'&&data.to?.length===1&&
    (data.to[0]==='member1@example.org'||publicMode&&/^visitor[2-7]@example\.org$/.test(data.to[0])||
      feedbackMode&&['member2@example.org','member3@example.org','member4@example.org'].includes(data.to[0]))){
    const id=randomUUID()
    inbox.push({id,data})
    return Response.json({id})
  }
  check(url==='https://api.openai.com/v1/responses'&&!init.body.includes('@example.org')&&data.store===false&&
    data.model==='gpt-6-luna'&&++modelCount===1,'OUTBOUND')
  return Response.json({id:'resp_'+randomUUID(),model:data.model,status:'completed',
    usage:{input_tokens:110,output_tokens:12,total_tokens:122,input_tokens_details:{cached_tokens:20,cache_write_tokens:10}},
    output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'أنا هنا وأسمعك.'}]}]})
}
let cert,realm
async function startFixture(){
  check(!processState&&!stub,'OVERLAP')
  const {passwords,...settings}=decodeMemberSecrets(await readFile(mount+'/member.json'))
  const stores=Object.fromEntries(Object.entries(passwords).map(([name,password])=>[name,
    new pg.Pool({...pgOptions,password,user:'sa_'+name})]))
  const close=async()=>Promise.all(Object.values(stores).map(pool=>pool.end()))
  try{
    const service=await startProductionMemberSite({...settings,stores,send,realm,cert,key:await readFile(mount+'/tls.key'),
      ...(publicMode?{publicRegistration:true}:{}),port:17446,releaseDigest:sha(await readFile(trust+'/manifest.json'))})
    stub=async()=>{try{await service.close()}finally{await close()}}
  }catch(error){await close();throw error}
}
async function stopFixture(){
  check(stub&&!processState,'NO_FIXTURE')
  const stop=stub
  stub=null
  await stop()
}
async function restartDb(){
  await admin.end()
  admin=null
  execFileSync('/usr/local/bin/gosu',['postgres','/usr/lib/postgresql/16/bin/pg_ctl','restart',
    '-D','/var/lib/postgresql/data','-w','-t','20','-m','fast','-l','/run/qiyu-sa-member-pg/db.log'],
    {timeout:30000,stdio:'ignore'})
  admin=pool()
}
const pool=()=>new pg.Pool({...pgOptions,user:'postgres',max:1})
async function checkFeedback(){
  const {feedbackSecret}=decodeMemberSecrets(await readFile(mount+'/member.json'))
  const {id,data}=inbox[0],tag=data.tags[0].value,signer=new Webhook(feedbackSecret)
  // A valid but unrelated event is acknowledged too. Check the actual attempt and its
  // consumed login challenge after each request without returning any private values.
  const read=async()=>{
    const {rows}=await admin.query(`select m.delivery_state,m.xmin::text as attempt,c.xmin::text as challenge
      from sa.mail_attempts m join sa.challenges c using(id)
      where m.delivery_tag=$1 and m.delivery_message=$2 and m.outcome='ACCEPTED'
        and c.consumed and not exists(select from sa.sessions where not revoked)`,
      [sha('me-sa:resend:tag:'+tag),sha('me-sa:resend:message:'+id.toLowerCase())])
    check(rows.length===1,'FEEDBACK_BINDING')
    return rows[0]
  }
  const unchanged=async(before,code)=>{
    const after=await read()
    check(after.attempt===before.attempt&&after.challenge===before.challenge&&
      after.delivery_state===before.delivery_state,code)
  }
  const packet=(type,receipt=id,label=tag)=>{
    const date=new Date(),name='msg_'+randomUUID().replaceAll('-','')
    const body=Buffer.from(JSON.stringify({type,data:{from:data.from,to:data.to,email_id:receipt,tags:{sa_delivery:label}}}))
    const headers={'content-type':'application/json','content-length':String(body.length),'svix-id':name,
      'svix-timestamp':String(Math.floor(+date/1000)),'svix-signature':signer.sign(name,date,body.toString())}
    return {body,headers}
  }
  const post=({body,headers},localAddress)=>request('/resend/events',{method:'POST',body,headers,localAddress})
  const initial=await read(),delivery=packet('email.delivered')
  check(initial.delivery_state===null,'FEEDBACK_INITIAL')
  const damaged=Buffer.from(delivery.body)
  damaged[delivery.body.indexOf('delivered')]^=1
  check((await post({...delivery,body:damaged},'::1')).status===403,'FEEDBACK_FORGED')
  await unchanged(initial,'FEEDBACK_FORGED_WRITE')
  const wrongTag=(tag[0]==='a'?'b':'a')+tag.slice(1)
  for(const type of ['email.delivered','email.bounced']){
    for(const mismatch of [packet(type,randomUUID()),packet(type,id,wrongTag)]){
      check((await post(mismatch,'127.0.0.1')).status===204,'FEEDBACK_UNRELATED')
      await unchanged(initial,'FEEDBACK_UNRELATED_WRITE')
    }
  }
  check((await post(delivery,'::1')).status===204,'FEEDBACK')
  const delivered=await read()
  check(delivered.delivery_state==='DELIVERED'&&delivered.attempt!==initial.attempt&&
    delivered.challenge===initial.challenge,'FEEDBACK_COMMIT')
  check((await post(delivery,'127.0.0.1')).status===204,'FEEDBACK_REPLAY')
  await unchanged(delivered,'FEEDBACK_REPLAY_WRITE')
  console.log('PASS signed wrong tag and wrong message ignored for delivery and bounce, one PG delivery update, challenge and replay unchanged')
}
async function exercise(){
  check(process.getuid()===0&&(await readdir('/sys/class/net')).join(',')==='lo'&&
    (process.version==='v22.16.0'||process.version==='v22.24.0'&&['--socket-public','--socket-solo'].includes(process.argv[2]))&&
    (await stat('/usr/local/bin/gosu')).isFile(),'ENV')
  const setup=await setupLinuxMember()
  check(setup.listenPort===(socketMode?18443:17446),'SIGNED_PORT')
  cert=setup.cert
  realm=setup.realm
  admin=pool()
  console.log('PASS network disabled, PG16 Unix socket, independent empty database, transient signatures, initial list',publicMode?0:5)
  phase='NEGATIVE'
  if(socketMode){
    await launch(refused,{},'missing')
    await launch(refused,{},'reversed')
    await launch(refused,{LISTEN_FDNAMES:'untrusted:untrusted'})
    console.log('PASS missing, reversed and mislabelled inherited sockets refused')
  }
  await launch(refused,{PGHOST:'untrusted.invalid'})
  await chmod(mount+'/member.json',0o644)
  await launch(refused)
  await chmod(mount+'/member.json',0o400)
  const signature=await readFile(trust+'/legal.sig')
  const damaged=Buffer.from(signature)
  damaged[0]^=1
  await writeFile(trust+'/legal.sig',damaged)
  await launch(refused)
  await writeFile(trust+'/legal.sig',signature)
  console.log('PASS ambient database override, exposed secret mode and mismatched signature each refused with exit 2')
  phase='FIRST_START'
  await startService()
  if(socketMode){
    for(const headers of [{host},{host:host+':443'},{origin:'https://'+host},{origin:'https://'+host+':8443'}])
      check((await request('/',{headers,asIs:true})).status===403,'WRONG_PORT')
  }
  check((await request('/')).status===200&&(await request('/.env')).status===404&&
    (await request('/',{headers:{host:'qualisense.top'}})).status===403,'EDGE')
  console.log('PASS non-root Linux release entry, zero effective capabilities, loopback TLS, exact Host and no private file serving')
  const login=async work=>{
    await stopService()
    await startFixture()
    try{await work()}finally{await stopFixture()}
    await startService()
  }
  if(feedbackMode){
    phase='FEEDBACK'
    const {verifyLinuxFeedback}=await import('./member-linux-feedback.mjs')
    const {feedbackSecret}=decodeMemberSecrets(await readFile(mount+'/member.json'))
    const failedSettlement=async work=>{
      check(processState&&!stub&&inbox.length===2&&modelCount===0,'FEEDBACK_DELIVERY')
      await stopService()
      await startFixture()
      let drain
      try{await work()}finally{
        try{await stopFixture()}catch(error){drain=error.message}
      }
      check(drain==='MEMBER_DRAIN'&&!stub,'FEEDBACK_DRAIN')
      await startService()
    }
    await verifyLinuxFeedback({admin,request,login,inbox,failedSettlement,signer:new Webhook(feedbackSecret)})
    check(processState&&!stub&&inbox.length===4&&modelCount===0,'FEEDBACK_RECOVERY')
    await stopService()
    return
  }
  phase='WORKFLOW'
  if(publicMode)for(const path of ['/ar','/en']){
    const page=await request(path)
    check(page.status===200&&page.headers['content-type'].startsWith('text/html'),'PUBLIC_ASSETS')
  }
  const flow=await verifyLinuxMember({request,startFixture,stopFixture,startService,stopService,admin,inbox})
  check(processState&&!stub&&modelCount===1&&inbox.length===1,'DELIVERY')
  console.log('PASS installed login and logout with simulated delivery and response only',JSON.stringify(flow))
  phase='DB_RESTART'
  await stopService()
  const stamp=async()=>String((await admin.query('select pg_postmaster_start_time()::text startup')).rows[0].startup)
  const before=await stamp()
  await restartDb()
  check(await stamp()!==before,'PG_RESTART')
  await startService()
  check((await request('/me/v1/bootstrap')).status===200,'BOOTSTRAP')
  const {rows}=await admin.query(`select (select count(*)=1 from sa.members) and
    (select count(*)=1 from sa.accounts where age='DECLARED' and consent) and
    (select count(*)=1 from sa.turns where state='COMMITTED') and
    (select count(*)=1 from sa.ops_audit where event='MEMBER_OPEN') and
    (select count(*)=1 from sa_luna.charges where receipt_hash is not null) and
    (select count(*)=${publicMode?1:5} and count(*) filter(where claimed)=1 from sa.invites) and
    not exists(select from sa.sessions where not revoked) as ok`)
  check(rows[0].ok,'DURABILITY')
  if(publicMode){
    phase='PUBLIC_LIMITS'
    await checkFeedback()
    const {verifyPublic}=await import('./public-flow.mjs')
    const exercisePublic=async work=>{
      await stopService()
      await startFixture()
      try{
        await work()
        check((await request('/me/v1/help/safety')).status===200,'HALT_HELP')
      }finally{await stopFixture()}
      await launch(refused)
    }
    await verifyPublic({admin,login:exercisePublic,request,inbox})
    console.log('PASS halted public service retains help and refuses restart')
    return
  }else if(socketMode){
    phase='PRESSURE'
    console.log('PASS direct TLS 18443 source isolation',JSON.stringify(await verifyMemberSources({request,admin})))
    await checkFeedback()
    console.log('PASS synthetic IPv6 signed delivery event, forged body rejected and IPv4 replay acknowledged')
  }
  console.log('PASS database and process restart preserved one account, one claim, one chat, one charge and no active session')
  if(['--retention','--resume'].includes(process.argv[2])){
    phase='RETENTION'
    const {verifyRenewalCleanup}=await import('./member-renewal-cleanup.mjs')
    const crash=process.argv[2]==='--resume'?async()=>{
      const state=processState
      check(!stub&&state?.child.exitCode===null&&state.child.kill('SIGKILL'),'INTERRUPT')
      const [code,signal]=await state.closed
      processState=null
      check(code===null&&signal==='SIGKILL'&&state.result().out===ready&&!state.result().err,'INTERRUPTED')
      return startService
    }:undefined
    const report=await verifyRenewalCleanup({admin,request,inbox,login,crash,restart:async()=>{
      await stopService()
      await startService()
    }})
    check(inbox.length===3&&modelCount===1&&processState&&!stub,'RETENTION')
    console.log('PASS signed automatic erasure and idempotent restart',JSON.stringify(report))
  }
  let verifyHalt
  if(setup.upgrade){
    phase='UPGRADE'
    verifyHalt=await setup.upgrade({request,admin,inbox,startService,stopService,login,
      setCert:value=>{cert=value},refuse:()=>launch(refused)})
    check(inbox.length===4&&modelCount===1&&processState&&!stub,'RELOGIN')
  }
  phase='HALT'
  await admin.query('update sa.switches set service=false,invitations=false where id')
  check((await request('/me/v1/help/safety')).status===200,'HALT_HELP')
  await stopService()
  await launch(refused)
  if(verifyHalt)await verifyHalt()
  console.log('PASS stopped interactions retain help, SIGTERM drains and closed site refuses restart')
}
try{
  await exercise()
  console.log('RUN Linux CLI start_ms',times.join(','),'rss_kib',resident.join(','),'real_delivery 0 real_generation 0')
}
catch(error){
  const code=/^(?:SA_LINUX_|MEMBER_LINUX_)[A-Z0-9_]+$/.test(error?.message)?error.message:'SA_LINUX_'+phase
  console.error('FAIL',code)
  process.exitCode=1
}finally{
  if(processState?.child.exitCode===null)processState.child.kill('SIGKILL')
  if(stub)await stopFixture()
  if(admin)await admin.end()
}
