// Server-only composition. No default listeners, invitations, credentials, fixtures or outbound transports.
import {createHmac,timingSafeEqual} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {ageProviderProfile,isAgeReference} from './age-provider.mjs'
import {ageEligible} from './policy.mjs'
import {saApplicationHost} from './site-host.mjs'
import {createSaudiIngress} from './sa-ingress.mjs'
import {createRegisteredIdentity} from './registered-identity.mjs'
import {createLunaRuntime,createMemberLunaRuntime,createLunaLedger} from './luna-runtime.mjs'
import {createService} from './service.mjs'
import {noticesFor} from './consent.mjs'
import {one,verifyAgeDeclaration} from './data.mjs'
import {productionMemberBinding} from './member-site.mjs'

const actions=new Map(Object.entries({
  '/consents':'consent','/characters':'character','/conversations':'thread','/preferences':'style',
  '/preferences/candidate':'candidate','/preferences/confirm':'confirm','/preferences/reject':'reject',
  '/preferences/undo':'undo',
  '/preferences/suspend':'suspend','/preferences/delete':'delete','/turns/cancel':'cancel',
  '/companion-access':'pause','/conversations/pause':'pauseThread','/complaints':'complaint',
  '/complaints/appeal':'appeal','/complaints/supplement':'supplement'
}))
const publicRights=new Map([
  ['/rights/requests','ASSIST'],['/rights/requests/status','STATUS'],['/rights/receipt-lookup','RECEIPT']
])
const assets=new Map([['/','member.html'],['/member.mjs','member.mjs'],['/member.css','member.css'],
  ['/welcome-scenes.webp','welcome-scenes.webp'],['/welcome-oasis.webp','welcome-oasis.webp'],
  ['/samarna.png','samarna.png'],['/scenes.webp','scenes.webp'],['/oasis.webp','oasis.webp']])
const routes=['GET /bootstrap','GET /state','GET /age/status','GET /turns/:id','GET /settings/devices',
  'GET /help/safety','GET /privacy/retention','GET /complaints/:id','GET /deletion-jobs/:id',
  'GET /messages/:id/memory-references','GET /relationship-assets/:id/deletion-impact','GET /relationship-assets/:id/source',
  'POST /age/appeals','POST /data-exports','POST /data-exports/download',
  'POST /account-deletion-challenges','POST /account-deletions',
  ...Array.from(publicRights.keys(),path=>'POST '+path),
  'GET /entitlements','POST /interaction-activity/heartbeat','POST /interaction-activity/reminders/ack',
  'POST /auth/email-challenges','POST /auth/email-sessions','POST /auth/reauth','POST /auth/refresh',
  'POST /auth/logout','POST /privacy/lock','POST /privacy/unlock',
  'POST /conversations/:id/messages',...Array.from(actions.keys(),key=>'POST '+key)]
  .map(x=>x.replace(' /',' /me/v1/'))
routes.push(...Array.from(assets.keys(),path=>'GET '+path))
const memberErasureRoutes=['messages','conversations'].flatMap(type=>[
  'GET /me/v1/'+type+'/:id/deletion-impact','DELETE /me/v1/'+type+'/:id'
])
const errors={AUTH:401,REAUTH:403,ELIGIBILITY:403,DENIED:403,NOT_FOUND:404,KEY_CONFLICT:409,
  DELETION_IMPACT_CHANGED:409,
  VERSION:409,EXISTS:409,REVIEW:409,REPLACE:409,EXPIRED:409,PAUSED:409,TRANSITION:409,
  INVALID:422,CONFIRM:422,SOURCE:422,AGE_REFERENCE:422,LIMIT:429,IMPACT:409,RECEIPT:403}
const fail=(ok,code='INVALID')=>{if(!ok)throw Error(code)}
const fields=(body,allowed)=>fail(Object.keys(body).every(k=>allowed.includes(k)))
const ok=(body,status=200)=>({status,body})
const match=(expected,candidate)=>typeof candidate==='string'&&Buffer.byteLength(candidate)===expected.length&&
  timingSafeEqual(Buffer.from(expected),Buffer.from(candidate))

export async function createSaudiApplication(options={}){
  // The member surface never accepts a verification provider or a message reviewer.
  fail(!('ageSource' in options)&&!('obtainAgeReference' in options)&&options.model&&
    Object.keys(options.model).every(k=>['config','transport','timeoutMs'].includes(k)),'SITE_CONFIG')
  return compose(options,false)
}

// Legacy synthetic contract tests only, pinned to the reserved .test issuer used by the fixture.
// No request or environment variable can turn a member instance into this test harness.
export async function createSignedFixtureApplication(options={}){
  const source=ageProviderProfile(options.ageSource)
  fail(source?.challenge(Buffer.alloc(32).toString('base64url')).iss==='https://age.provider.test'&&
    typeof options.obtainAgeReference==='function','SITE_CONFIG')
  return compose(options,true)
}
async function compose({host,trustedProxy,proxySecret,identitySecret,webSecret,
  realm,stores,ageSource,obtainAgeReference,model,mailbox,now=Date.now,storyChannel,storyLocalSession=false},fixture){
  const secrets=[identitySecret,webSecret,proxySecret]
  fail(host===saApplicationHost&&['127.0.0.1','::1'].includes(trustedProxy)&&
    secrets.every(s=>Buffer.isBuffer(s)&&s.length===32)&&new Set(secrets.map(s=>s.toString('hex'))).size===3,'SITE_CONFIG')
  const signingKey=Buffer.from(webSecret)
  const digest=(purpose,token,period=0)=>createHmac('sha256',signingKey)
    .update(JSON.stringify(['sa-v1',host,realm,purpose,token??null,period])).digest('base64url')
  const bucket=()=>Math.floor(now()/900000)
  const csrfFor=(token,n=bucket())=>digest('csrf',token,n)
  const displayFor=token=>digest('display',token)
  const pending=new Set()
  let failed=false
  const trackDelivery=settlement=>{
    const task=settlement.catch(()=>{failed=true}).finally(()=>pending.delete(task))
    pending.add(task)
  }
  const site=productionMemberBinding(stores)
  if(site)fail(!fixture&&site.realm===realm,'SITE_CONFIG')
  else if(!fixture)await verifyAgeDeclaration(stores)
  const disclosure=site?(await import('./pilot-disclosure.mjs'))[site.publicRegistration?'publicDisclosure':'pilotDisclosure']:null
  const notices=noticesFor(disclosure)
  let storyB2
  const memberChannel=site&&(await import('./member-site.mjs')).siteStories(site)
  if(memberChannel){
    fail(!fixture&&!storyChannel&&!storyLocalSession&&site.publicRegistration,'SITE_CONFIG')
    const store=await import('./story/store.mjs')
    storyB2={...store,...await import('./story/routes.mjs'),channel:memberChannel}
  }else if(storyChannel){
    fail(!site&&!fixture,'SITE_CONFIG')
    const store=await import('./story/store.mjs')
    await store.storyReady(stores.app)
    storyB2={...store,...await import('./story/routes.mjs'),channel:storyChannel}
  }
  const generate=(fixture?createLunaRuntime:createMemberLunaRuntime)({...model,ledger:createLunaLedger(stores.worker)})
  const auth=await createRegisteredIdentity({stores,realm,secret:identitySecret,mailbox,trackDelivery,now})
  const engine=createService({stores,auth,ageSource,generate,now,allowAgeDeclaration:!fixture,requireManualOptIn:!fixture,
    consentNotices:notices,storyB2})

  async function exchange(proof){
    const state=await engine.sessionSummary(proof.token)
    const next=!ageEligible(state.age)?'AGE':!state.consent?'CONSENT':!state.persona_version?'CHARACTER':'CHAT'
    return {status:201,session:proof.token,body:{
      market:'SA',account:{age:state.age,consent:state.consent,versions:state.choices},next,
      display:displayFor(proof.token),csrf:csrfFor(proof.token),reauth_id:proof.reauth}}
  }
  async function dispatch({path:full,method,session,source,key,body,csrf,display,locale}){
    if(storyB2&&(full==='/'||storyB2.storyFiles.includes(full.slice(1))))
      return ok(await storyB2.storyAsset(full==='/'?'member.html':full.slice(1)))
    if(assets.has(full))return ok(await readFile(new URL('../web/'+assets.get(full),import.meta.url)))
    const path=full.slice('/me/v1'.length)
    if(path==='/bootstrap')return ok({market:'SA',csrf:csrfFor(session),notices,...(disclosure?{disclosure}:{}),
      ...(storyB2?{stories:true,localSession:storyLocalSession===true}:{}),
      ...(fixture?{ageVerification:{available:true}}:{ageDeclaration:{minimum:18,version:'SA-18-v1'}})})
    if(path==='/help/safety')return ok({chatRequired:false,contact:false,approvedDirectory:false})
    if(method!=='GET'){
      const n=bucket()
      fail(match(csrfFor(session,n),csrf)||match(csrfFor(session,n-1),csrf),'DENIED')
    }
    // Pausing the service must not close local privacy controls or rights.
    // Reauthentication mail remains available during a pause only while signed.
    if(site&&method==='POST'){
      if(path==='/auth/email-challenges'||path==='/auth/email-sessions')
        fail(await site.releaseValid(),'UNAVAILABLE')
      else if(path.endsWith('/messages')||path==='/age/declarations'||
        ['character','thread','style','candidate','confirm','undo'].includes(actions.get(path))||
        path==='/consents'&&body.allowed===true||
        ['pause','pauseThread','suspend'].includes(actions.get(path))&&body.paused===false)
        fail(await site.authorized(),'UNAVAILABLE')
    }
    // Resolve only the supplied capability, never the browser's current or previous account.
    const rightsBucket=publicRights.get(path)
    if(rightsBucket){
      fail((await one(stores.identity,'select sa.reserve_rights($1) ok',[rightsBucket])).ok,'LIMIT')
      if(rightsBucket==='ASSIST'){
        fields(body,['category'])
        return ok(await engine.anonymous(body.category),202)
      }
      fail(Object.keys(body).length===1&&Object.hasOwn(body,'credential'),'RECEIPT')
      return ok(rightsBucket==='RECEIPT'?await engine.receiptProgress(body.credential):await engine.guestStatus(body.credential))
    }
    const bound=session&&match(displayFor(session),display)
    if(path==='/auth/email-challenges'){
      if(site?.publicRegistration){
        fields(body,['email','locale','reauth','registration'])
        fail(body.registration===disclosure.version)
      }else fields(body,['email','locale','reauth'])
      fail(body.reauth===undefined||typeof body.reauth==='boolean')
      if(body.reauth)fail(bound,'AUTH')
      fail(!failed,'UNAVAILABLE')
      return ok(await auth.challenge(body.email,body.reauth?session:undefined,{source,key,locale:body.locale??'ar-SA'}))
    }
    if(path==='/auth/email-sessions')return exchange(await auth.login(body))
    fail(bound,'AUTH')
    if(storyB2&&(path.startsWith('/stor')||path.startsWith('/deletion-jobs/'))){
      const result=await engine.story({path,method,session,key,body,locale})
      if(result.status!==404||path.startsWith('/stor'))return result
    }
    if(path==='/auth/reauth')return exchange(await auth.reauthenticate(body,session))
    if(path==='/privacy/unlock')return exchange(await auth.unlock(body,session))
    if(path==='/auth/refresh'){
      fields(body,[])
      return exchange(await auth.refresh(session))
    }
    if(path==='/auth/logout'){
      fields(body,['scope','reauth_id'])
      const result=await auth.logout(session,body.scope,body.reauth_id,key)
      return {session:null,...ok(result)}
    }
    if(path==='/privacy/lock'){
      fields(body,[])
      await auth.lock(session)
      return ok({locked:true})
    }
    if(path==='/state')return ok(await engine.state(session))
    if(path==='/privacy/retention'){
      fail(await auth.session(session),'AUTH')
      return ok({chatDays:30,confirmedSeparate:true,trialDays:35})
    }
    if(method==='GET'&&path.startsWith('/complaints/'))return ok(await engine.ticket(session,path.split('/')[2]))
    if(method==='GET'&&path.startsWith('/deletion-jobs/'))return ok(await engine.job(session,path.split('/')[2]))
    if(!fixture&&(method==='DELETE'||method==='GET'&&path.endsWith('/deletion-impact'))){
      const [,type,id]=path.split('/')
      const scope=type==='messages'?'message':type==='conversations'?'thread':null
      if(scope)return method==='DELETE'
        ?ok(await engine.eraseMember(session,scope,id,body,key),202)
        :ok(await engine.previewErase(session,scope,id))
    }
    if(method==='GET'&&path.startsWith('/messages/')&&path.endsWith('/memory-references'))
      return ok(await engine.evidence(session,path.split('/')[2]))
    if(method==='GET'&&path.startsWith('/relationship-assets/')){
      const [,,id,action]=path.split('/')
      if(action==='deletion-impact')return ok(await engine.impact(session,id))
      if(action==='source')return ok(await engine.source(session,id))
    }
    if(path==='/age/appeals'){
      fields(body,[])
      return ok(await engine.write(session,'complaint',{category:'AGE_APPEAL'},key),202)
    }
    if(path==='/data-exports'){
      fields(body,['reauth'])
      return ok({grant:await engine.createExport(session,body.reauth)},201)
    }
    if(path==='/data-exports/download'){
      fields(body,['grant'])
      return ok(await engine.download(session,body.grant,{requireRecentReauth:true}))
    }
    if(path==='/account-deletion-challenges'){
      fields(body,['reauth','locale'])
      return ok(await engine.previewClose(session,body.reauth,body.locale,{includePendingExports:true}))
    }
    if(path==='/account-deletions'){
      const accepted=await engine.close(session,body,key)
      return {session:null,...ok(accepted,202)}
    }
    if(path==='/entitlements')return ok(await engine.entitlements(session))
    if(path==='/interaction-activity/heartbeat')return ok(await engine.heartbeat(session,body))
    if(path==='/interaction-activity/reminders/ack')return ok(await engine.acknowledgeBreak(session,body))
    if(path==='/settings/devices')return ok({devices:await auth.devices(session)})
    if(path==='/age/status')return ok(await engine.ageStatus(session))
    if(!fixture&&path==='/age/declarations'){
      fields(body,['adult','version','locale'])
      return ok(await engine.write(session,'declareAge',body,key))
    }
    if(fixture&&(path==='/age/checks'||path==='/age/verify')){
      const submitted=path==='/age/checks'
      fields(body,submitted?['reference']:[])
      if(submitted)fail(isAgeReference(body.reference))
      fail(obtainAgeReference,'UNAVAILABLE')
      const actor=await auth.session(session)
      fail(actor,'AUTH')
      const status=await engine.ageStatus(session)
      if(status.age!=='PENDING')return ok(status)
      // The trusted provider must bind any returned reference to this subject and attempt.
      // Neither a browser-supplied conclusion nor a reference alone is proof of adulthood.
      const signal=AbortSignal.timeout(8000)
      const reference=await obtainAgeReference({subject:digest('age',actor.owner),attempt:key,
        reference:body.reference,signal})
      fail(!signal.aborted&&isAgeReference(reference)&&(!submitted||reference===body.reference),'UNAVAILABLE')
      return ok(await engine.write(session,'age',{assertion:reference},key))
    }
    if(method==='GET'&&path.startsWith('/turns/'))return ok(await engine.status(session,path.split('/')[2]))
    if(path.endsWith('/messages')){
      fields(body,['id','text','language','instance'])
      fail(body.id===key,'KEY_CONFLICT')
      const result=await engine.send(session,{...body,thread:path.split('/')[2]})
      return ok(result,['RESERVED','DISPATCHED','UNKNOWN'].includes(result.state)?202:200)
    }
    const action=actions.get(path)
    fail(action,'NOT_FOUND')
    return ok(await engine.write(session,action,body,key),['thread','character'].includes(action)?201:200)
  }
  const enabledRoutes=routes.concat(fixture?['POST /me/v1/age/verify','POST /me/v1/age/checks']:['POST /me/v1/age/declarations',...memberErasureRoutes])
  if(storyB2)enabledRoutes.push(...storyB2.storyRoutes)
  const server=createSaudiIngress({host,proxySecret,trustedProxy,routes:enabledRoutes,handle:async input=>{
    try{return await dispatch(input)}
    catch(error){
      const code=Object.hasOwn(errors,error?.message)?error.message:'UNAVAILABLE'
      return {status:errors[code]??503,body:{code}}
    }
  }})
  return {server,async close(){
    if(server.listening)await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()))
    await Promise.all(pending)
    if(failed)throw Error('MAIL_SETTLEMENT')
  }}
}
