// Public entry only. No application router, data, cookies or upstream services.
import {createServer} from 'node:https'
import {createSecureContext} from 'node:tls'
import {X509Certificate,createPrivateKey} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {pathToFileURL} from 'node:url'

const domain='me.qualisense.top',origin=domain+':18443'
const routes=new Map([
  ['/','ar.html'],['/ar','ar.html'],['/en','en.html'],['/entry.css','entry.css'],
  ['/samarna.png','samarna.png'],['/entry-oasis.webp','oasis.webp'],['/entry-scenes.webp','scenes.webp']
])
const security={
  'Content-Security-Policy':"default-src 'none'; style-src 'self'; img-src 'self'; connect-src 'none'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
  'Permissions-Policy':'camera=(),microphone=(),geolocation=(),payment=()',
  'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Resource-Policy':'same-origin',
  'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY',
  'X-Robots-Tag':'noindex, nofollow','Cache-Control':'no-store'
}
export function trafficGuard(clock=()=>performance.now()){
  const peers=new Map()
  const maximum=8*1024*1024
  let prev=clock(),windowStart=prev,total=0,capacity=maximum
  return (ip,bytes)=>{
    const now=clock()
    if(now-windowStart>=60000){peers.clear();total=0;windowStart=now}
    if(total>=1200)return false
    const count=peers.get(ip)||0
    if(count>=60)return false
    total++
    peers.set(ip,count+1)
    capacity=Math.min(maximum,capacity+Math.max(0,now-prev)*1024)
    prev=now
    if(capacity<bytes)return false
    capacity-=bytes
    return true
  }
}

export async function createEntry({cert,key,content}){
  const leaf=new X509Certificate(cert)
  if(leaf.ca||leaf.checkHost(domain,{subject:'never',wildcards:false})!==domain||
    !leaf.checkPrivateKey(createPrivateKey(key))||Date.parse(leaf.validTo)<=Date.now()||
    Date.parse(leaf.validFrom)>Date.now())throw Error('CERTIFICATE')
  for(const name of routes.values())if(!Buffer.isBuffer(content[name])||!content[name].length)throw Error('ASSET')
  const allow=trafficGuard()
  const identity={cert,key,minVersion:'TLSv1.2'}
  const context=createSecureContext(identity)
  const server=createServer({...identity,SNICallback:(name,done)=>name===domain?done(null,context):done(Error('SNI')),
    handshakeTimeout:5000,requestTimeout:7000,headersTimeout:5000,connectionsCheckingInterval:1000,
    maxHeaderSize:8192,keepAliveTimeout:2500},(req,res)=>{
      const refuse=(status,extra={})=>{
        res.writeHead(status,{...security,'Content-Length':'0',Connection:'close',...extra})
        res.end()
      }
      if(req.socket.servername!==domain||req.headers.host!==origin||req.headersDistinct.host?.length!==1)
        return refuse(421)
      const file=routes.get(req.url)
      const read=req.method==='GET'||req.method==='HEAD'
      const size=file&&req.method==='GET'?content[file].length:0
      if(!allow(req.socket.remoteAddress,size))return refuse(429,{'Retry-After':'60'})
      if(!file)return refuse(404)
      if(!read)return refuse(405,{Allow:'GET, HEAD'})
      if(req.headers['transfer-encoding']!==undefined||Number(req.headers['content-length']||0)!==0||
        req.headers.expect!==undefined)return refuse(400)
      const html=file.endsWith('.html'),image=file.endsWith('.webp')||file==='samarna.png'
      const type=file==='samarna.png'?'image/png':image?'image/webp':(html?'text/html':'text/css')+'; charset=utf-8'
      res.writeHead(200,{...security,'Content-Type':type,'Content-Length':content[file].length,
        ...(html?{'Content-Language':file==='ar.html'?'ar-SA':'en'}:{}),
        ...(image?{'Cache-Control':'public, max-age=86400'}:{})})
      res.end(req.method==='HEAD'?undefined:content[file])
  })
  server.on('checkContinue',(_req,res)=>{res.writeHead(417,{...security,Connection:'close'});res.end()})
  server.maxConnections=32
  server.maxRequestsPerSocket=12
  server.setTimeout(8000)
  return server
}

async function main(){
  if(process.argv.length!==2||!process.getuid()||process.env.CREDENTIALS_DIRECTORY!=='/run/credentials/qiyu-sa-entry.service')
    throw Error('IDENTITY')
  const root=process.env.CREDENTIALS_DIRECTORY+'/'
  const key=await readFile(root+'site.key')
  try{
    const content={}
    for(const name of new Set(routes.values()))content[name]=await readFile(new URL('./'+name,import.meta.url))
    const server=await createEntry({cert:await readFile(root+'chain.pem'),key,content})
    server.on('error',()=>{console.error('ENTRY_LISTENER_FAILED');process.exit(2)})
    server.listen({host:'104.233.148.6',port:18443,exclusive:true,backlog:32},()=>console.log('SA_ENTRY_READY'))
    process.once('SIGTERM',()=>{server.close();server.closeAllConnections()})
  }finally{key.fill(0)}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)
  main().catch(()=>{console.error('ENTRY_START_FAILED');process.exitCode=2})
