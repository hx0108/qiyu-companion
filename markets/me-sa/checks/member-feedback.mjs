// Injected loopback HTTPS client and synthetic mailbox only. Never resolve a host or read credentials here.
import assert from 'node:assert/strict'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
import {isDeepStrictEqual} from 'node:util'
import {Webhook} from 'svix'
import {one} from '../src/data.mjs'
import {idValid} from '../src/content.mjs'
import {canonicalEmail} from '../src/registered-identity.mjs'
import {verificationEmail} from '../src/verification-mail.mjs'
import {saApplicationHost} from '../src/site-host.mjs'

const origin='https://'+saApplicationHost,hook='/resend/events'
const json={'content-type':'application/json'}
const hash=(purpose,value)=>createHash('sha256').update('me-sa:resend:'+purpose+':'+value).digest('hex')

export async function verifyMemberFeedback({request,mail,admin}){
  const {events,secret}=mail,email=canonicalEmail(mail.email)
  assert.ok(/@example\.(org|net|com)$/.test(email)&&Array.isArray(events))
  assert.ok((await one(admin,"select current_database()='qiyu_sa_lab' and market='SA' and stage='SYNTHETIC' as ok from sa.realm"))?.ok)
  const signer=new Webhook(secret),privateValues=[email,secret]
  const deliveries=()=>events.filter(event=>event.data.to?.includes(email))
  assert.equal(deliveries().length,0)
  // Do not include headers, codes, signed bodies or identifiers in assertion output.
  async function check(path,options,status){
    const result=await request(path,options)
    assert.equal(result.status,status,path)
    assert.ok(Buffer.isBuffer(result.body)&&!result.headers['set-cookie']&&!result.headers['access-control-allow-origin'])
    const text=result.body.toString('utf8'),serialized=text+JSON.stringify(result.headers)
    assert.ok(privateValues.every(v=>!serialized.includes(v))&&!/labCode|delivery_tag|delivery_message|sa_delivery|svix-signature/i.test(serialized))
    if(status===204)assert.equal(result.body.length,0)
    if(path===hook)return
    assert.equal(result.headers['cache-control'],'no-store')
    return JSON.parse(text)
  }
  const {csrf}=await check('/me/v1/bootstrap',{},200)
  const post=(path,value,status,key=randomUUID())=>{
    const body=Buffer.from(JSON.stringify(value))
    return check('/me/v1/auth/'+path,{method:'POST',body,headers:{...json,origin,
      'content-length':String(body.length),'x-csrf-token':csrf,'idempotency-key':key}},status)
  }
  const key=randomUUID(),issue=()=>post('email-challenges',{email,locale:'ar-SA'},200,key)
  const issued=await issue(),{id}=issued
  assert.ok(idValid(id)&&Number.isSafeInteger(issued.expires)&&
    Object.keys(issued).every(field=>['id','expires','request_id'].includes(field)))
  const read=()=>one(admin,`select m.outcome,m.delivery_state,m.delivery_tag,m.delivery_message,
      m.xmin::text as attempt_version,c.xmin::text as challenge_version,c.consumed,c.can_verify,
      exists(select from sa.members where email_key=c.email_key) as member,
      exists(select from sa.invites where email_key=c.email_key and not claimed) as invited
    from sa.mail_attempts m join sa.challenges c using(id) where m.id=$1`,[id])
  let initial=await read()
  for(let n=0;n<100&&!initial?.can_verify;n++){await wait(30);initial=await read()}
  assert.ok(initial?.outcome==='ACCEPTED'&&initial.can_verify&&!initial.consumed&&!initial.member&&initial.invited&&initial.delivery_state===null)
  assert.equal(deliveries().length,1)
  const [{data,id:message}]=deliveries(),tag=data.tags?.[0]?.value,code=data.text?.match(/\u2066(\d{6})\u2069/)?.[1]
  assert.ok(code&&idValid(message)&&/^[a-f0-9]{48}$/.test(tag))
  const {subject,text,html}=verificationEmail('ar-SA',code)
  assert.ok(isDeepStrictEqual(data,{subject,text,html,from:'Qiyu <verify@auth.me.qualisense.top>',
    to:[email],tags:[{name:'sa_delivery',value:tag}]}))
  assert.ok(initial.delivery_tag===hash('tag',tag)&&initial.delivery_message===hash('message',message.toLowerCase()))
  privateValues.push(tag,message,JSON.stringify(code),initial.delivery_tag,initial.delivery_message)
  assert.ok((await issue()).id===id&&deliveries().length===1)
  function event(type,extra={}){
    const text=JSON.stringify({type:'email.'+type,data:{from:data.from,to:[email],email_id:message,tags:{sa_delivery:tag},...extra}})
    const date=new Date(),name='msg_'+randomBytes(16).toString('hex')
    return {body:Buffer.from(text),headers:{...json,'svix-id':name,'svix-timestamp':String(Math.floor(+date/1000)),
      'svix-signature':signer.sign(name,date,text)}}
  }
  const send=({body,headers},status=204)=>check(hook,{method:'POST',body,headers:{...headers,'content-length':String(body.length)}},status)
  const delivered=event('delivered'),bounce=event('bounced')
  await check(hook,{},404)
  await send({...bounce,headers:json},403)
  for(const block of [{origin},{cookie:'__Host-me_sa=anonymous'}]){
    await send({...bounce,headers:{...bounce.headers,...block}},403)
  }
  for(const [kind,packet] of [['delivered',delivered],['bounced',bounce]]){
    await send({...packet,body:Buffer.concat([packet.body,Buffer.from(' ')])},403)
    await send(event(kind,{email_id:randomUUID()}))
    await send(event(kind,{tags:{sa_delivery:randomBytes(24).toString('hex')}}))
    assert.ok(isDeepStrictEqual(await read(),initial))
  }
  console.log('PASS invited HTTPS OTP issued once, isolated callback, signed mismatches ignored, invalid signatures rejected')
  await send(delivered)
  const ok=await read()
  assert.ok(ok.delivery_state==='DELIVERED'&&ok.can_verify&&!ok.consumed&&ok.outcome==='ACCEPTED'&&ok.invited&&!ok.member)
  await send(delivered)
  assert.ok(isDeepStrictEqual(await read(),ok))
  await send(bounce)
  const revoked=await read()
  assert.ok(revoked.delivery_state==='BOUNCED'&&revoked.outcome==='BOUNCED'&&revoked.consumed&&!revoked.can_verify)
  await Promise.all([send(bounce),send(delivered),send(event('delivered'))])
  assert.ok(isDeepStrictEqual(await read(),revoked))
  // Submit only after the challenge is provably consumed. A regression must not create a real session.
  const failure=await post('email-sessions',{email,id,code},422)
  assert.ok(failure.code==='INVALID'&&Object.keys(failure).every(k=>['request_id','code','recovery','message_key'].includes(k)))
  assert.ok((await issue()).id===id&&deliveries().length===1)
  assert.ok(isDeepStrictEqual(await read(),revoked)&&revoked.invited&&!revoked.member)
  console.log('PASS delivered and bounced replays, late delivery cannot reopen OTP, original code rejected, invite unclaimed')
}
