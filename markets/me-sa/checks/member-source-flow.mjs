// Run only inside the disconnected Linux exercise, after the signed-out member flow.
// The supplied TLS client selects the source by binding its socket, never by setting a header.
import {randomBytes,randomUUID} from 'node:crypto'
import {readFile,readdir} from 'node:fs/promises'

const first='127.0.0.2',second='127.0.0.3',ipv6='::1'
const email='source-check@example.org',origin='https://me.qualisense.top:18443'
const challenge='/auth/email-challenges',payload={email,locale:'ar-SA'}
const token=()=>randomBytes(32).toString('base64url')
const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value)
const check=value=>{if(!value)throw Error('REFUSED')}

// Only aggregate statements leave PG. No address, digest, recipient, cookie or credential leaves the test.
const baseline=`select current_database()='qiyu_sa_member' and inet_server_addr() is null and
  current_setting('data_directory')='/var/lib/postgresql/data' and market='SA' and stage='PRODUCTION'
  and exists(select from sa.switches where id and service and invitations)
  and (select count(*)=5 and count(*) filter(where claimed)=1 from sa.invites)
  and (select count(*)=1 from sa.members) and not exists(select from sa.sessions where not revoked)
  and (select count(*)=1 and bool_and(consumed) from sa.challenges)
  and (select count(*)=1 and bool_and(outcome='ACCEPTED') from sa.mail_attempts where outcome<>'SUPPRESSED')
  and (select count(*)=$1 from sa.mail_attempts) as ok,
  (select count(*) from sa.usage_journal) as usage_count,(select count(*) from sa_luna.charges) as charge_count
  from sa.realm`
const pressure=`with expected as (
    select * from unnest($1::uuid[]) with ordinality as e(id,n)
  ), suppressed as (
    select m.*,e.n from expected e join sa.mail_attempts m using(id)
  ) select count(*)=42 and count(distinct id)=42 and count(distinct request_key)=42
    and count(distinct source_key)=3 and count(distinct source_key) filter(where n<=40)=1
    and count(distinct recipient_key)=1 and count(distinct payload_key)=1
    and not exists(select from sa.mail_attempts a join suppressed b using(source_key) where a.outcome='ACCEPTED')
    and not exists(select from sa.challenges join suppressed using(id))
    and bool_and(outcome='SUPPRESSED' and delivery_tag is null and delivery_state is null and delivery_message is null
      and source_key ~ '^[0-9a-f]{64}$' and recipient_key ~ '^[0-9a-f]{64}$'
      and payload_key ~ '^[0-9a-f]{64}$' and request_key ~ '^[0-9a-f]{64}$'
      and source_key not in (recipient_key,payload_key,request_key)
      and to_jsonb(suppressed)::text !~ '(@|127[.]0[.]0[.]|::1)'
      and created>extract(epoch from clock_timestamp())*1000-3600000) as ok from suppressed`

export async function verifyMemberSources({request,admin}){
  let phase='ENV',csrf
  const elapsed=[],ids=[],firstKey=randomUUID()
  async function data(sql,args){
    const {rows}=await admin.query(sql,args)
    check(rows.length===1&&rows[0].ok===true)
    return rows[0]
  }
  async function api(label,localAddress,path,status,body,extra={},key=randomUUID()){
    phase=label
    const headers={'sec-fetch-site':'same-origin'}
    const options={method:'GET',localAddress,headers}
    if(body!==undefined){
      options.method='POST'
      options.body=Buffer.from(JSON.stringify(body))
      Object.assign(headers,{origin,'content-type':'application/json','content-length':String(options.body.length),
        'idempotency-key':key,'x-csrf-token':csrf})
    }
    Object.assign(headers,extra)
    const start=performance.now()
    const reply=await request('/me/v1'+path,options)
    elapsed.push(performance.now()-start)
    if(reply.status!==status){
      if(Number.isInteger(reply.status)&&reply.status>=100&&reply.status<=599)phase+='_HTTP_'+reply.status
      throw Error('STATUS')
    }
    check(reply.headers['cache-control']==='no-store'&&!reply.headers['set-cookie']&&
      !reply.headers['access-control-allow-origin']&&Buffer.isBuffer(reply.body))
    const raw=reply.body.toString('utf8')
    check(!raw.includes(email)&&!raw.includes('labCode')&&!raw.includes(key)&&!raw.includes('127.0.0.')&&!raw.includes('::1'))
    const result=JSON.parse(raw)
    if(status===429)check(result.code==='LIMIT'&&result.recovery==='RETRY_LATER'&&result.retry_after>0&&
      reply.headers['retry-after']===String(result.retry_after))
    else check(!reply.headers['retry-after'])
    if(label==='SPOOF')check(result.code==='DENIED'&&Object.keys(result).length===1)
    else check(uuid(result.request_id))
    return result
  }
  async function issue(address,key){
    const result=await api('ISSUE_'+(ids.length+1),address,challenge,200,payload,{},key)
    check(uuid(result.id)&&Number.isSafeInteger(result.expires)&&result.expires>Date.now()&&
      Object.keys(result).sort().join(',')==='expires,id,request_id'&&!ids.includes(result.id))
    ids.push(result.id)
    return result
  }
  try{
    check(process.platform==='linux'&&(await readdir('/sys/class/net')).join(',')==='lo'&&
      /^SA_ISOLATED_40\n?$/.test(await readFile('/run/qiyu-sa-exercise','utf8')))
    phase='BEFORE'
    const before=await data(baseline,[1])
    const boot=await api('BOOT',first,'/bootstrap',200)
    check(boot.market==='SA'&&/^[A-Za-z0-9_-]{43}$/.test(boot.csrf))
    csrf=boot.csrf
    const initial=await issue(first,firstKey)
    for(let n=1;n<40;n++)await issue(first)
    await api('LIMIT_41',first,challenge,429,payload)
    // A retry with the identical key returns the original opaque receipt without reserving again.
    const replay=await api('REPLAY',first,challenge,200,payload,{},firstKey)
    check(replay.id===initial.id&&replay.expires===initial.expires)
    const spoof=[{'x-forwarded-for':second},{forwarded:'for='+second+';proto=https'},{'x-real-ip':second},
      {'x-forwarded-proto':'https'},{'x-sa-proxy':token()},{via:'1.1 example.org'}]
    for(const header of spoof)await api('SPOOF',first,challenge,403,payload,header)
    await issue(second)
    await issue(ipv6)
    const help=await api('HELP',first,'/help/safety',200)
    check(help.chatRequired===false&&help.contact===false)
    check((await api('BOOT_AFTER',first,'/bootstrap',200)).market==='SA')
    const invalid={'x-sa-display':token(),cookie:'__Host-me_sa='+token()}
    check((await api('INVALID_SESSION',first,'/state',401,undefined,invalid)).code==='AUTH')
    check((await api('INVALID_CSRF',second,challenge,403,payload,{'x-csrf-token':token()})).code==='DENIED')
    // An opaque success for an unknown address must never become a usable login challenge.
    const attempt={email,id:initial.id,code:'000000',shared:false}
    check((await api('SUPPRESSED_LOGIN',first,'/auth/email-sessions',422,attempt)).code==='INVALID')
    phase='AFTER'
    const after=await data(baseline,[ids.length+1])
    check(before.usage_count===after.usage_count&&before.charge_count===after.charge_count)
    phase='DIGESTS'
    await data(pressure,[ids])
    elapsed.sort((a,b)=>a-b)
    return {requests:elapsed.length,limited:1,suppressed:ids.length,distinctSources:3,
      spoofRejected:spoof.length,staleRejected:2,p95Ms:Math.round(elapsed[Math.ceil(elapsed.length*.95)-1]),
      maxMs:Math.round(elapsed.at(-1)),overOneSecond:elapsed.filter(t=>t>1000).length}
  }catch{throw Error('MEMBER_LINUX_SOURCES_'+phase)}
}
