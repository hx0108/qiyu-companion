// Offline Chrome, two temporary TLS identities and a fresh synthetic PG16 cluster.
// Observe real HTTPS requests at the socket edge. No browser routing or header injection.
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {readFile} from 'node:fs/promises'
import {createServer} from 'node:https'
import {chromium} from 'playwright-core'
import {createSocketMemberEdge,memberSocketPort} from '../src/member-edge.mjs'
import {createRegisteredMailbox} from '../src/registered-mail.mjs'
import {provisionRegisteredIdentity} from '../src/registered-identity.mjs'
import {startResendFeedback} from '../src/resend-feedback.mjs'
import {createSaudiApplication} from '../src/sa-application.mjs'
import {saApplicationHost as host} from '../src/site-host.mjs'
import {withPG} from './isolated-pg.mjs'
import {testCertificate} from './member-cert.mjs'
import {enrollMember} from './member-harness.mjs'

const ip='127.0.0.1',origin='https://'+host+':18443'
const state='/me/v1/state',logout='/me/v1/auth/logout'
const secret=()=>randomBytes(32)
const hasSession=req=>/^__Host-me_sa=[\w-]{43}$/.test(req.headers.cookie??'')
let stage='certificates'
async function bind(server,port=0){
  server.listen({host:ip,port,exclusive:true})
  await once(server,'listening')
  const addr=server.address()
  assert.ok(addr.address===ip&&addr.port>1024&&(port===0||addr.port===port))
  return addr.port
}
async function stop(server){
  if(server?.listening)await new Promise((resolve,reject)=>server.close(err=>err?reject(err):resolve()))
}

async function run(){
  assert.equal(memberSocketPort,18443)
  const site=await testCertificate(),peer=await testCertificate()
  assert.ok(site.pin!==peer.pin)
  stage='fresh PG16'
  await withPG(async(stores,admin)=>{
    stage='synthetic membership'
    const emails=['first@example.org','second@example.org','third@example.org'],sent=[]
    const identitySecret=secret(),proxySecret=secret()
    for(const name of ['db/resend-feedback.sql','src/luna-runtime.sql'])
      await admin.query(await readFile(new URL('../'+name,import.meta.url),'utf8'))
    const {realm}=await provisionRegisteredIdentity({admin,secret:identitySecret,emails,batch:'SA-01',expires:Date.now()+3600000})
    const hook=await startResendFeedback(stores.identity,'whsec_'+secret().toString('base64'))
    let browser,app,edge,other
    try{
      const mailbox=createRegisteredMailbox({feedback:hook.feedback,post:async(url,request)=>{
        const data=JSON.parse(request.body)
        assert.ok(url==='https://api.resend.com/emails'&&data.to.length===1&&emails.includes(data.to[0]))
        sent.push({data})
        return Response.json({id:randomUUID()})
      }})
      let modelCalls=0
      const model={config:{QIYU_ME_SA_OPENAI_API_KEY:'sk-'+secret().toString('hex')},
        transport:async()=>{modelCalls++;throw Error('UNEXPECTED_MODEL')}}
      app=await createSaudiApplication({stores,realm,identitySecret,webSecret:secret(),host,trustedProxy:ip,
        proxySecret,model,mailbox})
      let protectedRequests=0
      app.server.on('request',req=>{if([state,logout].includes(req.url))protectedRequests++})
      stage='local TLS'
      edge=createSocketMemberEdge({cert:site.cert,key:site.key,proxySecret,appPort:await bind(app.server),
        feedbackUrl:hook.url},()=>true)
      const traffic=[],observed=[]
      other=createServer({key:peer.key,cert:peer.cert,minVersion:'TLSv1.2'},(req,res)=>{
        if(req.url==='/presence')observed.push(hasSession(req))
        res.writeHead(req.url==='/'?200:204,{'content-type':'text/html','cache-control':'no-store',
          'content-security-policy':"default-src 'none'; connect-src 'self' "+origin})
        res.end(req.url==='/'?'<!doctype html><title>Offline control</title>':'')
      })
      const peerPort=await bind(other),peerOrigin='https://'+host+':'+peerPort
      edge.prependListener('request',(req,res)=>{
        const start=performance.now()
        const row={path:req.url===state?'state':req.url===logout?'logout':'other',
          session:hasSession(req),display:!!req.headers['x-sa-display'],site:req.headers['sec-fetch-site'],
          fromPeer:req.headers.origin===peerOrigin}
        res.once('finish',()=>traffic.push({...row,status:res.statusCode,ms:performance.now()-start}))
      })
      const port=await bind(edge,memberSocketPort)
      assert.notEqual(port,peerPort)
      stage='isolated Chrome'
      browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking',
        '--no-proxy-server','--disable-quic','--ignore-certificate-errors-spki-list='+site.pin+','+peer.pin,
        '--host-resolver-rules=MAP '+host+':'+port+' '+ip+':'+port+', MAP '+host+':'+peerPort+' '+ip+':'+peerPort+', MAP * ~NOTFOUND']})
      for(const [index,width] of [390,320].entries()){
        const ar=index===0
        stage='enrollment '+width
        const {page,context,errors,click,view}=await enrollMember({browser,admin,settings:{port},sent,
          width,email:emails[index],ar,socket:true})
        stage='cookie without display'
        const before=traffic.length
        assert.ok(await page.evaluate(async path=>{
          const r=await fetch(path,{credentials:'same-origin',cache:'no-store'})
          const body=await r.json()
          return r.status===401&&body.code==='AUTH'&&Object.keys(body).every(k=>
            ['code','request_id','recovery','message_key'].includes(k))
        },state))
        assert.ok(traffic.slice(before).some(t=>t.path==='state'&&t.session&&!t.display&&t.status===401))
        stage='same host cookie scope'
        const control=await context.newPage()
        control.setDefaultTimeout(12000)
        control.on('request',req=>{if(![origin,peerOrigin].includes(new URL(req.url()).origin))errors.push('ORIGIN')})
        const response=await control.goto(peerOrigin)
        const remote=await response.serverAddr()
        assert.ok(response.status()===200&&remote.ipAddress===ip&&remote.port===peerPort)
        assert.ok((await response.securityDetails()).protocol.startsWith('TLS'))
        const presence=async()=>assert.ok(await control.evaluate(async()=>{
          const r=await fetch('/presence',{credentials:'same-origin',cache:'no-store'})
          return !document.cookie&&r.status===204
        }))
        await presence()
        assert.equal(observed.at(-1),true)
        stage='cross-port requests'
        const count=protectedRequests,offset=traffic.length
        for(const [path,method] of [[state,'GET'],[logout,'POST']]){
          // A simple POST reaches the edge, unlike an OPTIONS-only CORS test.
          const blocked=await control.evaluate(async({url,method})=>{
            try{
              await fetch(url,{credentials:'include',method,body:method==='POST'?'{}':undefined})
              return false
            }catch(error){return error.name==='TypeError'}
          },{url:origin+path,method})
          assert.ok(blocked)
        }
        const denied=traffic.slice(offset).filter(t=>t.fromPeer)
        assert.deepEqual(denied.map(t=>t.path),['state','logout'])
        assert.ok(denied.every(t=>t.session&&!t.display&&t.site==='same-site'&&t.status===403))
        assert.equal(protectedRequests,count)
        stage='original session'
        const refresh=page.waitForResponse(r=>r.url()===origin+state)
        await click('settings')
        await click('done')
        assert.equal((await refresh).status(),200)
        await view('chat')
        assert.ok(traffic.some((t,i)=>i>=offset&&t.path==='state'&&t.session&&t.display&&t.status===200))
        stage='sign-out'
        const out=page.waitForResponse(r=>r.url()===origin+logout)
        await click('exit')
        assert.equal((await out).status(),200)
        await view('login')
        assert.equal((await context.cookies()).length,0)
        await presence()
        assert.deepEqual(observed.splice(0),[true,false])
        assert.deepEqual(errors,[])
        await context.close()
        console.log('PASS Chrome',ar?'ar':'en',width,'real loopback HTTPS 18443, second TLS port received HttpOnly session',
          'before logout only. Cookie alone 401. Cross-port state and logout 403 before app. Original state and logout 200.')
      }
      assert.ok(sent.length===2&&modelCalls===0)
      const times=traffic.map(t=>t.ms).sort((a,b)=>a-b)
      console.log('PASS synthetic mails',sent.length,'model calls',modelCalls,'edge requests',times.length,
        'p95_ms',times[Math.ceil(times.length*.95)-1].toFixed(1),'max_ms',times.at(-1).toFixed(1),
        'over_1s',times.filter(n=>n>1000).length)
      stage='cleanup'
    }finally{
      try{await browser?.close()}finally{
        try{await Promise.all([stop(edge),stop(other)])}finally{
          try{await app?.close()}finally{await hook.close()}
        }
      }
    }
  })
}
try{await run()}catch(error){
  // Even controller errors can contain mailbox content and request headers.
  const code=String(error?.code??error?.name)
  console.error('FAIL',stage,/^[A-Z0-9_]{1,40}$/.test(code)?code:'CHECK_FAILED')
  process.exitCode=1
}
