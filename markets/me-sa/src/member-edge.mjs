// Direct TLS termination for a single member site. No external destinations, DNS or environment reads.
// The deployment binds this server. The application and feedback listener both bind IPv4 loopback.
import {createServer} from 'node:https'
import {request} from 'node:http'
import {createSecureContext} from 'node:tls'
import {X509Certificate} from 'node:crypto'
import {pipeline} from 'node:stream/promises'
import {createGzip} from 'node:zlib'
import {saApplicationHost as host} from './site-host.mjs'
import {networkSource} from './verification-mail.mjs'
import {idValid} from './content.mjs'

const ip='127.0.0.1',hook='/resend/events',origin='https://'+host
export const memberSocketPort=18443
const socketAuthority=host+':'+memberSocketPort,socketOrigin='https://'+socketAuthority
const maxBody=65536,maxResponse=128*1024*1024
const assets=new Map([['/','text/html'],['/en','text/html'],['/ar','text/html'],['/member.css','text/css'],['/member.mjs','text/javascript'],
  ['/welcome-scenes.webp','image/webp'],['/welcome-oasis.webp','image/webp'],
  ['/samarna.png','image/png'],['/scenes.webp','image/webp'],['/oasis.webp','image/webp']])
const authPaths=new Set(['/me/v1/auth/email-sessions','/me/v1/auth/reauth','/me/v1/auth/refresh','/me/v1/privacy/unlock'])
const appHeaders=['content-type','origin','sec-fetch-site','x-csrf-token','idempotency-key','x-sa-display','cookie']
const storyHeaders=[...appHeaders,'x-sa-locale']
const storyMedia=new Map([['/story.mjs','text/javascript'],['/story.css','text/css'],
  ['/story.png','image/png'],['/story-faces.webp','image/webp'],
  ['/story-faces-small.webp','image/webp'],['/story-art-small.webp','image/webp']])
// Only public, fixed bytes. Never compress a session, bootstrap response, error or callback.
const compressedAssets=new Set(['/member.mjs','/member.css','/story.mjs','/story.css'])
function acceptsGzip(value=''){
  const offers=value.split(',').map(s=>s.trim()).filter(s=>/^gzip(?:\s*;|$)/i.test(s))
  if(offers.length!==1)return false
  const match=/^gzip(?:\s*;\s*q=(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?$/i.exec(offers[0])
  return !!match&&Number(match[1]??1)>0
}
const svix=['svix-id','svix-timestamp','svix-signature']
const callbackHeaders=new Set([...svix,'host','content-type','content-length','connection','accept','accept-encoding','user-agent'])
const forbidden=new Set(['authorization','proxy-authorization','proxy-connection','via','forwarded','transfer-encoding',
  'content-encoding','upgrade','expect','trailer','te'])
const safety=['cross-origin-opener-policy','cross-origin-resource-policy','content-security-policy','permissions-policy']
const base={'cache-control':'no-store','referrer-policy':'no-referrer','x-content-type-options':'nosniff',
  'content-security-policy':"default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"}
const errors=new Map([[400,'INVALID'],[403,'DENIED'],[404,'NOT_FOUND'],[405,'METHOD'],[413,'TOO_LARGE'],
  [415,'MEDIA_TYPE'],[503,'UNAVAILABLE']])
const appStatuses=new Set([200,201,202,204,400,401,403,404,405,409,413,415,422,429,503])

function fail(res,status=503){
  if(res.destroyed||res.writableEnded)return
  if(res.headersSent)return res.destroy()
  res.writeHead(status,{...base,connection:'close','content-type':'application/json; charset=utf-8'})
  res.end(JSON.stringify({code:errors.get(status)}))
}

function denySocket(socket){
  if(!socket.writable||socket.servername!==host)return socket.destroy()
  socket.end('HTTP/1.1 400 Bad Request\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
}

function validate(req,callback,activated,story){
  const h=req.headers,deleting=req.method==='DELETE',writing=req.method==='POST'||deleting||
    (story&&(req.method==='PATCH'||req.method==='PUT'))
  if(req.socket.servername!==host||(activated?h.host!==socketAuthority:h.host!==host&&h.host!==host+':443'))return 403
  if(callback&&req.method!=='POST')return 404
  if(req.httpVersion!=='1.1'||req.rawHeaders.length>128)return 400
  if(h.connection!==undefined&&!/^(?:keep-alive|close)$/i.test(h.connection))return 403
  for(const [name,values] of Object.entries(req.headersDistinct)){
    if(values.length!==1||forbidden.has(name))return 403
    if(callback){
      if(!callbackHeaders.has(name))return 403
    }else if(name==='x-sa-locale'&&story&&!storyMedia.has(req.url)){
      if(!['en','ar-SA'].includes(h[name]))return 403
    }else if(name.startsWith('svix-')||name.startsWith('proxy-')||name.startsWith('x-')&&!appHeaders.includes(name))return 403
  }
  if(callback){
    if(svix.some(name=>!h[name])||/^Mozilla\//i.test(h['user-agent']??''))return 403
  }else{
    if(req.url.length>512||!assets.has(req.url)&&!(story&&storyMedia.has(req.url))&&!/^\/me\/v1(?:\/[a-zA-Z0-9][a-zA-Z0-9-]*)+$/.test(req.url))return 404
    if(req.method!=='GET'&&(!writing||assets.has(req.url)))return 405
    if(deleting&&!story&&!idValid(/^\/me\/v1\/(?:messages|conversations)\/([^/]+)$/.exec(req.url)?.[1]))return 405
    if(h.cookie!==undefined&&!/^__Host-me_sa=[\w-]{43}$/.test(h.cookie))return 403
    if((writing||h.origin!==undefined)&&h.origin!==(activated?socketOrigin:origin))return 403
    const site=h['sec-fetch-site']
    if(site!==undefined&&site!=='same-origin'&&(writing||site!=='none'))return 403
  }
  if(h['content-length']!==undefined&&!/^(?:0|[1-9][0-9]*)$/.test(h['content-length']))return 400
  const length=Number(h['content-length']??0)
  if(length>maxBody)return 413
  if(writing?length===0:length!==0)return 400
  if(writing&&!/^application\/json(?:;\s*charset=utf-8)?$/i.test(h['content-type']??''))return 415
  return 0
}

async function readBody(req,limit,expected){
  const parts=[]
  let size=0
  for await(const chunk of req){
    size+=chunk.length
    if(size>limit)throw Error('BODY')
    parts.push(chunk)
  }
  if(!req.complete||expected!==undefined&&size!==expected)throw Error('BODY')
  return Buffer.concat(parts,size)
}

function upstream(options,bytes,res){
  return new Promise((resolve,reject)=>{
    const outbound=request({host:ip,localAddress:ip,agent:false,...options},resolve)
    res.once('close',()=>outbound.destroy())
    outbound.once('error',reject)
    outbound.once('upgrade',(_,socket)=>{
      socket.destroy()
      reject(Error('UPSTREAM'))
    })
    outbound.end(bytes)
  })
}

function appResponse(req,reply,story){
  const h=reply.headers,status=reply.statusCode
  if(!appStatuses.has(status)||h['content-encoding']||h.location||Number(h['content-length'])>maxResponse||
    Object.values(reply.headersDistinct).some(values=>values.length!==1))throw Error('UPSTREAM')
  const headers={...base}
  for(const name of safety)if(h[name])headers[name]=h[name]
  const media=status<400&&(assets.get(req.url)||story&&storyMedia.get(req.url))||'application/json'
  if(status!==204){
    const type=h['content-type']
    if(type!==media&&type!==media+'; charset=utf-8')throw Error('UPSTREAM')
    headers['content-type']=type
  }
  if(status===429&&/^\d{1,9}$/.test(h['retry-after']??''))headers['retry-after']=h['retry-after']
  if(h['set-cookie']){
    const value=h['set-cookie'][0]
    const issued=req.method==='POST'&&authPaths.has(req.url)&&status===201&&
      /^__Host-me_sa=[\w-]{43}; Path=\/; Secure; HttpOnly; SameSite=Strict$/.test(value)
    const cleared=req.method==='POST'&&['/me/v1/auth/logout','/me/v1/account-deletions'].includes(req.url)&&
      value==='__Host-me_sa=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0'
    if(!issued&&!cleared)throw Error('UPSTREAM')
    headers['set-cookie']=value
  }
  return headers
}

// Preserve the ingress error contract, never a diagnostic blob returned by a failing process.
async function errorBody(reply,headers){
  const {request_id,code,recovery,message_key}=JSON.parse(await readBody(reply,2048))
  if(!idValid(request_id)||typeof code!=='string'||!/^[A-Z][A-Z_]{1,63}$/.test(code)||
    !['REAUTH','NONE','RETRY_LATER'].includes(recovery)||message_key!=='gateway.'+code.toLowerCase())throw Error('UPSTREAM')
  const safe={request_id,code,recovery,message_key}
  if(headers['retry-after'])safe.retry_after=Number(headers['retry-after'])
  return JSON.stringify(safe)
}

// Stream potentially long retained conversations and export files with backpressure.
async function* limited(chunks){
  let size=0
  for await(const chunk of chunks){
    size+=chunk.length
    if(size>maxResponse)throw Error('UPSTREAM')
    yield chunk
  }
}

function configuration(key,cert,proxySecret,appPort,feedbackUrl){
  const port=n=>Number.isInteger(n)&&n>0&&n<65536
  const feedbackPort=typeof feedbackUrl==='string'?Number(/^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\//.exec(feedbackUrl)?.[1]):0
  if(!port(appPort)||!port(feedbackPort)||appPort===feedbackPort||feedbackUrl!=='http://'+ip+':'+feedbackPort+hook||
    !Buffer.isBuffer(proxySecret)||proxySecret.length!==32||!Buffer.isBuffer(key)||!Buffer.isBuffer(cert))throw Error('EDGE_CONFIG')
  try{
    const leaf=new X509Certificate(cert)
    if(leaf.checkHost(host,{subject:'never',wildcards:false})!==host||
      Date.now()<leaf.validFromDate.getTime()||Date.now()>=leaf.validToDate.getTime())throw Error('CERTIFICATE')
    return {context:createSecureContext({key,cert,minVersion:'TLSv1.2'}),feedbackPort,secret:proxySecret.toString('base64url')}
  }catch{throw Error('EDGE_CONFIG')}
}

export function createMemberEdge(options){return edge(options,false,()=>true)}
export function createSocketMemberEdge(options,accepting){
  if(typeof accepting!=='function')throw Error('EDGE_CONFIG')
  return edge(options,true,accepting)
}
function edge({key,cert,proxySecret,appPort,feedbackUrl,storyRoute}={},activated,accepting){
  const {context,feedbackPort,secret}=configuration(key,cert,proxySecret,appPort,feedbackUrl)
  // No default certificate. A missing or unrelated TLS name cannot select the member identity.
  const server=createServer({minVersion:'TLSv1.2',ALPNProtocols:['http/1.1'],handshakeTimeout:5000,
    SNICallback(name,done){if(name===host&&accepting())done(null,context);else done(Error('SNI'))},
    maxHeaderSize:16384,headersTimeout:5000,requestTimeout:10000,connectionsCheckingInterval:1000,
    keepAliveTimeout:5000},async(req,res)=>{
    if(!accepting())return req.socket.destroy()
    const callback=req.url===hook
    let reply
    try{
      const story=!!storyRoute&&storyRoute(req.method,req.url)
      if(storyRoute&&req.url.startsWith('/me/v1/stor')&&!story)return fail(res,404)
      const status=validate(req,callback,activated,story)
      if(status)return fail(res,status)
      const bytes=req.method==='GET'?undefined:await readBody(req,maxBody,Number(req.headers['content-length']))
      if(res.destroyed)return
      const port=callback?feedbackPort:appPort
      const headers=callback?{host:ip+':'+port}:{host,'x-forwarded-for':networkSource(req.socket.remoteAddress),
        'x-forwarded-proto':'https','x-sa-proxy':secret}
      const allowed=callback?['content-type',...svix]:assets.has(req.url)||story&&storyMedia.has(req.url)?[]:story?storyHeaders:appHeaders
      // Only the already validated external origin is converted to the private app's fixed issuer.
      for(const name of allowed)if(req.headers[name]!==undefined)headers[name]=name==='origin'?origin:req.headers[name]
      if(bytes)headers['content-length']=bytes.length
      const signal=AbortSignal.timeout(callback?6000:40000)
      const path=req.url==='/en'||req.url==='/ar'?'/':req.url
      reply=await upstream({method:req.method,path,headers,port,signal},bytes,res)
      if(callback){
        // Only a committed 204 can acknowledge delivery. Never return receiver headers or diagnostics.
        const code=reply.statusCode
        reply.destroy()
        if(code!==204)return fail(res,errors.has(code)?code:503)
        res.writeHead(204,base)
        return res.end()
      }
      const responseHeaders=appResponse(req,reply,story)
      if(reply.statusCode>=400){
        const body=await errorBody(reply,responseHeaders)
        res.writeHead(reply.statusCode,responseHeaders)
        return res.end(body)
      }
      const compressible=reply.statusCode===200&&req.method==='GET'&&compressedAssets.has(req.url)
      if(compressible)responseHeaders.vary='Accept-Encoding'
      const gzip=compressible&&acceptsGzip(req.headers['accept-encoding'])
      if(gzip)responseHeaders['content-encoding']='gzip'
      res.writeHead(reply.statusCode,responseHeaders)
      if(gzip)await pipeline(reply,limited,createGzip({level:4}),res,{signal})
      else await pipeline(reply,limited,res,{signal})
    }catch{
      reply?.destroy()
      fail(res)
    }
  })
  server.maxHeadersCount=0 // Reject excess headers ourselves. Truncation could hide a duplicate.
  server.setTimeout(45000)
  server.on('secureConnection',socket=>socket.disableRenegotiation())
  server.on('checkContinue',(_,res)=>fail(res,403))
  server.on('checkExpectation',(_,res)=>fail(res,403))
  server.on('connect',(_,socket)=>denySocket(socket))
  server.on('upgrade',(_,socket)=>denySocket(socket))
  server.on('clientError',(_,socket)=>denySocket(socket))
  return server
}
