// Only for the disposable, disconnected Linux rollback and retention exercises. The signed
// service handles the user operations. No administrative DML or downstream adapter.
import {randomUUID} from 'node:crypto'
import {lstat,readFile,readdir,realpath} from 'node:fs/promises'
import {setTimeout as wait} from 'node:timers/promises'

const email='member1@example.org',locale='ar-SA',origin='https://me.qualisense.top'
const check=ok=>{if(!ok)throw Error('REFUSED')}
const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value)
const binding=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{43}$/.test(value)
const socket='/run/qiyu-sa-member-pg'
async function isolated(){
  check(process.platform==='linux'&&process.getuid()===0&&process.argv[1]==='/qa/checks/member-linux-inside.mjs'&&
    ['--renew','--retention','--resume'].includes(process.argv[2])&&(await lstat('/.dockerenv')).isFile()&&
    (await readdir('/sys/class/net')).join(',')==='lo'&&
    !Object.keys(process.env).some(k=>/^(PG|DATABASE_URL$|OPENAI_|QIYU_|RESEND_)/i.test(k)))
  const mark='/run/qiyu-sa-exercise',s=await lstat(mark)
  check(s.isFile()&&s.uid===0&&s.nlink===1&&(s.mode&0o022)===0&&s.size<=15&&await realpath(mark)===mark&&
    /^SA_ISOLATED_40\n?$/.test(await readFile(mark,'utf8')))
}
const localServer="current_database()='qiyu_sa_member' and inet_server_addr() is null and current_user=session_user "+
  "and current_setting('listen_addresses')='' "+
  "and current_setting('server_version_num')::int between 160000 and 169999"
const database=localServer+" and current_setting('data_directory')='/var/lib/postgresql/data'"
async function checked(pool,sql,args=[]){
  const {rows}=await pool.query(sql,args)
  check(rows.length===1&&rows[0].ok===true)
  return rows[0]
}
async function openWorker(){
  await isolated()
  check(process.argv[2]==='--renew')
  const path='/run/credentials/qiyu-sa-member.service/member.json',s=await lstat(path)
  check(s.isFile()&&s.uid===15001&&s.nlink===1&&s.size>0&&s.size<=8192&&(s.mode&0o777)===0o400&&
    await realpath(path)===path&&await realpath(socket)===socket&&(await lstat(socket+'/.s.PGSQL.5432')).isSocket())
  const {default:pg}=await import('pg')
  const raw=await readFile(path)
  try{
    // Only the disposable fixture's sa_worker password enters the pool.
    const {worker}=JSON.parse(raw)
    check(/^[0-9a-f]{64}$/.test(worker))
    return new pg.Pool({host:socket,port:5432,database:'qiyu_sa_member',user:'sa_worker',password:worker,ssl:false,
      max:1,connectionTimeoutMillis:4000,statement_timeout:7000,application_name:'sa-isolated-cleanup'})
  }finally{raw.fill(0)}
}

export async function verifyRenewalCleanup({admin,request,inbox,login,restart,crash}={}){
  let phase='ENV',worker,cookie,csrf,display,fixture=false
  const automatic=['--retention','--resume'].includes(process.argv[2]),initialMail=automatic?1:2
  const linux=[],temporary=[]
  const cohort=(count,db=admin)=>checked(db,"select "+database+" and current_user='postgres' "+
    "and exists(select from sa.realm where stage='PRODUCTION' and market='SA' and revision=2) "+
    "and (select count(*)=1 from sa.ops_audit where event='MEMBER_OPEN') "+
    (automatic?"and to_regclass('sa.member_renewals') is null ":
      "and (select count(*)=2 and count(*) filter(where action='ROLLBACK')=1 from sa.member_renewals) ")+
    "and (select count(*)=1 and bool_and(receipt_hash is not null) from sa_luna.charges) "+
    "and (select count(*)=1 from sa.usage_journal) "+
    "and (select count(*)=$1 and count(*) filter(where claimed)=$1-4 from sa.invites) "+
    "and c.original_count=5 and c.remaining_count=$1 and c.remaining_count=m.n and c.remaining_digest=m.digest "+
    "as ok from sa.member_cohort c cross join sa.cohort_measure(null::text) m",[count])
  async function api(label,path,status,payload){
    phase=label
    const headers={'sec-fetch-site':'same-origin',...(cookie?{cookie,'x-sa-display':display}:{})}
    const options={method:'GET',headers,asIs:true}
    if(payload!==undefined){
      options.method='POST'
      options.body=Buffer.from(JSON.stringify(payload))
      Object.assign(headers,{origin:fixture?origin:origin+':18443','content-type':'application/json',
        'content-length':String(options.body.length),'x-csrf-token':csrf,'idempotency-key':randomUUID()})
    }
    const times=fixture?temporary:linux
    const start=performance.now(),res=await request('/me/v1'+path,options)
    times.push(Math.round(performance.now()-start))
    if(res.status!==status){
      if(Number.isInteger(res.status)&&res.status>=100&&res.status<=599)phase+='_HTTP_'+res.status
      throw Error('STATUS')
    }
    check(res.headers['cache-control']==='no-store'&&!res.headers['access-control-allow-origin']&&Buffer.isBuffer(res.body))
    const set=res.headers['set-cookie']
    if(label==='LOGIN'||label==='REAUTH'){
      check(set?.length===1&&/^__Host-me_sa=[\w-]{43}; Path=\/; Secure; HttpOnly; SameSite=Strict$/.test(set[0]))
      const fresh=set[0].split(';')[0]
      check(fresh!==cookie)
      cookie=fresh
    }else if(label==='CLOSE'){
      check(set?.length===1&&set[0]==='__Host-me_sa=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0')
    }else check(!set)
    const raw=res.body.toString('utf8')
    check(!raw.includes(email)&&!raw.includes('labCode')&&(!cookie||!raw.includes(cookie.split('=')[1])))
    const data=JSON.parse(raw)
    check(uuid(data.request_id))
    return data
  }
  async function bootstrap(){
    const data=await api('BOOT','/bootstrap',200)
    check(data.market==='SA'&&binding(data.csrf))
    csrf=data.csrf
  }
  async function exchange(reauth){
    const purpose=reauth?'REAUTH':'LOGIN',offset=initialMail+(reauth?1:0)
    phase=purpose+'_COOLDOWN'
    const {rows}=await admin.query("select greatest(0,coalesce(max(c.created),0)+60000"+
      "-floor(extract(epoch from clock_timestamp())*1000))::int as ms "+
      "from sa.challenges c join sa.members m using(email_key) where m.active and c.purpose=$1",[purpose])
    const ms=rows[0].ms
    check(Number.isInteger(ms)&&ms>=0&&ms<=60000)
    const start=performance.now()
    if(ms)await wait(ms+25)
    const waited=ms?Math.round(performance.now()-start):0
    let proof
    phase=purpose+'_FIXTURE'
    await login(async()=>{
      await isolated()
      check(!fixture&&!proof&&inbox.length===offset)
      fixture=true
      await bootstrap()
      const {id}=await api(purpose+'_ISSUE','/auth/email-challenges',200,{email,locale,reauth})
      check(uuid(id))
      phase=purpose+'_RECEIPT'
      let ready=false
      for(let n=0;n<120&&!ready;n++){
        const result=await admin.query("select c.can_verify and not c.consumed and c.purpose=$2 and m.active "+
          "and c.invite_batch is null and c.session_version=m.session_version and a.outcome='ACCEPTED' "+
          "and a.delivery_message is not null as ok from sa.challenges c join sa.members m using(email_key) "+
          "join sa.mail_attempts a on a.id=c.id where c.id=$1",[id,purpose])
        ready=result.rows.length===1&&result.rows[0].ok===true
        if(!ready)await wait(35)
      }
      const event=inbox[offset],mail=event?.data,code=mail?.text?.match(/\u2066(\d{6})\u2069/)?.[1]
      check(ready&&inbox.length===offset+1&&uuid(event?.id)&&code&&mail.to?.length===1&&mail.to[0]===email&&
        mail.from==='Qiyu <verify@auth.me.qualisense.top>'&&mail.html?.includes('lang="ar-SA" dir="rtl"'))
      proof={id,email,shared:false,code:code.replace(/\d/g,d=>'٠١٢٣٤٥٦٧٨٩'[Number(d)])}
      fixture=false
      phase=purpose+'_RETURN'
    })
    await isolated()
    check(!fixture&&proof)
    const session=await api(purpose,reauth?'/auth/reauth':'/auth/email-sessions',201,proof)
    check(session.market==='SA'&&session.next==='CHAT'&&session.account?.age==='DECLARED'&&session.account.consent===true&&
      binding(session.csrf)&&binding(session.display)&&session.display!==display&&(!reauth||binding(session.reauth_id)))
    csrf=session.csrf
    display=session.display
    return {waited,reauth:session.reauth_id}
  }
  try{
    await isolated()
    check(typeof request==='function'&&typeof login==='function'&&Array.isArray(inbox)&&inbox.length===initialMail)
    check(automatic?typeof restart==='function':restart===undefined)
    phase='INITIAL'
    await cohort(5)
    await checked(admin,"select (select count(*)=1 and bool_and(active) from sa.members) "+
      "and (select count(*)=1 and bool_and(status='OPEN') from sa.accounts) "+
      "and (select count(*)=1 and bool_and(state='COMMITTED') from sa.turns) "+
      "and not exists(select from sa.sessions where not revoked) and not exists(select from sa.receipts) "+
      "and not exists(select from sa.erase_outbox) as ok")
    let cleanup
    if(!automatic){
      phase='WORKER'
      cleanup=(await import('../src/operations.mjs')).cleanup
      phase='WORKER_OPEN'
      worker=await openWorker()
      phase='WORKER_ID'
      // The worker cannot inspect the server's privileged data_directory. Prove
      // the exact connection belongs to the cluster that the admin verified.
      const session=await checked(worker,"select "+localServer+" and current_user='sa_worker' and sa.member_ready() as ok,"+
        "pg_backend_pid() as pid")
      await checked(admin,"select "+database+" and exists(select from pg_stat_activity where pid=$1 "+
        "and datname=current_database() and usename='sa_worker' and client_addr is null "+
        "and application_name='sa-isolated-cleanup') as ok",[session.pid])
    }
    const {waited:loginWaitMs}=await exchange(false)
    const preview='/account-deletion-challenges',close='/account-deletions'
    await api('MISSING_PROOF',preview,403,{locale})
    const {waited:reauthWaitMs,reauth}=await exchange(true)
    const impact=await api('PREVIEW',preview,200,{locale,reauth})
    check(impact.notice==='SA-CLOSE-1'&&impact.locale===locale&&impact.pendingExports===0&&
      Number.isSafeInteger(impact.epoch)&&uuid(impact.challenge))
    const decision={challenge:impact.challenge,epoch:impact.epoch,locale,notice:impact.notice,confirmed:true}
    await api('NOT_CONFIRMED',close,422,{...decision,confirmed:false})
    await checked(admin,'select not exists(select from sa.receipts) as ok')
    let receipt,cleanupMs
    const accept=async db=>{
      receipt=await api('CLOSE',close,202,decision)
      check(binding(receipt.credential)&&uuid(receipt.id)&&receipt.stage==='ACCEPTED'&&
        receipt.downstream==='UNVERIFIED'&&receipt.backup==='UNVERIFIED')
      await api('REVOKED','/state',401)
      cookie=display=undefined
      phase='ACCEPTED'
      await checked(db,"select (select count(*)=1 and bool_and(stage='ACCEPTED' and verified is null "+
        "and id=$1 and submission_digest is not null) from sa.receipts) "+
        "and (select count(*)=1 and bool_and(not active) from sa.members) "+
        "and (select count(*)=1 and bool_and(status='CLOSING') from sa.accounts) "+
        "and not exists(select from sa.sessions where not revoked) as ok",[receipt.id])
      await cohort(5,db)
      await isolated()
      phase='CLEANUP'
      return receipt.id
    }
    if(automatic){
      const {verifyAutomaticRetention}=await import('./member-linux-retention.mjs')
      cleanupMs=await verifyAutomaticRetention({admin,accept,restart,crash})
    }else{
      await accept(admin)
      const start=performance.now()
      check(await cleanup(worker,Date.now())===true)
      cleanupMs=Math.round(performance.now()-start)
      check(await cleanup(worker,Date.now())===false)
    }
    phase='ERASED'
    await cohort(4)
    const empty=['members','sessions','challenges','accounts','threads','turns','consents','personas','delete_checks',
      'candidates','assets','commands','exports','deletion_jobs'].map(name=>'not exists(select from sa.'+name+')')
    await checked(admin,"select "+empty.join(' and ')+" and "+
      "(select count(*)=1 and bool_and(stage='LOCAL_ERASED' and id=$1 and verified is not null) from sa.receipts) "+
      "and (select count(*)=5 and count(distinct destination)=5 and bool_and(scope='account' and request_id=$1 "+
      "and state='WAITING' and attempts=0 and proof is null) from sa.erase_outbox) as ok",[receipt.id])
    await bootstrap()
    const progress=await api('PROGRESS','/rights/receipt-lookup',200,{credential:receipt.credential})
    check(progress.stage==='LOCAL_ERASED'&&progress.downstream==='UNVERIFIED'&&progress.backup==='UNVERIFIED'&&
      binding(progress.credential)&&progress.credential!==receipt.credential&&inbox.length===initialMail+2)
    await api('CONSUMED_RECEIPT','/rights/receipt-lookup',403,{credential:receipt.credential})
    return {loginWaitMs,reauthWaitMs,fixtureRequests:temporary.length,linuxRequests:linux.length,
      linuxMaxMs:Math.max(...linux),fixtureMaxMs:Math.max(...temporary),cleanupMs,newMail:2,
      invites:4,claimed:0,members:0,charges:1,stage:progress.stage,downstreamPending:4,backup:progress.backup,
      oldSessionRejected:true}
  }catch(error){
    if(/^MEMBER_LINUX_RETENTION_[A-Z0-9_]+$/.test(error?.message))throw error
    const state=/^[A-Z0-9]{5}$/.test(error?.code)?'_SQL_'+error.code:''
    throw Error('MEMBER_LINUX_CLEANUP_'+phase+state)
  }finally{
    if(worker)try{await worker.end()}catch{throw Error('MEMBER_LINUX_CLEANUP_DRAIN')}
  }
}
