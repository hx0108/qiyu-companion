// Legacy signed assertion regression only. The member flow runs in verify-sa-rights and member-browser.
import {randomBytes,randomUUID,generateKeyPairSync,sign} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {once} from 'node:events'
import {request} from 'node:http'
import {setTimeout as wait} from 'node:timers/promises'
import assert from 'node:assert/strict'
import {withPG} from './isolated-pg.mjs'
import {provisionRegisteredIdentity} from '../src/registered-identity.mjs'
import {createSignedFixtureApplication} from '../src/sa-application.mjs'
import {createAgeProvider} from '../src/age-provider.mjs'
import {startResendFeedback} from '../src/resend-feedback.mjs'
import {createRegisteredMailbox} from '../src/registered-mail.mjs'
import {lunaReserveNanoUSD} from '../src/luna-runtime.mjs'
import {decision} from '../src/consent.mjs'
import {one} from '../src/data.mjs'

const host='me.qualisense.top',trustedProxy='127.0.0.1',origin='https://'+host
const secret=()=>randomBytes(32),ticket=()=>secret().toString('base64url')
const proxySecret=secret(),identitySecret=secret(),webSecret=secret()
const {privateKey,publicKey}=generateKeyPairSync('ed25519')
const approved=ticket(),underage=ticket(),emails=['one@example.org','two@example.net']
const deliveries=[],reviewed=[]
let calls=0,verified=0
const ageSource=createAgeProvider({issuer:'https://age.provider.test',audience:origin,policy:'SA-18-v1',publicKey,
  attest:async(q,ref)=>{
    verified++
    const claims={...q,decision:ref===approved?'VERIFIED':ref===underage?'MINOR':'REVIEW'}
    return {claims,signature:sign(null,Buffer.from(JSON.stringify(claims)),privateKey).toString('base64url')}
  }})
const model={config:{QIYU_ME_SA_OPENAI_API_KEY:'sk-'+ticket()},
  review:async({phase,proof})=>{reviewed.push(phase);return {phase,proof,decision:'ALLOW'}},
  transport:async(url,options)=>{
    assert.equal(url,'https://api.openai.com/v1/responses')
    const item=JSON.parse(options.body)
    assert.ok(item.model==='gpt-6-luna'&&item.store===false&&emails.every(e=>!options.body.includes(e)))
    calls++
    return Response.json({id:'resp_'+randomUUID(),model:item.model,status:'completed',
      usage:{input_tokens:110,output_tokens:12,total_tokens:122,input_tokens_details:{cached_tokens:20,cache_write_tokens:10}},
      output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'I am listening.'}]}]})
  }}
function http(port,path,method,body,session,key,overrides){
  const data=body===undefined?null:Buffer.from(JSON.stringify(body))
  const headers={host,'X-Forwarded-For':'192.0.2.40','X-Forwarded-Proto':'https','X-SA-Proxy':proxySecret.toString('base64url'),
    ...(data?{origin,'Content-Type':'application/json','Content-Length':data.length,'X-CSRF-Token':session.csrf,'Idempotency-Key':key}:{}),
    ...(session.cookie?{cookie:session.cookie,'X-SA-Display':session.display}:{}),...overrides}
  return new Promise((resolve,reject)=>{
    const r=request({host:trustedProxy,port,method,path:'/me/v1'+path,headers,agent:false,signal:AbortSignal.timeout(20000)},res=>{
      const chunks=[]
      res.on('data',c=>chunks.push(c))
      res.on('error',reject)
      res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,data:Buffer.concat(chunks).toString()}))
    })
    r.on('error',reject)
    r.end(data)
  })
}
await withPG(async(stores,admin)=>{
  for(const name of ['db/resend-feedback.sql','src/luna-runtime.sql'])
    await admin.query(await readFile(new URL('../'+name,import.meta.url),'utf8'))
  const {realm}=await provisionRegisteredIdentity({admin,secret:identitySecret,emails,batch:'SA-01',expires:Date.now()+86400000})
  const hook=await startResendFeedback(stores.identity,'whsec_'+secret().toString('base64'))
  const mailbox=createRegisteredMailbox({feedback:hook.feedback,post:async(url,init)=>{
    const data=JSON.parse(init.body)
    assert.equal(url,'https://api.resend.com/emails')
    assert.equal(data.to.length,1)
    assert.ok(emails.includes(data.to[0]))
    deliveries.push({to:data.to[0],code:data.text.match(/\u2066(\d{6})\u2069/)[1]})
    return Response.json({id:randomUUID()})
  }})
  const subjects=new Map()
  const obtainAgeReference=async({subject,reference})=>{
    if(!subjects.has(subject))subjects.set(subject,subjects.size===0?approved:underage)
    return reference&&reference!==subjects.get(subject)?null:subjects.get(subject)
  }
  const options={host,proxySecret,trustedProxy,identitySecret,webSecret,realm,stores,ageSource,model,mailbox,obtainAgeReference}
  let app,port
  const boot=async()=>{
    app=await createSignedFixtureApplication(options)
    app.server.listen(0,trustedProxy)
    await once(app.server,'listening')
    port=app.server.address().port
  }
  const timings=[]
  function client(){
    const session={}
    const call=async(path,body,expected=200,key=randomUUID(),headers={})=>{
      const start=performance.now()
      const r=await http(port,path,body===undefined?'GET':'POST',body,session,key,headers)
      timings.push(performance.now()-start)
      const parsed=JSON.parse(r.data)
      assert.equal(r.status,expected,path+' '+(parsed.code??''))
      assert.ok(emails.every(e=>!r.data.includes(e))&&!r.data.includes('labCode')&&!r.data.includes(approved))
      if(parsed.csrf)session.csrf=parsed.csrf
      const cookie=r.headers['set-cookie']?.[0]
      if(cookie){
        assert.match(cookie,/^__Host-me_sa=[\w-]{43}; Path=\/; Secure; HttpOnly; SameSite=Strict$/)
        session.cookie=cookie.split(';')[0]
        assert.ok(parsed.display&&!r.data.includes(session.cookie.split('=')[1]))
        session.display=parsed.display
      }
      return parsed
    }
    return {call,session}
  }
  async function login(c,i){
    const email=emails[i]
    await c.call('/bootstrap')
    const {id}=await c.call('/auth/email-challenges',{email,locale:i?'ar-SA':'en'})
    for(let n=0;n<80;n++){
      if((await one(admin,'select can_verify from sa.challenges where id=$1',[id]))?.can_verify)break
      await wait(30)
    }
    const message=deliveries.findLast(x=>x.to===email)
    assert.ok(message)
    const body={id,email,code:message.code}
    const result=await c.call('/auth/email-sessions',body,201)
    await c.call('/auth/email-sessions',body,422)
    return result
  }
  try{
    await assert.rejects(createSignedFixtureApplication({...options,host:'qualisense.top'}))
    await assert.rejects(createSignedFixtureApplication({...options,webSecret:identitySecret}))
    await boot()
    const a=client(),b=client()
    await a.call('/bootstrap')
    await a.call('/auth/email-challenges',{email:emails[0]},403,randomUUID(),{origin:'https://qualisense.top'})
    await a.call('/auth/email-challenges',{email:emails[0]},403,randomUUID(),{'X-CSRF-Token':ticket()})
    await a.call('/auth/email-challenges',{email:emails[0],market:'CN'},422)
    await a.call('/auth/email-challenges',{email:'other@example.org',locale:'en'})
    assert.equal(deliveries.length,0)
    assert.equal((await login(a,0)).next,'AGE')
    await a.call('/age/checks',{assertion:'fixture-adult'},422)
    await a.call('/age/checks',{reference:'fixture-adult'},422)
    await a.call('/characters',{template:'leen'},403)
    assert.equal(verified,0)
    assert.equal((await a.call('/age/checks',{reference:approved})).age,'VERIFIED')
    await a.call('/characters',{template:'leen'},403)
    await a.call('/consents',decision('SERVICE',true,0,'en'))
    await a.call('/characters',{template:'leen'},201)
    const room=(await a.call('/conversations',{mode:'NO_MEMORY'},201)).id
    await admin.query('update sa_luna.budget set enabled=true,limit_nano=$1',[lunaReserveNanoUSD*2])
    const id=randomUUID(),text={id,text:'I had a long day and only want to be heard.',language:'en'}
    const path='/conversations/'+room+'/messages'
    assert.equal((await a.call(path,text,200,id)).state,'COMMITTED')
    await a.call(path,text,200,id)
    assert.equal(calls,1)
    assert.deepEqual(reviewed,['INPUT','OUTPUT'])
    assert.equal((await a.call('/state')).turns.length,1)
    assert.equal((await login(b,1)).next,'AGE')
    await b.call('/state',undefined,401,undefined,{'X-SA-Display':a.session.display})
    await b.call('/age/checks',{reference:approved},503)
    assert.equal((await b.call('/age/verify',{})).age,'MINOR')
    await b.call('/consents',decision('SERVICE',true,0),403)
    assert.equal((await b.call('/state')).turns.length,0)
    assert.equal(calls,1)
    console.log('PASS bound proxy, invited email, signed age, consent, persona, reviewed chat, no duplicate charge, isolated minor')
    await app.close()
    app=null
    await boot()
    const state=await a.call('/state')
    assert.equal(state.turns.length,1)
    const logout=await http(port,'/auth/logout','POST',{scope:'DEVICE'},a.session,randomUUID(),{})
    assert.equal(logout.status,200)
    assert.ok(logout.headers['set-cookie'][0].includes('Max-Age=0'))
    await a.call('/state',undefined,401)
    assert.equal((await b.call('/state')).turns.length,0)
    assert.equal(deliveries.length,2)
    assert.equal((await one(admin,'select count(*)::int as n from sa.members')).n,2)
    console.log('PASS service restart, session and history retained, logout isolated, no external calls')
    timings.sort((a,b)=>a-b)
    console.log('local requests',timings.length,'p95_ms',timings[Math.ceil(timings.length*.95)-1].toFixed(1),'over_1s',timings.filter(x=>x>1000).length)
  }finally{try{await app?.close()}finally{await hook.close()}}
})
