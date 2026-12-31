// Only the temporary mail fixture issues codes. The installed executable handles
// every callback, code exchange and session read over the inherited TLS sockets.
import {randomUUID} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
import {isDeepStrictEqual} from 'node:util'
import {sha} from '../release/manifest.mjs'
import {saApplicationHost as host} from '../src/site-host.mjs'

const check=(ok,code)=>{if(!ok)throw Error('MEMBER_LINUX_FEEDBACK_'+code)}
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value)

export async function verifyLinuxFeedback({admin,request,login,inbox,failedSettlement,signer}){
  const one=async(sql,args=[])=>{
    const {rows}=await admin.query(sql,args)
    check(rows.length===1,'ROW')
    return rows[0]
  }
  check(process.argv[2]==='--socket-feedback'&&!inbox.length&&(await one(`select
    current_database()='qiyu_sa_member' and current_user='postgres' and inet_server_addr() is null
    and not exists(select from sa.mail_attempts) and not exists(select from sa.challenges)
    and (select count(*)=5 and not bool_or(claimed) from sa.invites) as ok`)).ok,'EMPTY')
  const read=({id})=>one(`select m.outcome,m.delivery_state,m.delivery_tag,m.delivery_message,
      m.xmin::text as attempt,c.xmin::text as challenge,c.consumed,c.can_verify,
      exists(select from sa.members where email_key=c.email_key and active) as member,
      exists(select from sa.invites where email_key=c.email_key and not claimed) as invited
    from sa.challenges c join sa.mail_attempts m using(id)
    where c.id=$1 and c.purpose='LOGIN' and c.invite_batch is not null`,[id])
  async function post(action,value,status,key=randomUUID()){
    const boot=await request('/me/v1/bootstrap')
    const {csrf,market}=JSON.parse(boot.body)
    check(boot.status===200&&market==='SA'&&typeof csrf==='string','BOOT')
    const body=Buffer.from(JSON.stringify(value))
    const result=await request('/me/v1/auth/email-'+action,{method:'POST',body,headers:{
      origin:'https://'+host,'sec-fetch-site':'same-origin','x-csrf-token':csrf,'idempotency-key':key,
      'content-type':'application/json','content-length':String(body.length)}})
    const raw=result.body.toString()
    const expected=Array.isArray(status)?status.includes(result.status):result.status===status
    check(expected&&result.headers['cache-control']==='no-store'&&!raw.includes('labCode')&&
      !raw.includes(value.email)&&!raw.includes('@example.org'),'API_'+status)
    const set=result.headers['set-cookie']
    if(result.status===201)check(set?.length===1&&/^__Host-me_sa=[\w-]{43}; Path=\/; Secure; HttpOnly; SameSite=Strict$/.test(set[0]),'COOKIE')
    else check(!set,'COOKIE_LEAK')
    return {data:JSON.parse(raw),cookie:set?.[0].split(';')[0],status:result.status}
  }
  async function issue(email){
    const offset=inbox.length
    const {data:{id}}=await post('challenges',{email,locale:'ar-SA'},200)
    check(uuid(id),'ID')
    let row=await read({id})
    for(let n=0;n<120&&!row.can_verify;n++){await wait(35);row=await read({id})}
    const event=inbox[offset],mail=event?.data,tag=mail?.tags?.[0]?.value
    const code=mail?.text?.match(/\u2066(\d{6})\u2069/)?.[1]
    check(inbox.length===offset+1&&uuid(event?.id)&&code&&mail.from==='Qiyu <verify@auth.me.qualisense.top>'&&
      mail.to?.length===1&&mail.to[0]===email&&mail.tags?.[0]?.name==='sa_delivery'&&/^[a-f0-9]{48}$/.test(tag),'MAIL')
    check(row.can_verify&&!row.consumed&&row.invited&&!row.member&&row.outcome==='ACCEPTED'&&
      row.delivery_state===null&&row.delivery_tag===sha('me-sa:resend:tag:'+tag)&&
      row.delivery_message===sha('me-sa:resend:message:'+event.id),'BINDING')
    return {receipt:event.id,tag,mail,row,proof:{email,id,code,shared:false}}
  }
  let first,second
  await login(async()=>{
    first=await issue('member1@example.org')
    second=await issue('member2@example.org')
  })
  check(first.proof.id!==second.proof.id&&first.tag!==second.tag&&first.receipt!==second.receipt,'DISTINCT')
  async function unchanged(expected,phase){
    check(isDeepStrictEqual(await read(first.proof),expected)&&isDeepStrictEqual(await read(second.proof),second.row),phase)
  }
  function event(type,receipt=first.receipt){
    const date=new Date(),name='msg_'+randomUUID().replaceAll('-','')
    const {from,to,subject}=first.mail
    const body=Buffer.from(JSON.stringify({type,data:{from,to,subject,email_id:receipt,tags:{sa_delivery:first.tag}}},null,2))
    return {body,headers:{'content-type':'application/json','content-length':String(body.length),'svix-id':name,
      'svix-timestamp':String(Math.floor(+date/1000)),'svix-signature':signer.sign(name,date,body.toString())}}
  }
  const elapsed=[]
  async function send({body,headers},status,localAddress='127.0.0.1'){
    const start=performance.now()
    const res=await request('/resend/events',{method:'POST',body,headers,localAddress})
    elapsed.push(Math.round(performance.now()-start))
    const expected=status===204?'':JSON.stringify({code:status===503?'UNAVAILABLE':'DENIED'})
    check(res.status===status&&res.body.toString()===expected&&res.headers['cache-control']==='no-store'&&
      !res.headers['set-cookie'],'CALLBACK_'+status)
  }
  // A whitespace-only change leaves the parsed JSON identical but must invalidate the signature.
  const corrupt=packet=>{
    const body=Buffer.from(packet.body)
    body[body.indexOf(0x20)]=0x09
    check(!body.equals(packet.body)&&isDeepStrictEqual(JSON.parse(body),JSON.parse(packet.body)),'WHITESPACE')
    return {...packet,body}
  }
  const bounce=event('email.bounced'),delivery=event('email.delivered')
  await send(corrupt(bounce),403,'::1')
  for(const extra of [{host},{host:host+':443'},{'x-forwarded-for':'192.0.2.1'}])
    await send({...bounce,headers:{...bounce.headers,...extra}},403)
  await send(event('email.bounced',second.receipt),204)
  await unchanged(first.row,'UNRELATED_WRITE')
  // Reject the last UPDATE in the receiver transaction. The two earlier mail
  // writes must roll back too. This constraint lives only in the disposable PG.
  await admin.query('alter table sa.challenges add constraint qa_feedback_retry check (not consumed)')
  try{
    await send(bounce,503)
    await unchanged(first.row,'ROLLBACK')
  }finally{await admin.query('alter table sa.challenges drop constraint qa_feedback_retry')}
  await send(bounce,204,'::1')
  const revoked=await read(first.proof)
  check(revoked.delivery_state==='BOUNCED'&&revoked.outcome==='BOUNCED'&&revoked.consumed&&!revoked.can_verify&&
    revoked.invited&&!revoked.member&&revoked.attempt!==first.row.attempt&&revoked.challenge!==first.row.challenge&&
    revoked.delivery_tag===first.row.delivery_tag&&revoked.delivery_message===first.row.delivery_message,'RETRY')
  console.log('PASS TLS 18443 bounce rollback and retry, 503 then same signed event 204')
  await send(corrupt(delivery),403)
  await send(bounce,204)
  await send(delivery,204,'::1')
  await unchanged(revoked,'REPLAY')
  const rejected=await post('sessions',first.proof,422)
  check(rejected.data.code==='INVALID'&&(await one(`select not exists(select from sa.members)
    and not exists(select from sa.sessions) and not exists(select from sa.invites where claimed) as ok`)).ok,'REJECT')
  await unchanged(revoked,'REJECT_WRITE')
  const {data,cookie}=await post('sessions',second.proof,201)
  check(data.next==='AGE'&&data.account?.age==='PENDING'&&!data.account.consent&&typeof data.display==='string','LOGIN')
  const state=await request('/me/v1/state',{headers:{cookie,'x-sa-display':data.display,'sec-fetch-site':'same-origin'}})
  const account=JSON.parse(state.body),used=await read(second.proof)
  check(state.status===200&&account.age==='PENDING'&&!account.consent&&used.member&&!used.invited&&used.consumed&&
    used.attempt===second.row.attempt&&isDeepStrictEqual(await read(first.proof),revoked)&&
    (await one(`select (select count(*)=1 from sa.members) and (select count(*)=1 from sa.sessions where not revoked)
      and (select count(*)=5 and count(*) filter(where claimed)=1 from sa.invites) as ok`)).ok,'SESSION')
  console.log('PASS revoked code denied and independent login verified, callback_ms',elapsed.join(','))

  // Inject a fault after provider acceptance, without changing the real sender or database.
  // The constraint applies only to new writes in the disposable cluster.
  const third={email:'member3@example.org',locale:'en'},key=randomUUID()
  const fourth={email:'member4@example.org',locale:'ar-SA'}
  let pending
  await failedSettlement(async()=>{
    await admin.query('alter table sa.challenges add constraint qa_no_settlement check (not can_verify) not valid')
    try{
      const {data:{id}}=await post('challenges',third,200,key)
      let row=await read({id})
      for(let n=0;n<120&&!row.delivery_message;n++){await wait(25);row=await read({id})}
      const attempt=inbox[2]
      const code=attempt?.data?.text?.match(/\u2066(\d{6})\u2069/)?.[1]
      check(inbox.length===3&&code&&attempt.data.to[0]===third.email&&
        row.delivery_message===sha('me-sa:resend:message:'+attempt.id)&&
        row.outcome==='PENDING'&&!row.can_verify&&row.invited&&!row.member,'PENDING')
      pending={id,email:third.email,code,shared:false}
      // A replay with the SAME request key cannot dispatch another message.
      let refused=false
      for(let n=0;n<50&&!refused;n++){
        await wait(20)
        const replay=await post('challenges',third,[200,503],key)
        refused=replay.status===503
        check(refused||replay.data.id===id,'POLL')
      }
      check(refused,'NOT_BLOCKED')
    }finally{await admin.query('alter table sa.challenges drop constraint qa_no_settlement')}
    await post('challenges',fourth,503)
    check(inbox.length===3&&(await one('select count(*)=3 as ok from sa.mail_attempts')).ok,'GLOBAL_STOP')
    check((await request('/me/v1/help/safety')).status===200,'PROTECTED_HELP')
    console.log('OBSERVED accepted mail settlement failed, unrelated challenge 503 after database repair, help 200')
  })
  const replay=await post('challenges',third,200,key)
  check(replay.data.id===pending.id&&!((await read(pending)).can_verify)&&inbox.length===3,'REPLAY_SEND')
  await post('sessions',pending,422)
  let recovered
  await login(async()=>{recovered=await issue(fourth.email)})
  await post('sessions',recovered.proof,201)
  check(inbox.length===4&&(await one(`select (select count(*)=2 from sa.members) and
    (select count(*)=2 from sa.invites where claimed) and (select count(*)=4 from sa.mail_attempts) as ok`)).ok,'REPAIR')
  console.log('PASS settlement drain reported failure, restart without replay, stale code rejected and separate member recovered')
}
