// Imported only by the networkless Linux exercise. Never in the release.
import {randomUUID} from 'node:crypto'
import {readdir} from 'node:fs/promises'
import {setTimeout as wait} from 'node:timers/promises'
const check=(ok,code)=>{if(!ok)throw Error('SA_LINUX_PUBLIC_'+code)}
export async function verifyPublic({admin,login,request,inbox}){
  check(process.argv[2]==='--socket-public'&&(await readdir('/sys/class/net')).join(',')==='lo','ENV')
  const one=async(sql,values=[])=> (await admin.query(sql,values)).rows[0]
  await login(async()=>{
    const json=r=>JSON.parse(r.body.toString())
    const csrf=json(await request('/me/v1/bootstrap',{headers:{'sec-fetch-site':'same-origin'}})).csrf
    const post=(path,payload)=>{
      const body=Buffer.from(JSON.stringify(payload))
      return request('/me/v1/auth/email-'+path,{method:'POST',body,headers:{
        origin:'https://me.qualisense.top','sec-fetch-site':'same-origin','content-type':'application/json',
        'content-length':String(body.length),'x-csrf-token':csrf,'idempotency-key':randomUUID()}})
    }
    const issue=email=>post('challenges',{email,locale:'en',registration:'SA-PUBLIC-1'})
    for(let i=2;i<=6;i++){
      const email='visitor'+i+'@example.org'
      const r=await issue(email)
      check(r.status===200,'CHALLENGE')
      const {id}=json(r)
      for(let n=0;n<80;n++){
        if((await one('select can_verify from sa.challenges where id=$1',[id]))?.can_verify)break
        await wait(25)
      }
      const mail=inbox[i-1]?.data
      const code=mail?.text.match(/\u2066(\d{6})\u2069/)?.[1]
      check(inbox.length===i&&mail?.to?.[0]===email&&code,'MAIL')
      const proof={email,id,code,shared:true}
      const response=await post('sessions',proof)
      check(response.status===201&&json(response).next==='AGE'&&response.headers['set-cookie']?.length===1,'NEW')
      check((await post('sessions',proof)).status===422,'REPLAY')
      check((await issue(email)).status===200&&inbox.length===i,'COOLDOWN')
    }
    const state=await one(`select (select count(*)=6 from sa.members)
      and (select count(*)=6 and bool_and(claimed and batch='SA-PUBLIC-1') from sa.invites)
      and not has_any_column_privilege('sa_identity','sa.invites','INSERT')
      and (select count(*)=1 from sa_luna.charges) as ok`)
    check(state.ok,'COUNT')
    console.log('PASS six independent signups from zero invites, English OTP, no OTP replay, cooldown, no extra charges')
    // Account for the missing daily receipts in this disposable database.
    // The transport must never receive a 61st request, including after an uncertain call.
    await admin.query(`insert into sa.mail_attempts(id,request_key,payload_key,source_key,recipient_key,created,outcome)
      select gen_random_uuid(),repeat('0',60)||lpad(i::text,4,'0'),repeat('1',64),repeat('2',64),repeat('3',64),
        floor(extract(epoch from clock_timestamp())*1000),'UNKNOWN' from generate_series(1,54) i`)
    check((await issue('visitor7@example.org')).status===200&&inbox.length===6&&
      (await one("select count(*)=60 as full from sa.mail_attempts where outcome<>'SUPPRESSED'")).full&&
      !(await one('select exists(select from sa.invites where not claimed) as pending')).pending,'DAILY_LIMIT')
    console.log('PASS unknown attempts included in rolling 60 email limit, no extra eligibility')
    await admin.query('update sa.switches set service=false,invitations=false where id')
    const blocked=await issue('visitor7@example.org')
    check(blocked.status===200&&inbox.length===6&&!(await one('select exists(select from sa.invites where not claimed) as pending')).pending,'HALT')
    console.log('PASS halted public signup does not send mail or create eligibility')
  })
}
