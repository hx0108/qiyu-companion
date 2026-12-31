// Synthetic invited users and a loopback ingress. No credential loading, provider or external message.
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {randomBytes,randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {request} from 'node:http'
import {setTimeout as wait} from 'node:timers/promises'
import {withPG} from './isolated-pg.mjs'
import {createSaudiApplication} from '../src/sa-application.mjs'
import {decision} from '../src/consent.mjs'
import {provisionRegisteredIdentity} from '../src/registered-identity.mjs'
import {one} from '../src/data.mjs'
import {cleanup} from '../src/operations.mjs'

const secret=()=>randomBytes(32)
const host='me.qualisense.top',origin='https://'+host,trustedProxy='127.0.0.1'
const identitySecret=secret(),proxySecret=secret(),webSecret=secret()
const emails=['first@example.org','second@example.net']
const lookup='/rights/receipt-lookup',ask='/rights/requests',status=ask+'/status'
const preview='/account-deletion-challenges',closeAccount='/account-deletions'
const exportData='/data-exports',download=exportData+'/download'
const help='/help/safety',retention='/privacy/retention'
let calls=0,clock=Date.now()
const unsupported=()=>{calls++;throw Error('NO_PROVIDER')}
const model={config:{QIYU_ME_SA_OPENAI_API_KEY:'sk-'+secret().toString('base64url')},transport:unsupported}
const mailboxData=new Map(),timings=[]
const mailbox=async({id,message})=>{
  mailboxData.set(id,message.text.match(/\u2066(\d{6})\u2069/)[1])
  return {id,state:'ACCEPTED'}
}
// Observe only statement categories in this check's app transactions. No SQL, arguments or rows are stored.
function observeReads(pool,reads){
  return {
    query:pool.query.bind(pool),
    async connect(){
      const c=await pool.connect()
      return {release:()=>c.release(),query(sql,...args){
        const text=typeof sql==='string'?sql:sql.text
        if(/from\s+sa\.accounts\b/i.test(text))reads.account++
        if(/from\s+sa\.turns\b/i.test(text))reads.history++
        if(/sa\.(tickets|assets|personas|threads|candidates)\b|select\s+\*\s+from\s+sa\.accounts\b/i.test(text))reads.details++
        return c.query(sql,...args)
      }}
    }
  }
}
await withPG(async(stores,admin)=>{
  await admin.query(await readFile(new URL('../src/luna-runtime.sql',import.meta.url),'utf8'))
  const {realm}=await provisionRegisteredIdentity({admin,secret:identitySecret,emails,batch:'SA-01',expires:clock+86400000})
  const reads={account:0,history:0,details:0}
  const options={stores:{...stores,app:observeReads(stores.app,reads)},realm,trustedProxy,host,
    identitySecret,proxySecret,webSecret,mailbox,model,now:()=>clock}
  for(const retired of [{ageSource:{}},{obtainAgeReference:unsupported},{model:{...model,review:unsupported}}])
    await assert.rejects(createSaudiApplication({...options,...retired}),/SITE_CONFIG/)
  const app=await createSaudiApplication(options)
  try{
    app.server.listen(0,trustedProxy)
    await once(app.server,'listening')
    const {port}=app.server.address()
    function client(session={}){
      async function call(path,body,expected=200,extra={}){
        const data=body===undefined?null:Buffer.from(JSON.stringify(body))
        const headers={host,'x-sa-proxy':proxySecret.toString('base64url'),'x-forwarded-for':'192.0.2.22','x-forwarded-proto':'https',
          ...(session.cookie?{cookie:session.cookie,'x-sa-display':session.display}:{}),
          ...(data?{origin,'content-type':'application/json','content-length':data.length,'x-csrf-token':session.csrf,'idempotency-key':randomUUID()}:{}),...extra}
        const start=performance.now()
        const req=request({host:trustedProxy,port,method:data?'POST':'GET',path:'/me/v1'+path,headers,agent:false,signal:AbortSignal.timeout(20000)})
        const reply=once(req,'response')
        req.end(data)
        const [res]=await reply,parts=[]
        for await(const chunk of res)parts.push(chunk)
        const raw=Buffer.concat(parts).toString(),payload=JSON.parse(raw)
        timings.push(performance.now()-start)
        assert.equal(res.statusCode,expected,path.split('?')[0]+' '+(payload.code??''))
        assert.equal(res.headers['cache-control'],'no-store')
        assert.ok(emails.every(e=>!raw.includes(e))&&!raw.includes('labCode'))
        if(expected>=400){
          assert.ok(Object.keys(payload).every(k=>['request_id','code','message_key','recovery','retry_after'].includes(k)))
          assert.ok(!res.headers['set-cookie'])
        }
        if(payload.csrf)session.csrf=payload.csrf
        const cookie=res.headers['set-cookie']?.[0]
        if(path===closeAccount&&expected===202){
          assert.ok(cookie?.startsWith('__Host-me_sa=;')&&cookie.includes('Max-Age=0'))
          for(const k of Object.keys(session))delete session[k]
        }else if(expected===201&&payload.display){
          assert.ok(cookie?.startsWith('__Host-me_sa=')&&cookie.includes('HttpOnly'))
          session.cookie=cookie.split(';')[0]
          session.display=payload.display
        }else assert.ok(!cookie)
        return payload
      }
      async function enter(email,reauth=false){
        if(!reauth)await call('/bootstrap')
        const {id}=await call('/auth/email-challenges',{email,reauth,locale:'en'})
        for(let n=0;n<80;n++){
          if((await one(admin,'select can_verify from sa.challenges where id=$1',[id]))?.can_verify)break
          await wait(30)
        }
        assert.ok(mailboxData.has(id))
        return call(reauth?'/auth/reauth':'/auth/email-sessions',{email,id,code:mailboxData.get(id)},201)
      }
      return {session,call,enter}
    }
    const visitor=client(),owner=client(),other=client(),device=client()
    await visitor.call('/bootstrap')
    const safety=await visitor.call(help)
    assert.ok(!safety.chatRequired&&!safety.contact&&!safety.approvedDirectory)
    for(const path of [retention,'/complaints/'+randomUUID(),'/deletion-jobs/'+randomUUID()])await visitor.call(path,undefined,401)
    for(const path of [closeAccount,preview,exportData,download])await visitor.call(path,{},401)
    for(const path of [lookup,ask,status])await visitor.call(path,{},403,{'x-csrf-token':secret().toString('base64url')})
    await visitor.call(ask,{category:'THIRD_PARTY'},403,{origin:'https://qualisense.top'})
    assert.equal((await one(admin,'select count(*)::int n from sa.rights_limits')).n,0)
    await visitor.call(ask,{category:'ACCESS_LOST',email:emails[0]},422)
    const guest=await visitor.call(ask,{category:'UNSAFE_MAIL'},202)
    const updated=await visitor.call(status,{credential:guest.credential})
    assert.ok(updated.state==='OPEN'&&updated.credential!==guest.credential)
    assert.equal((await visitor.call(status,{credential:guest.credential},403)).code,'RECEIPT')
    await visitor.call(lookup,{credential:updated.credential},403)
    await visitor.call(lookup+'?credential=invalid',undefined,404)
    console.log('PASS public help, no CSRF bypass, neutral support, body-only credentials and category isolation')
    await owner.enter(emails[0])
    await other.enter(emails[1])
    clock+=61000
    await device.enter(emails[0])
    assert.equal((await owner.call(retention)).chatDays,30)
    await owner.call('/deletion-jobs/'+randomUUID(),undefined,404)
    const complaint=await owner.call('/complaints',{category:'PRIVACY'})
    const ticket='/complaints/'+complaint.id
    assert.equal((await owner.call(ticket)).category,'PRIVACY')
    await other.call(ticket,undefined,404)
    await other.call('/complaints/appeal',{id:complaint.id},409)
    await other.call('/complaints/supplement',{id:complaint.id,detail:'NO_EMAIL'},409)
    await owner.call('/age/appeals',{},403)
    await owner.call(preview,{locale:'en'},403)
    assert.equal((await owner.call(exportData,{},403)).code,'REAUTH')
    const reauth=(await owner.enter(emails[0],true)).reauth_id
    await other.call(exportData,{reauth},403)
    await owner.call(exportData,{reauth,email:emails[1]},422)
    const {grant}=await owner.call(exportData,{reauth},201)
    await other.call(download,{grant},404)
    await device.call(download,{grant},404)
    const copy=await owner.call(download,{grant})
    assert.equal(copy.version,'me-sa-v1')
    assert.equal(copy.manifest.complaints,'separate_review')
    assert.deepEqual(copy.rights,[{id:complaint.id,state:'OPEN'}])
    await owner.call(download,{grant},404)
    const unused=await owner.call(exportData,{reauth},201)
    const en=await owner.call(preview,{reauth,locale:'en'})
    const ar=await owner.call(preview,{reauth,locale:'ar-SA'})
    const submit=({challenge,epoch,locale,notice})=>({challenge,epoch,locale,notice,confirmed:true})
    const acceptedBody=submit(ar)
    assert.equal(ar.pendingExports,1)
    await owner.call(closeAccount,submit(en),422)
    await owner.call(closeAccount,{...acceptedBody,pendingExports:1},422)
    await other.call(closeAccount,acceptedBody,422)
    await owner.call(closeAccount,{...acceptedBody,confirmed:false},422)
    assert.equal((await owner.call(closeAccount,{...acceptedBody,epoch:ar.epoch+1},409)).code,'IMPACT')
    assert.equal((await one(admin,'select count(*)::int n from sa.receipts')).n,0)
    console.log('PASS complaint visibility, export reauth, session-family binding, single download, localized preview and explicit consent')
    const stale=client({...owner.session})
    const accepted=await owner.call(closeAccount,acceptedBody,202)
    assert.ok(accepted.stage==='ACCEPTED'&&accepted.credential&&accepted.backup==='UNVERIFIED')
    await stale.call(closeAccount,acceptedBody,401)
    await stale.call(download,{grant:unused.grant},401)
    await stale.call(retention,undefined,401)
    await device.call('/state',undefined,401)
    await other.call('/state')
    assert.equal((await one(admin,'select count(*)::int n from sa.exports')).n,0)
    assert.equal((await one(admin,'select count(*)::int n from sa.receipts')).n,1)
    await owner.call('/bootstrap')
    await owner.call(lookup,{credential:accepted.id},403)
    await owner.call(lookup,{credential:accepted.credential,id:accepted.id},403)
    await owner.call(status,{credential:accepted.credential},403)
    const receipt=await owner.call(lookup,{credential:accepted.credential})
    assert.deepEqual(Object.keys(receipt).sort(),['backup','credential','deadline','downstream','request_id','stage','support'])
    assert.ok(receipt.credential!==accepted.credential&&receipt.deadline===accepted.deadline)
    await owner.call(lookup,{credential:accepted.credential},403)
    assert.ok(await cleanup(stores.worker,clock))
    const next=await owner.call(lookup,{credential:receipt.credential})
    assert.equal(next.stage,'LOCAL_ERASED')
    assert.equal(next.deadline,accepted.deadline)
    await other.call('/state')
    console.log('PASS single 202, cookie cleared, all former sessions revoked, independent rotating post-deletion lookup')
    for(const [path,bucket,limit] of [[ask,'ASSIST',10],[lookup,'RECEIPT',30],[status,'STATUS',30]]){
      await admin.query("update sa.rights_limits set stamps=array_fill(clock_timestamp(),array[$1::int]) where bucket=$2",[limit,bucket])
      const use=path===ask?{category:'ACCESS_LOST'}:{credential:path===lookup?next.credential:updated.credential}
      assert.equal((await visitor.call(path,use,429)).code,'LIMIT')
      await admin.query("update sa.rights_limits set stamps=array[clock_timestamp()-interval '61 seconds'] where bucket=$1",[bucket])
      await visitor.call(path,use,path===ask?202:200)
    }
    await visitor.call(help)
    assert.equal(calls,0)
    console.log('PASS all three persisted throttles, next window recovers without consuming a limited credential. No external calls.')
    const bootstrap=await other.call('/bootstrap')
    assert.equal('ageVerification' in bootstrap,false)
    assert.deepEqual(bootstrap.ageDeclaration,{minimum:18,version:'SA-18-v1'})
    await other.call('/age/verify',{},404)
    await other.call('/age/checks',{},404)
    const declaration={adult:true,version:'SA-18-v1',locale:'en'}
    await other.call('/age/declarations',{...declaration,adult:'true'},422)
    await other.call('/age/declarations',{...declaration,birth:'TEST'},422)
    await other.call('/consents',decision('SERVICE',true,0,'en'),403)
    const key={'idempotency-key':randomUUID()}
    assert.equal((await other.call('/age/declarations',declaration,200,key)).age,'DECLARED')
    assert.equal((await other.call('/age/declarations',declaration,200,key)).age,'DECLARED')
    await other.call('/age/declarations',declaration,409)
    await other.call('/age/declarations',{...declaration,adult:false},409,key)
    assert.equal((await other.call('/state')).consent,false)
    assert.equal(calls,0)
    console.log('PASS no vendor routes or callbacks, explicit declaration only, no auto-consent or duplicate decision')
    await other.call('/consents',decision('SERVICE',true,0,'en'))
    await other.call('/characters',{template:'leen'},201)
    const baseline={...reads}
    const state=await other.call('/state')
    assert.ok(reads.history>baseline.history&&reads.details>baseline.details)
    const returning=client()
    const expected={...reads}
    for(const exchange of [()=>returning.enter(emails[1]),()=>returning.enter(emails[1],true),
      ()=>returning.call('/auth/refresh',{},201)]){
      const {account,next}=await exchange()
      assert.equal(next,'CHAT')
      assert.deepEqual(account,{age:'DECLARED',consent:true,versions:state.choices})
      expected.account++
      assert.deepEqual(reads,expected)
    }
    console.log('PASS full state control reads history, returning login, reauth and refresh read only session metadata')
    clock+=61000
    const proof=(await returning.enter(emails[1],true)).reauth_id
    const issueExport=async()=>({grant:(await returning.call(exportData,{reauth:proof},201)).grant})
    const early=await issueExport(),late=await issueExport()
    clock+=299999
    await returning.call(download,early)
    clock++
    assert.equal((await returning.call(download,late,403)).code,'REAUTH')
    await returning.enter(emails[1],true)
    await returning.call('/auth/refresh',{},201)
    assert.equal((await returning.call(download,late,403)).code,'REAUTH')
    clock+=61000
    await returning.enter(emails[1],true)
    await returning.call(download,late)
    await returning.call(download,late,404)
    assert.equal(calls,0)
    console.log('PASS download requires recent reauth before five minutes, refresh loses proof, reauth recovers unused grant once')
    timings.sort((a,b)=>a-b)
    console.log('MEASURE HTTP count',timings.length,'p95_ms',timings[Math.ceil(timings.length*.95)-1].toFixed(1),
      'max_ms',timings.at(-1).toFixed(1),'over_1s',timings.filter(t=>t>1000).length)
  }finally{await app.close()}
})
