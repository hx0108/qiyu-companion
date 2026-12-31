// Run only in the network-disabled, disposable Linux 18443 exercise following
// the first login, source-pressure checks and signed renewal. No direct transport.
import {randomUUID} from 'node:crypto'
import {readFile,readdir,stat} from 'node:fs/promises'
import {setTimeout as wait} from 'node:timers/promises'

const email='member1@example.org',locale='ar-SA',origin='https://me.qualisense.top'
const check=ok=>{if(!ok)throw Error('REFUSED')}
const binding=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{43}$/.test(value)
const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value)
async function isolated(){
  check(process.platform==='linux'&&process.getuid()===0&&(await stat('/.dockerenv')).isFile()&&
    (await readdir('/sys/class/net')).join(',')==='lo'&&
    /^SA_ISOLATED_40\n?$/.test(await readFile('/run/qiyu-sa-exercise','utf8')))
}

// Only opaque public IDs, counts and timing are returned. Never fetch a cookie,
// address, message body, proof, receipt or credential from PostgreSQL.
const snapshot=String.raw`select current_database()='qiyu_sa_member' and inet_server_addr() is null
  and current_setting('data_directory')='/var/lib/postgresql/data' and current_user='postgres'
  and r.market='SA' and r.stage='PRODUCTION' and r.revision=2
  and exists(select from sa.switches where id and service and invitations)
  and exists(select from sa.member_renewals)
  and (select count(*)=1 from sa.ops_audit where event='MEMBER_OPEN')
  and (select count(*)=5 and count(*) filter(where claimed)=1 from sa.invites)
  and (select count(*)=1 and bool_and(active) from sa.members)
  and (select count(*)=1 and bool_and(age='DECLARED' and consent and not memory) from sa.accounts)
  and (select count(*)=1 and bool_and(mode='NO_MEMORY' and not erased) from sa.threads)
  and (select count(*)=1 from sa.turns)
  and (select count(*)=1 from sa.usage_journal)
  and (select count(*)=1 and bool_and(receipt_hash is not null) from sa_luna.charges)
  and (select count(*)=$1 and bool_and(revoked) from sa.sessions)
  and (select count(*)=$1 and bool_and(consumed and purpose='LOGIN')
         and count(*) filter(where invite_batch is not null)=1 from sa.challenges)
  and (select count(*)=42 from sa.mail_attempts where outcome='SUPPRESSED')
  and (select count(*)=$1 and bool_and(outcome='ACCEPTED') from sa.mail_attempts where outcome<>'SUPPRESSED')
  as ok, (select count(*)::int from sa.member_renewals) as renewals,
  t.id as turn_id,t.thread as thread_id,c.id as old_challenge,
  greatest(0,c.created+60000-floor(extract(epoch from clock_timestamp())*1000))::int as remaining
  from sa.realm r cross join sa.members m
  join sa.challenges c on c.email_key=m.email_key and c.invite_batch is not null
  join sa.turns t on t.owner=m.owner and t.state='COMMITTED' and not t.erased
  join sa.threads h on h.id=t.thread and h.owner=m.owner
  join sa_luna.charges b on b.attempt=t.usage_key and b.inputs=t.reported_input`

export async function verifyRenewedMember({request,admin,login,inbox}={}){
  let phase='ENV',cookie,csrf,display,challenge,waitMs=0
  const linux=[],fixture=[]
  let active=linux
  const read=async(sql,args)=>{
    const {rows}=await admin.query(sql,args)
    check(rows.length===1&&rows[0].ok===true)
    return rows[0]
  }
  async function api(label,path,status,body){
    phase=label
    const headers={'sec-fetch-site':'same-origin',...(cookie?{cookie,'x-sa-display':display}:{})}
    const options={method:'GET',headers,asIs:true}
    if(body!==undefined){
      options.method='POST'
      options.body=Buffer.from(JSON.stringify(body))
      Object.assign(headers,{origin:active===fixture?origin:origin+':18443','content-type':'application/json',
        'content-length':String(options.body.length),'x-csrf-token':csrf,'idempotency-key':randomUUID()})
    }
    const started=performance.now()
    const res=await request('/me/v1'+path,options)
    active.push(Math.round(performance.now()-started))
    if(res.status!==status){
      if(Number.isInteger(res.status)&&res.status>=100&&res.status<=599)phase+='_HTTP_'+res.status
      throw Error('STATUS')
    }
    check(res.headers['cache-control']==='no-store'&&!res.headers['access-control-allow-origin']&&Buffer.isBuffer(res.body))
    const set=res.headers['set-cookie']
    if(label==='LOGIN'){
      check(set?.length===1&&/^__Host-me_sa=[\w-]{43}; Path=\/; Secure; HttpOnly; SameSite=Strict$/.test(set[0]))
      cookie=set[0].split(';')[0]
    }else if(label==='LOGOUT'){
      check(set?.length===1&&set[0]==='__Host-me_sa=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0')
    }else check(!set)
    const raw=res.body.toString('utf8')
    check(!raw.includes(email)&&!raw.includes('labCode')&&(!cookie||!raw.includes(cookie.split('=')[1])))
    const data=JSON.parse(raw)
    check(uuid(data.request_id))
    return data
  }
  function proof(index,id){
    const event=inbox[index],mail=event?.data,code=mail?.text?.match(/\u2066(\d{6})\u2069/)?.[1]
    check(uuid(id)&&uuid(event?.id)&&code&&mail.to?.length===1&&mail.to[0]===email&&
      mail.from==='Qiyu <verify@auth.me.qualisense.top>'&&mail.html?.includes('lang="ar-SA" dir="rtl"'))
    return {email,id,shared:false,code:code.replace(/\d/g,d=>'٠١٢٣٤٥٦٧٨٩'[Number(d)])}
  }
  try{
    await isolated()
    check(typeof request==='function'&&typeof login==='function'&&typeof admin?.query==='function'&&
      Array.isArray(inbox)&&inbox.length===1)
    phase='BEFORE'
    const before=await read(snapshot,[1])
    const original=proof(0,before.old_challenge)
    check(uuid(before.turn_id)&&uuid(before.thread_id)&&Number.isInteger(before.remaining)&&
      before.remaining>=0&&before.remaining<=60000)
    // A consumed LOGIN still counts towards the same-address, same-purpose
    // 60-second cooldown. Never manufacture a new timestamp or retry a send.
    if(before.remaining){
      phase='COOLDOWN'
      const stamp=performance.now()
      await wait(before.remaining+25)
      waitMs=Math.round(performance.now()-stamp)
    }
    phase='FIXTURE'
    await login(async()=>{
      await isolated()
      check(!challenge&&active===linux&&inbox.length===1)
      active=fixture
      const boot=await api('BOOT_MAIL','/bootstrap',200)
      check(boot.market==='SA'&&binding(boot.csrf))
      csrf=boot.csrf
      const {id}=await api('ISSUE','/auth/email-challenges',200,{email,locale})
      check(uuid(id)&&id!==before.old_challenge)
      phase='SETTLEMENT'
      let ready=false
      for(let i=0;i<120&&!ready;i++){
        const {rows}=await admin.query("select c.can_verify and not c.consumed and c.purpose='LOGIN' "+
          "and c.invite_batch is null and c.session_version=m.session_version and m.active "+
          "and a.outcome='ACCEPTED' and a.delivery_tag is not null and a.delivery_message is not null as ok "+
          "from sa.challenges c join sa.members m using(email_key) join sa.mail_attempts a on a.id=c.id "+
          "where c.id=$1",[id])
        ready=rows.length===1&&rows[0].ok===true
        if(!ready)await wait(35)
      }
      check(ready&&inbox.length===2&&inbox[0].id!==inbox[1].id)
      challenge=proof(1,id)
      active=linux
      phase='SERVICE'
    })
    await isolated()
    check(challenge&&active===linux)
    const boot=await api('BOOT_SITE','/bootstrap',200)
    check(boot.market==='SA'&&binding(boot.csrf)&&boot.ageDeclaration?.version==='SA-18-v1')
    csrf=boot.csrf
    check((await api('OLD_OTP','/auth/email-sessions',422,original)).code==='INVALID')
    const account=await api('LOGIN','/auth/email-sessions',201,challenge)
    check(account.market==='SA'&&account.next==='CHAT'&&account.account?.age==='DECLARED'&&
      account.account.consent===true&&binding(account.display)&&binding(account.csrf)&&account.csrf!==csrf)
    csrf=account.csrf
    display=account.display
    const state=await api('HISTORY','/state',200),room=state.threads?.[0],turn=state.turns?.[0]
    check(state.age==='DECLARED'&&state.consent===true&&state.memory===false&&
      state.personas?.length===1&&state.personas[0].template==='leen'&&
      state.threads?.length===1&&room.id===before.thread_id&&room.mode==='NO_MEMORY'&&
      state.turns?.length===1&&turn.id===before.turn_id&&turn.thread===room.id&&
      turn.body==='ودي أسولف شوي عن يومي.'&&turn.reply==='أنا هنا وأسمعك.')
    const logout=await api('LOGOUT','/auth/logout',200,{scope:'DEVICE'})
    check(logout.scope==='DEVICE'&&uuid(logout.id)&&Number.isSafeInteger(logout.revoked_at))
    // Deliberately retain the old cookie to verify server-side revocation.
    check((await api('REVOKED_STATE','/state',401)).code==='AUTH')
    check((await api('REVOKED_REFRESH','/auth/refresh',401,{})).code==='AUTH')
    phase='AFTER'
    const after=await read(snapshot,[2])
    check(inbox.length===2&&before.turn_id===after.turn_id&&before.thread_id===after.thread_id&&
      before.old_challenge===after.old_challenge&&before.renewals===after.renewals)
    return {waitMs,linuxRequests:linux.length,fixtureRequests:fixture.length,linuxMaxMs:Math.max(...linux),
      fixtureMaxMs:Math.max(...fixture),newMail:1,members:1,invites:5,claimed:1,turns:1,charges:1,
      oldCodeRejected:true,oldSessionRejected:true,logout:true}
  }catch{throw Error('MEMBER_LINUX_RENEW_'+phase)}
}
