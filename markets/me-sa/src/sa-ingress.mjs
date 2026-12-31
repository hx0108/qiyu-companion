// Behind one TLS terminator on the same host. No default listener, credentials or routes.
// The terminator must REPLACE Host, X-Forwarded-For, X-Forwarded-Proto and X-SA-Proxy.
// The handler owns session validation, CSRF equality, idempotency and all application policy.
import {createServer} from 'node:http'
import {randomUUID,timingSafeEqual} from 'node:crypto'
import {isSaudiSiteHost} from './site-host.mjs'
import {networkSource} from './verification-mail.mjs'
import {idValid} from './content.mjs'

const maxBody=65536
const cookieName='__Host-me_sa'
const token=/^[A-Za-z0-9_-]{43}$/
const binding=/^[A-Za-z0-9_-]{32,128}$/
const sessionRoutes=new Set(['/me/v1/auth/email-sessions','/me/v1/auth/refresh','/me/v1/auth/reauth','/me/v1/privacy/unlock'])
const methods=new Set(['GET','POST','PUT','DELETE','PATCH'])
const custom=new Set(['x-forwarded-for','x-forwarded-proto','x-sa-proxy','x-sa-display','x-csrf-token'])
const denied=new Set(['authorization','proxy-authorization','forwarded','transfer-encoding','content-encoding','upgrade','trailer','expect'])
const safeHeaders=Object.freeze({
  'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
  'Cross-Origin-Resource-Policy':'same-origin','Cross-Origin-Opener-Policy':'same-origin',
  'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'Permissions-Policy':'camera=(), microphone=(), geolocation=()'
})
const reasons=new Map([[400,'INVALID'],[401,'AUTH'],[403,'DENIED'],[404,'NOT_FOUND'],[405,'METHOD'],
  [409,'CONFLICT'],[413,'TOO_LARGE'],[415,'MEDIA_TYPE'],[422,'INVALID'],[429,'LIMIT'],[503,'UNAVAILABLE']])
const publicCodes=new Set(['AUTH','REAUTH','ELIGIBILITY','INVALID','NOT_FOUND','CONFIRM','VERSION','IMPACT',
  'DELETION_IMPACT_CHANGED',
  'KEY_CONFLICT','EXISTS','REVIEW','REPLACE','EXPIRED','LIMIT','SOURCE','RECEIPT','PAUSED','TRANSITION','UNAVAILABLE'])
const plain=value=>value!==null&&typeof value==='object'&&Object.getPrototypeOf(value)===Object.prototype

function requireConfig(ok){if(!ok)throw Error('INGRESS_CONFIG')}
function staticType(path){
  if(path==='/')return 'text/html; charset=utf-8'
  if(path==='/story.png'||path==='/samarna.png')return 'image/png'
  if(!/^\/[a-z0-9-]+\.(?:mjs|js|webp|css)$/.test(path))return null
  if(path.endsWith('.webp'))return 'image/webp'
  return path.endsWith('.css')?'text/css; charset=utf-8':'text/javascript; charset=utf-8'
}

function routeList(routes){
  requireConfig(Array.isArray(routes)&&routes.length>0&&new Set(routes).size===routes.length)
  const allow=routes.map(route=>{
    requireConfig(typeof route==='string')
    const [method,path,extra]=route.split(' ')
    requireConfig(methods.has(method)&&extra===undefined&&!!path&&
      (method==='GET'&&staticType(path)||/^\/me\/v1(?:\/(?:[a-z0-9][a-z0-9-]*|:id))+$/.test(path)))
    return {method,parts:path.split('/')}
  })
  return (verb,path)=>{
    const actual=path.split('/')
    return allow.some(({method,parts})=>method===verb&&parts.length===actual.length&&
      parts.every((part,i)=>part===':id'?idValid(actual[i]):part===actual[i]))
  }
}

function authorize(req,host,peer,secret,writing){
  const h=req.headers
  if(req.socket.remoteAddress!==peer||req.socket.localAddress!==peer||
    h.host!==host||h['x-forwarded-proto']!=='https'||!h['x-forwarded-for']||
    typeof h['x-sa-proxy']!=='string'||!token.test(h['x-sa-proxy'])||
    !timingSafeEqual(secret,Buffer.from(h['x-sa-proxy']))||
    (writing||h.origin!==undefined)&&h.origin!=='https://'+host||
    h['sec-fetch-site']!==undefined&&h['sec-fetch-site']!=='same-origin'&&(writing||h['sec-fetch-site']!=='none'))return null
  for(const [name,values] of Object.entries(req.headersDistinct)){
    if(denied.has(name)||name.startsWith('x-')&&!custom.has(name)&&
      !(name==='x-sa-locale'&&req.url.startsWith('/me/v1/stor')&&['ar-SA','en'].includes(h[name]))||values.length!==1)return null
  }
  const csrf=h['x-csrf-token'],key=h['idempotency-key'],display=h['x-sa-display']
  if((writing||csrf!==undefined)&&!binding.test(csrf)||(writing||key!==undefined)&&!idValid(key)||
    display!==undefined&&!binding.test(display))return null
  let session
  if(h.cookie!==undefined){
    if(!h.cookie.startsWith(cookieName+'='))return null
    session=h.cookie.slice(cookieName.length+1)
    if(!token.test(session))return null
  }
  // Reject lists, zones, ports and non-IP values. Collapse mapped IPv4 before rate accounting.
  try{return {source:networkSource(h['x-forwarded-for']),session,csrf,key,display,...(h['x-sa-locale']?{locale:h['x-sa-locale']}:{})}}
  catch{return null}
}

async function jsonObject(req){
  const chunks=[]
  let size=0
  for await(const chunk of req){
    size+=chunk.length
    if(size>maxBody)return null
    chunks.push(chunk)
  }
  const raw=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))
  const body=JSON.parse(raw)
  if(req.url.startsWith('/me/v1/stor')){
    // Story inputs are flat records. Compare decoded keys before JSON.parse's last-wins semantics.
    const seen=new Set()
    for(const m of raw.matchAll(/"(?:[^"\\]|\\.)*"/gs)){
      if(!raw.slice(m.index+m[0].length).trimStart().startsWith(':'))continue
      const key=JSON.parse(m[0])
      if(seen.has(key))return null
      seen.add(key)
    }
  }
  return plain(body)?body:null
}

function cookie(value){
  return cookieName+'='+(value??'')+'; Path=/; Secure; HttpOnly; SameSite=Strict'+(value===null?'; Max-Age=0':'')
}
function failure(res,requestId,status,info){
  const code=publicCodes.has(info?.body?.code)?info.body.code:reasons.get(status)
  const retry=status===429?(Number.isSafeInteger(info?.retryAfter)&&info.retryAfter>0?info.retryAfter:60):null
  const recovery=retry||status===503?'RETRY_LATER':status===401||code==='REAUTH'?'REAUTH':'NONE'
  const body={request_id:requestId,code,recovery,message_key:'gateway.'+code.toLowerCase()}
  if(retry)body.retry_after=retry
  res.writeHead(status,{...safeHeaders,'Content-Type':'application/json; charset=utf-8',Connection:'close',
    ...(retry?{'Retry-After':String(retry)}:{}),...(info?.session===null?{'Set-Cookie':cookie(null)}:{})})
  res.end(JSON.stringify(body))
}
function reply(res,requestId,method,path,result,activeSession){
  if(!plain(result))return failure(res,requestId,503)
  const {status,body,session}=result
  if(reasons.has(status))return failure(res,requestId,status,result)
  if(![200,201,202,204].includes(status))return failure(res,requestId,503)
  const mime=staticType(path)
  if(mime){
    if(status!==200||!Buffer.isBuffer(body)||session!==undefined)return failure(res,requestId,503)
    res.writeHead(200,{...safeHeaders,'Content-Type':mime})
    return res.end(body)
  }
  if(session!==undefined&&session!==null&&(method!=='POST'||!sessionRoutes.has(path)||
    typeof session!=='string'||!token.test(session)))return failure(res,requestId,503)
  if(status!==204&&!plain(body))return failure(res,requestId,503)
  const response=status===204?undefined:JSON.stringify({...body,request_id:requestId},(field,value)=>{
    if(/^(?:token|access_?token|refresh_?token|password|api_?key|authorization|set-cookie|labCode)$/i.test(field))
      throw Error('PRIVATE_FIELD')
    return value
  })
  // Neither a previous nor a rotated bearer may leave the HttpOnly channel, regardless of field name.
  if(response&&[activeSession,session].some(value=>value&&response.includes(value)))return failure(res,requestId,503)
  res.writeHead(status,{...safeHeaders,'Content-Type':'application/json; charset=utf-8',
    ...(session===undefined?{}:{'Set-Cookie':cookie(session)})})
  res.end(response)
}

export function createSaudiIngress({host,trustedProxy,proxySecret,routes,handle}={}){
  requireConfig(isSaudiSiteHost(host)&&['127.0.0.1','::1'].includes(trustedProxy)&&
    Buffer.isBuffer(proxySecret)&&proxySecret.length===32&&typeof handle==='function')
  const secret=Buffer.from(proxySecret.toString('base64url')),allowed=routeList(routes)
  const server=createServer({maxHeaderSize:16384,headersTimeout:5000,requestTimeout:10000},async(req,res)=>{
    const requestId=randomUUID(),path=req.url,method=req.method,writing=method!=='GET'
    const reject=status=>failure(res,requestId,status)
    try{
      if(!methods.has(method))return reject(405)
      const caller=authorize(req,host,trustedProxy,secret,writing)
      if(!caller)return reject(403)
      if(path.length>512||!allowed(method,path))return reject(404)
      const size=Number(req.headers['content-length']??0)
      if(!Number.isSafeInteger(size)||size>maxBody)return reject(413)
      if(!writing&&size!==0)return reject(400)
      let body
      if(writing){
        if(!/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers['content-type']??''))return reject(415)
        try{body=await jsonObject(req)}catch{return reject(422)}
        if(!body)return reject(422)
      }
      const context=staticType(path)?{source:caller.source}:caller
      const result=await handle({method,path,...context,body,requestId})
      if(!res.destroyed)reply(res,requestId,method,path,result,caller.session)
    }catch{
      if(!res.headersSent&&!res.destroyed)reject(503)
      else res.destroy()
    }
  })
  server.on('checkContinue',(_,res)=>failure(res,randomUUID(),403))
  server.on('checkExpectation',(_,res)=>failure(res,randomUUID(),403))
  return server
}
