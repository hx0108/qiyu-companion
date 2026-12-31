// No API key, network provider or real recipient. Exercise the actual SA login and webhook routes.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {randomBytes,randomUUID} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
import {Webhook} from 'svix'
import {withPG} from './isolated-pg.mjs'
import {startLab} from '../src/lab.mjs'
import {startResendFeedback} from '../src/resend-feedback.mjs'
import {one} from '../src/data.mjs'

const email=i=>'guest'+i+'@example.invalid'
const challenge='/auth/email-challenges',login='/auth/email-sessions'
const locale=i=>i%2?'ar-SA':'en'
const extension=await readFile(new URL('../db/resend-feedback.sql',import.meta.url),'utf8')

await withPG(async(stores,admin)=>{
  await admin.query(extension)
  const secret='whsec_'+randomBytes(32).toString('base64')
  const hook=await startResendFeedback(stores.identity,secret)
  const signer=new Webhook(secret),out=[],hold=Promise.withResolvers()
  const settling=Promise.withResolvers(),allowReceipt=Promise.withResolvers()
  let lab,csrf,origin
  async function provider(url,request){
    const data=JSON.parse(request.body),to=data.to[0],id=randomUUID()
    const tag=data.tags[0].value,key=request.headers['Idempotency-Key']
    const code=data.text.match(/\u2066(\d{6})\u2069/)?.[1]
    const valid=url==='https://api.resend.com/emails'&&request.redirect==='error'&&request.method==='POST'&&
      /^guest[1-5]@example\.invalid$/.test(to)&&data.to.length===1&&
      data.from==='Qiyu <verify@auth.me.qualisense.top>'&&data.tags.length===1&&data.tags[0].name==='sa_delivery'&&
      /^[a-f0-9]{48}$/.test(tag)&&!!code&&!!key&&data.html.includes('lang="'+locale(Number(to[5]))+'"')
    out.push({to,id,tag,code,key,valid})
    if(to===email(1)){
      if(out.filter(r=>r.to===to).length===1)await hold.promise
      else{settling.resolve();await allowReceipt.promise}
    }
    if(to===email(4))return Response.json({message:'not accepted'},{status:403})
    if(to===email(5))throw Error('ambiguous transfer')
    return Response.json({id})
  }
  async function notify(i,kind,other=i){
    const find=j=>out.findLast(it=>it.to===email(j))
    const raw=JSON.stringify({type:'email.'+kind,data:{email_id:find(i).id,from:'verify@auth.me.qualisense.top',
      tags:{sa_delivery:find(other).tag},to:[email(other)]}})
    const name='msg_'+randomBytes(16).toString('hex'),date=new Date()
    const res=await fetch(hook.url,{method:'POST',body:raw,headers:{'content-type':'application/json',
      'svix-id':name,'svix-timestamp':String(Math.floor(+date/1000)),'svix-signature':signer.sign(name,date,raw)}})
    assert.equal(res.status,204)
  }
  async function boot(){
    lab=await startLab(stores,{mailbox:hook.mailbox(provider)})
    origin=lab.origin
    const response=await fetch(origin+'/me/v1/bootstrap')
    assert.equal(response.status,200)
    csrf=(await response.json()).csrf
  }
  const post=async(path,data,status=200,key=randomUUID(),auth={})=>{
    const res=await fetch(origin+'/me/v1'+path,{method:'POST',body:JSON.stringify(data),
      headers:{origin,'Content-Type':'application/json','X-CSRF-Token':csrf,'Idempotency-Key':key,...auth}})
    assert.equal(res.status,status,path)
    const body=await res.json(),cookie=res.headers.get('set-cookie')
    if(path===challenge&&status===200){
      assert.deepEqual(Object.keys(body).sort(),['expires','id'])
      assert.ok(!cookie&&!JSON.stringify(body).includes('@'))
    }
    if(status===201){
      assert.ok(cookie?.includes('HttpOnly')&&body.display&&!body.token)
      return {Cookie:cookie.split(';')[0],'x-sa-display':body.display}
    }
    return body
  }
  const request=(i,key)=>post(challenge,{email:email(i),locale:locale(i)},200,key)
  const status=async(id,expected)=>{
    for(let n=0;n<120;n++){
      const row=await one(admin,'select outcome from sa.mail_attempts where id=$1',[id])
      if(row?.outcome===expected)return
      await wait(25)
    }
    throw Error('EXPECTED_'+expected)
  }
  const credentials=(i,id)=>({email:email(i),id,code:out.findLast(it=>it.to===email(i)).code})
  const state=async(headers,expected)=>assert.equal((await fetch(origin+'/me/v1/state',{headers})).status,expected)
  try{
    await boot()
    await post(challenge,{email:'other@example.org'},422)
    await post(challenge,{email:email(1),to:email(2)},422)
    const firstKey=randomUUID(),start=performance.now()
    const first=await request(1,firstKey),ms=performance.now()-start
    assert.equal((await one(admin,'select outcome from sa.mail_attempts where id=$1',[first.id])).outcome,'PENDING')
    for(let n=0;!out.length&&n<50;n++)await wait(10)
    assert.equal(out.length,1)
    await post(login,credentials(1,first.id),422)
    const [same,unknown,two,three,four,five]=await Promise.all([request(1,firstKey),request(9),request(2),request(3),request(4),request(5)])
    assert.deepEqual(same,first)
    await status(unknown.id,'SUPPRESSED')
    await status(two.id,'ACCEPTED')
    await status(three.id,'ACCEPTED')
    await status(four.id,'REJECTED')
    await status(five.id,'UNKNOWN')
    assert.equal(out.length,5)
    assert.ok(out.every(r=>r.valid))
    for(const name of ['key','tag','to'])assert.equal(new Set(out.map(x=>x[name])).size,5)
    for(const {id} of [first,two,three,four,five])assert.ok(!JSON.stringify(out).includes(id))
    await notify(2,'bounced',3)
    await status(two.id,'ACCEPTED')
    await status(three.id,'ACCEPTED')
    await notify(3,'bounced')
    await status(three.id,'BOUNCED')
    for(const [i,id] of [[3,three.id],[4,four.id],[5,five.id]])await post(login,credentials(i,id),422)
    await post(login,{...credentials(2,two.id),email:email(1)},422)
    const second=await post(login,credentials(2,two.id),201)
    hold.resolve()
    await status(first.id,'ACCEPTED')
    const a=await post(login,credentials(1,first.id),201)
    await state(a,200)
    await state(second,200)
    await state({...second,'x-sa-display':a['x-sa-display']},401)
    console.log('PASS five separate recipients, opaque references, one held, one accepted, isolated bounce, refusal and unknown. Delayed sender pending at HTTP response, issue_ms='+ms.toFixed(1))
    await lab.close()
    lab=null
    await boot()
    assert.deepEqual(await request(1,firstKey),first)
    await post(login,credentials(1,first.id),422)
    await state(second,200)
    const reauth=await post(challenge,{email:email(2),locale:'en',reauth:true},200,randomUUID(),second)
    await status(reauth.id,'ACCEPTED')
    await post(login,credentials(2,reauth.id),422)
    const correct=credentials(2,reauth.id)
    const wrong={...correct,code:correct.code==='000000'?'000001':'000000'}
    for(let i=0;i<5;i++)await post('/auth/reauth',wrong,422,randomUUID(),a)
    await post('/auth/reauth',credentials(2,reauth.id),422,randomUUID(),a)
    assert.deepEqual(await one(admin,'select consumed,attempts from sa.challenges where id=$1',[reauth.id]),{consumed:false,attempts:0})
    const fresh=await post('/auth/reauth',credentials(2,reauth.id),201,randomUUID(),second)
    await state(second,401)
    await state(fresh,200)
    await state(a,200)
    assert.equal(out.length,6)
    assert.equal(new Set(out.map(x=>x.key)).size,6)
    assert.equal((await one(admin,'select count(*)::int as n from sa.members')).n,2)
    const rows=await admin.query('select * from sa.mail_attempts')
    const dump=JSON.stringify(rows.rows)
    assert.ok(!dump.includes('@')&&out.every(r=>![r.id,r.tag,r.key].some(v=>dump.includes(v))))
    console.log('PASS site restart, no replay, five wrong attempts and a correct code from another account leave original challenge intact, purpose and session rotation, no recipient or provider ids stored. Real email 0')
    // Failure before a reservation must not initiate a provider request.
    await admin.query('revoke update(outcome) on sa.mail_attempts from sa_identity')
    try{
      await post(challenge,{email:email(1),reauth:true,locale:'ar-SA'},503,randomUUID(),a)
      assert.equal(out.length,6)
    }finally{await admin.query('grant update(outcome) on sa.mail_attempts to sa_identity')}
    await state(a,200)
    console.log('PASS reservation failure does not transmit mail or disable existing sessions')
    const last=await post(challenge,{email:email(1),reauth:true,locale:'ar-SA'},200,randomUUID(),a)
    await Promise.race([settling.promise,wait(1500,null,{ref:false}).then(()=>{throw Error('NOT_DISPATCHED')})])
    await admin.query('revoke update(outcome) on sa.mail_attempts from sa_identity')
    try{
      const closing=lab.close()
      lab=null
      allowReceipt.resolve()
      await assert.rejects(closing,/MAIL_SETTLEMENT/)
    }finally{await admin.query('grant update(outcome) on sa.mail_attempts to sa_identity')}
    const pending=await one(admin,'select can_verify,consumed from sa.challenges where id=$1',[last.id])
    assert.ok(!pending.can_verify)
    await stores.worker.query('select sa.purge_mail_attempts($1)',[Date.now()+11000])
    await status(last.id,'UNKNOWN')
    assert.equal(out.length,7)
    console.log('PASS shutdown drains the pending settlement and reports the database failure, stale code blocked without resend')
  }finally{hold.resolve();allowReceipt.resolve();try{await lab?.close()}finally{await hook.close()}}
})
