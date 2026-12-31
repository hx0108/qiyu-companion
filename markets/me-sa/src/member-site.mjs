// The owner of the four pools controls their lifetime. No migrations, database URLs,
// secret discovery, certificate trust changes, budget grants or DNS changes here.
import {createHash,createPrivateKey,randomBytes,X509Certificate} from 'node:crypto'
import {once} from 'node:events'
import {createSecureContext} from 'node:tls'
import {idValid} from './content.mjs'
import {one,verifyAgeDeclaration,verifyStores,verifyProductionStores,memberMailAllowed} from './data.mjs'
import {saApplicationHost as host} from './site-host.mjs'
import {createMemberEdge,memberSocketPort} from './member-edge.mjs'
import {takeMemberListeners} from './member-listener.mjs'

const loopback='127.0.0.1'
const keys=['port','cert','key','realm','identitySecret','webSecret','resendKey','modelKey','feedbackSecret','send','stores']
const exact=(item,names)=>item&&Object.getPrototypeOf(item)===Object.prototype&&
  Reflect.ownKeys(item).length===names.length&&names.every(name=>Object.hasOwn(item,name))
function check(ok){if(!ok)throw Error('MEMBER_CONFIG')}
function validCertificate(key,cert){
  try{
    const leaf=new X509Certificate(cert)
    if(!Buffer.isBuffer(key)||!Buffer.isBuffer(cert)||leaf.ca||
      leaf.checkHost(host,{subject:'never',wildcards:false})!==host||!leaf.checkPrivateKey(createPrivateKey(key))||
      Date.parse(leaf.validFrom)>Date.now()||Date.parse(leaf.validTo)<=Date.now())throw Error()
    createSecureContext({key,cert,minVersion:'TLSv1.2'})
  }catch{throw Error('MEMBER_TLS')}
}
async function bind(server,port){
  server.listen({host:loopback,port,exclusive:true})
  await once(server,'listening')
  const address=server.address()
  check(address.address===loopback)
  return address.port
}
async function stop(server){
  if(server?.listening)await new Promise((resolve,reject)=>server.close(err=>err?reject(err):resolve()))
}

// Only this constructor can mark a site. Neither caller-owned pools nor config
// objects ever carry a mark, and raw pools remain ineligible for member access.
const bindings=new WeakMap(),storyChannels=new WeakMap()
export function siteStories(site){return storyChannels.get(site)}
export function productionMemberBinding(target){return bindings.get(target)}
function snapshot(pools){
  return Object.freeze(Object.fromEntries(Object.entries(pools).map(([name,pool])=>{
    check(typeof pool?.query==='function'&&typeof pool.connect==='function')
    return [name,Object.freeze({query:pool.query.bind(pool),connect:pool.connect.bind(pool)})]
  })))
}
async function admit(stores,realm,releaseDigest,publicRegistration=false){
  await verifyProductionStores(stores,realm)
  const gate=async sql=>{
    const row=await one(stores.ops,sql,[releaseDigest])
    if(typeof row?.ok!=='boolean')throw Error('MEMBER_UNAVAILABLE')
    return row.ok
  }
  const authorized=()=>gate('select sa.member_authorized($1) as ok')
  const releaseValid=()=>gate('select sa.member_release_valid($1) as ok')
  if(!await authorized())throw Error('MEMBER_START')
  const result=await one(stores.ops,"select to_regclass('sa.public_registration') is not null as public_mode")
  check(result?.public_mode===publicRegistration)
  if(publicRegistration){
    const {publicPolicy}=await import('./pilot-disclosure.mjs')
    const policyHash=createHash('sha256').update(JSON.stringify(publicPolicy)).digest('hex')
    check((await one(stores.ops,'select sa.public_ready($1,$2) as ok',[releaseDigest,policyHash]))?.ok===true)
  }
  const site=Object.freeze({realm,authorized,releaseValid,publicRegistration})
  bindings.set(stores,site)
  bindings.set(stores.identity,site)
  return site
}
const guarded=(fn,allowed)=>async(...args)=>{
  if(!await allowed())throw Error('MEMBER_UNAVAILABLE')
  return fn(...args)
}
export async function startMemberSite(config){return start(config,false)}
export async function startProductionMemberSite(config){return start(config,true)}
export async function startSocketMemberSite(config,addresses){
  const listeners=takeMemberListeners(addresses)
  try{return await start(config,true,listeners)}
  catch(error){await listeners.close();throw error}
}
async function start(config,production,listeners){
  const open=production&&config?.publicRegistration===true
  const stories=open&&config.stories===true
  check(exact(config,production?[...keys,'releaseDigest',...(open?['publicRegistration']:[]),...(stories?['stories']:[])]:keys))
  const {port,key,cert,realm,identitySecret,webSecret,resendKey,modelKey,feedbackSecret,send,stores:pools,releaseDigest}=config
  check(!production||typeof releaseDigest==='string'&&/^[a-f0-9]{64}$/.test(releaseDigest))
  check(exact(pools,['identity','app','worker','ops'])&&idValid(realm)&&
    (listeners?port===memberSocketPort:port===0||Number.isSafeInteger(port)&&port>=1024&&port<=65535)&&
    typeof send==='function'&&send!==globalThis.fetch&&typeof feedbackSecret==='string'&&
    /^whsec_[A-Za-z0-9+/]{32,128}={0,2}$/.test(feedbackSecret))
  const secrets=[identitySecret,webSecret,Buffer.from(feedbackSecret.slice(6),'base64')]
  check(secrets.slice(0,2).every(x=>Buffer.isBuffer(x)&&x.length===32)&&
    new Set(secrets.map(x=>x.toString('hex'))).size===3)
  validCertificate(key,cert)
  const stores=production?snapshot(pools):pools
  const {createMemberTransports}=await import('./member-transports.mjs')
  const adapters=createMemberTransports({resendKey,modelKey,send})
  const proxySecret=randomBytes(32)
  let hook,app,edge,closing
  // Drain in dependency order. A failed mail settlement still closes the receiver.
  const close=()=>closing??=(async()=>{
    let failed=false
    for(const fn of [()=>listeners?listeners.close():stop(edge),()=>app?.close(),()=>hook?.close()]){
      try{await fn()}catch{failed=true}
    }
    if(failed)throw Error('MEMBER_DRAIN')
  })()
  try{
    const site=production?await admit(stores,realm,releaseDigest,open):null
    if(!site){
      if(await verifyStores(stores)!==realm)throw Error('STORE_MISMATCH')
      await verifyAgeDeclaration(stores)
    }
    const ledger=await one(stores.worker,`select
      has_function_privilege(current_user,to_regprocedure('sa_luna.available()'),'EXECUTE') and
      has_function_privilege(current_user,to_regprocedure('sa_luna.reserve(uuid,text,integer)'),'EXECUTE') and
      has_function_privilege(current_user,to_regprocedure('sa_luna.settle(uuid,text,integer,integer,integer,integer,bigint)'),'EXECUTE') and
      not has_table_privilege(current_user,to_regclass('sa_luna.budget'),'SELECT,UPDATE') as ready`)
    if(!ledger?.ready)throw Error('LUNA_LEDGER')
    if(site&&(await one(stores.worker,'select sa_luna.available() as ok'))?.ok!==true)throw Error('LUNA_LEDGER')
    const {startResendFeedback}=await import('./resend-feedback.mjs')
    const {createRegisteredMailbox}=await import('./registered-mail.mjs')
    const {createSaudiApplication}=await import('./sa-application.mjs')
    if(stories){
      const {memberChannel}=await import('./story/member-channel.mjs')
      const {sendStoryHttps}=await import('./member-https.mjs')
      storyChannels.set(site,await memberChannel({worker:stores.worker,token:modelKey,authorized:site.authorized,transport:sendStoryHttps}))
    }
    const transport=site?guarded(adapters.transport,site.authorized):adapters.transport
    hook=await startResendFeedback(stores.identity,feedbackSecret)
    const model={config:{QIYU_ME_SA_OPENAI_API_KEY:modelKey},transport}
    const mailbox=site?(envelope,signal)=>{
      const id=envelope.id
      const post=guarded(adapters.post,()=>memberMailAllowed(site,stores.identity,id))
      return createRegisteredMailbox({feedback:hook.feedback,post})(envelope,signal)
    }:createRegisteredMailbox({feedback:hook.feedback,post:adapters.post})
    app=await createSaudiApplication({host,trustedProxy:loopback,realm,stores,model,mailbox,
      identitySecret,webSecret,proxySecret})
    const appPort=await bind(app.server,0)
    const options={key,cert,proxySecret,appPort,feedbackUrl:hook.url}
    if(stories)options.storyRoute=(await import('./story/routes.mjs')).storyEdgeRoute
    if(!listeners)edge=createMemberEdge(options)
    if(site&&!await site.authorized())throw Error('MEMBER_START')
    const bound=listeners?await listeners.listen(options):await bind(edge,port)
    return Object.freeze({port:bound,close})
  }catch(error){
    await close()
    if(error?.code==='EADDRINUSE')throw Error('MEMBER_PORT_BUSY')
    throw Error('MEMBER_START')
  }
}
