import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {createServer} from 'node:http'
import {request} from 'node:https'
import {connect} from 'node:tls'
import {gunzipSync} from 'node:zlib'
import {readFile} from 'node:fs/promises'
import {testCertificate} from '../checks/member-cert.mjs'
import {createSaudiIngress} from '../src/sa-ingress.mjs'
import {saApplicationHost as host} from '../src/site-host.mjs'
import {createMemberEdge} from '../src/member-edge.mjs'
import {storyEdgeRoute,storyRoutes,storyFiles} from '../src/story/routes.mjs'

const certs=await testCertificate()
const ip='127.0.0.1',origin='https://'+host,hook='/resend/events',api='/me/v1'
const nonce=()=>randomBytes(32).toString('base64url')
const json={'content-type':'application/json; charset=utf-8'}
const post={...json,origin,'sec-fetch-site':'same-origin','x-csrf-token':nonce(),'idempotency-key':randomUUID()}
const signature={...json,'svix-id':'msg_'+nonce(),'svix-timestamp':String(Math.floor(Date.now()/1000)),
  'svix-signature':'v1,'+randomBytes(32).toString('base64')}
const data=Buffer.from('{\r\n  "description": "أهلاً  🌴" \r\n}\n')
const secret=randomBytes(32)
async function listen(t,server){
  assert.equal(server.listening,false)
  server.listen(0,ip)
  await once(server,'listening')
  t.after(()=>new Promise(resolve=>server.close(resolve)))
  return server.address().port
}
async function setup(t,badApp,storyRoute,realAssets=false){
  const calls=[],events=[],session=nonce()
  const app=badApp?createServer(badApp):createSaudiIngress({host,proxySecret:secret,trustedProxy:ip,
    routes:['GET /','GET /samarna.png','GET /welcome-scenes.webp','GET /welcome-oasis.webp','GET /member.mjs','GET /member.css','GET '+api+'/bootstrap','GET '+api+'/state','POST '+api+'/auth/email-sessions',
      'DELETE '+api+'/messages/:id','DELETE '+api+'/conversations/:id',
      'POST '+api+'/auth/logout','POST '+api+'/consents','POST '+api+'/rights/requests',
      ...(storyRoute?storyRoutes:[])],
    handle:input=>{
      calls.push(input)
      if(realAssets&&['/member.css','/member.mjs','/story.mjs','/story.css','/welcome-scenes.webp','/welcome-oasis.webp'].includes(input.path))
        return readFile(new URL('../web'+input.path,import.meta.url)).then(body=>({status:200,body}))
      if(storyRoute&&storyFiles.includes(input.path.slice(1)))return {status:200,body:Buffer.from('fixture')}
      if(input.method==='DELETE')return input.body.confirmed===true
        ?{status:202,body:{job:randomUUID()}}
        :{status:409,body:{code:'DELETION_IMPACT_CHANGED'}}
      switch(input.path){
        case '/samarna.png':return {status:200,body:Buffer.from('icon')}
        case '/':return {status:200,body:Buffer.from('<html lang="ar"></html>')}
        case api+'/auth/email-sessions':return {status:201,session,body:{market:'SA'}}
        case api+'/auth/logout':return {status:200,session:null,body:{scope:'DEVICE'}}
        case api+'/consents':return {status:409,body:{code:'VERSION'}}
        case api+'/rights/requests':return {status:429,retryAfter:7}
        default:return {status:200,body:{ok:true}}
      }
    }})
  const appPort=await listen(t,app)
  const feedback=createServer(async(req,res)=>{
    const bytes=[]
    for await(const chunk of req)bytes.push(chunk)
    const raw=Buffer.concat(bytes)
    events.push({headers:req.headers,path:req.url,method:req.method,raw})
    // Only the receiver verifies the authenticated payload. Keep this test transport local.
    const ok=raw.equals(data)&&req.headers['svix-signature']===signature['svix-signature']
    res.writeHead(ok?204:403,{'Set-Cookie':'wrong=value','Access-Control-Allow-Origin':'*'})
    res.end(ok?'':'private detail')
  })
  const feedbackPort=await listen(t,feedback)
  const edge=createMemberEdge({...certs,appPort,proxySecret:secret,storyRoute,feedbackUrl:'http://'+ip+':'+feedbackPort+hook})
  const port=await listen(t,edge)
  const tls={host:ip,port,servername:host,ca:certs.cert}
  function call(path,headers={},body,method=body===undefined?'GET':'POST',servername=host){
    return new Promise((resolve,reject)=>{
      const req=request({...tls,path,headers:{host,...headers},servername,method,agent:false},res=>{
        const chunks=[]
        res.on('data',chunk=>chunks.push(chunk))
        res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,text:Buffer.concat(chunks).toString(),bytes:Buffer.concat(chunks)}))
        res.on('error',reject)
      })
      req.on('error',reject)
      req.end(body)
    })
  }
  function raw(message){
    return new Promise((resolve,reject)=>{
      const socket=connect(tls,()=>socket.write(message+'\r\n\r\n'))
      let text=''
      socket.on('data',bytes=>{text+=bytes})
      socket.setTimeout(2500,()=>socket.destroy(Error('TIMEOUT')))
      socket.on('end',()=>resolve(text))
      socket.on('error',reject)
    })
  }
  return {call,raw,calls,events,feedbackPort,session}
}

test('Cold login compresses only public JS and CSS and preserves the exact approved bytes',async t=>{
  const {call}=await setup(t,null,storyEdgeRoute,true)
  const accept={'accept-encoding':'gzip, deflate, br'}
  let wire=0,plain=0
  for(const path of ['/member.mjs','/member.css','/story.mjs','/story.css']){
    const response=await call(path,accept)
    const original=await readFile(new URL('../web'+path,import.meta.url))
    assert.equal(response.status,200)
    assert.equal(response.headers['content-encoding'],'gzip')
    assert.equal(response.headers.vary,'Accept-Encoding')
    assert.equal(response.headers['cache-control'],'no-store')
    assert.match(response.headers['content-security-policy'],/frame-ancestors 'none'/)
    assert.ok(gunzipSync(response.bytes).equals(original))
    wire+=response.bytes.length
    plain+=original.length
  }
  assert.ok(wire<plain/2)
  for(const path of ['/welcome-scenes.webp','/welcome-oasis.webp']){
    const r=await call(path,accept)
    assert.equal(r.status,200)
    assert.match(r.headers['content-type'],/^image\/webp/)
    assert.equal(r.headers['content-encoding'],undefined)
    assert.ok(r.bytes.equals(await readFile(new URL('../web'+path,import.meta.url))))
  }
  assert.equal((await call('/welcome-other.webp',accept)).status,404)
  for(const value of [undefined,'br','gzip;q=0, *;q=1','gzip;q=0.0','xgzip','gzip;q=invalid']){
    const r=await call('/member.css',value?{'accept-encoding':value}:{})
    assert.equal(r.headers['content-encoding'],undefined)
    assert.equal(r.headers.vary,'Accept-Encoding')
    assert.ok(r.bytes.equals(await readFile(new URL('../web/member.css',import.meta.url))))
  }
  for(const path of ['/',api+'/bootstrap',api+'/state','/samarna.png','/story.png','/other.mjs']){
    const r=await call(path,accept)
    assert.equal(r.headers['content-encoding'],undefined)
    assert.equal(r.headers['cache-control'],'no-store')
  }
  const b1=await setup(t,null,undefined,true)
  assert.equal((await b1.call('/story.mjs',accept)).status,404)
  assert.equal((await b1.call('/member.mjs',{'accept-encoding':'GZip;q=0.7'})).headers['content-encoding'],'gzip')
})

test('Samarna · the same icon crosses both member gateways without enabling arbitrary PNGs',async t=>{
  for(const story of [undefined,storyEdgeRoute]){
    const {call}=await setup(t,null,story)
    const icon=await call('/samarna.png')
    assert.equal(icon.status,200)
    assert.equal(icon.headers['content-type'],'image/png')
    assert.equal(icon.text,'icon')
    assert.equal((await call('/unknown.png')).status,404)
    assert.equal((await call('/samarna.png',{},'{}')).status,405)
  }
})

test('B2 traffic traverses TLS and ingress only for allowed paths with same-origin writes',async t=>{
  const closed=await setup(t)
  assert.equal((await closed.call('/story.css')).status,404)
  const {call,session,calls}=await setup(t,null,storyEdgeRoute)
  const headers={...post,cookie:'__Host-me_sa='+session,'x-sa-locale':'ar-SA'}
  for(const [method,path] of [['PATCH','/story-settings'],['PUT','/story-lines/'+randomUUID()+'/alias'],
    ['DELETE','/story-roots/'+randomUUID()]]){
    assert.equal((await call(api+path,{...headers,origin:'https://other.invalid'},'{}',method)).status,403)
    const body='{"confirmed":true}'
    assert.equal((await call(api+path,{...headers,'content-length':Buffer.byteLength(body)},body,method)).status,method==='DELETE'?202:200)
    assert.equal(calls.at(-1).locale,'ar-SA')
    assert.equal(calls.at(-1).session,session)
  }
  assert.equal((await call(api+'/stories',{'x-sa-locale':'en'})).status,200)
  assert.equal((await call(api+'/stories',{'x-sa-locale':'fr'})).status,403)
  assert.equal((await call(api+'/bootstrap',{'x-sa-locale':'en'})).status,403)
  assert.equal((await call(api+'/stories',headers,'{}','PATCH')).status,404)
  assert.equal(calls.length,4)
  for(const path of storyFiles){
    const r=await call('/'+path)
    assert.equal(r.status,200,path)
    assert.equal(r.text,'fixture')
  }
})

test('edge binds only to distinct canonical loopback endpoints and a valid key pair',()=>{
  const config={...certs,proxySecret:secret,appPort:8090,feedbackUrl:'http://127.0.0.1:8091'+hook}
  for(const patch of [{key:Buffer.alloc(0)},{cert:Buffer.from('invalid')},{proxySecret:randomBytes(31)},
    ...[0,-1,'8090',65536,1.2,8091].map(appPort=>({appPort})),
    ...['http://localhost:8091','http://127.1:8091','https://127.0.0.1:8091','http://user@127.0.0.1:8091',
      'http://[::1]:8091','http://127.0.0.1:65536','http://127.0.0.1:00080','http://127.0.0.1:0'].map(x=>({feedbackUrl:x+hook})),
    ...['/','?v=private','#fragment','\n'].map(x=>({feedbackUrl:config.feedbackUrl+x}))])
    assert.throws(()=>createMemberEdge({...config,...patch}),/EDGE_CONFIG/)
})

test('the TLS name, HTTP authority, active session and peer are pinned independently',async t=>{
  const {call,calls,session}=await setup(t)
  for(const name of ['',host+'.','other.invalid'])await assert.rejects(call('/',{},undefined,'GET',name))
  for(const value of ['wrong.invalid',host+'.',host+':80',host+':444',host.toUpperCase()])
    assert.equal((await call('/',{host:value})).status,403)
  assert.equal(calls.length,0)
  const page=await call('/',{host:host+':443','sec-fetch-site':'none','sec-ch-ua':'test','accept-language':'ar'})
  assert.equal(page.status,200)
  assert.match(page.text,/lang="ar"/)
  assert.match(page.headers['content-security-policy'],/frame-ancestors 'none'/)
  assert.equal(page.headers['cross-origin-opener-policy'],'same-origin')
  assert.equal(page.headers['cache-control'],'no-store')
  assert.equal(page.headers['referrer-policy'],'no-referrer')
  assert.equal(calls[0].source,ip)
  const auth=await call(api+'/auth/email-sessions',post,'{}')
  assert.equal(auth.status,201)
  const cookie='__Host-me_sa='+session
  assert.ok(auth.headers['set-cookie']?.[0]===cookie+'; Path=/; Secure; HttpOnly; SameSite=Strict')
  const display=nonce()
  const state=await call(api+'/state',{cookie,'x-sa-display':display})
  assert.equal(state.status,200)
  assert.ok(calls.at(-1).session===session&&calls.at(-1).display===display)
  const version=await call(api+'/consents',{...post,cookie},'{"allowed":true}')
  assert.equal(version.status,409)
  assert.equal(JSON.parse(version.text).code,'VERSION')
  assert.equal(calls.at(-1).body.allowed,true)
  const limit=await call(api+'/rights/requests',post,'{}')
  assert.equal(limit.status,429)
  assert.equal(limit.headers['retry-after'],'7')
  const out=await call(api+'/auth/logout',{...post,cookie},'{}')
  assert.equal(out.status,200)
  assert.ok(out.headers['set-cookie']?.[0]==='__Host-me_sa=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0')
})

test('only member message and conversation deletion can forward a JSON DELETE to the app',async t=>{
  const {call,calls,events,session}=await setup(t)
  const id=randomUUID(),display=nonce(),cookie='__Host-me_sa='+session
  const erase=(path,body,patch={})=>call(path,{...post,cookie,'x-sa-display':display,
    'content-length':Buffer.byteLength(body),...patch},body,'DELETE')
  for(const type of ['messages','conversations']){
    const path=api+'/'+type+'/'+id
    const body={id,scope:type==='messages'?'message':'thread',count:0,preferences:0,version:'a'.repeat(64),confirmed:true}
    const result=await erase(path,JSON.stringify(body))
    assert.equal(result.status,202)
    const input=calls.at(-1)
    assert.equal(input.method,'DELETE')
    assert.equal(input.session,session)
    assert.equal(input.display,display)
    assert.equal(input.key,post['idempotency-key'])
    assert.deepEqual(input.body,body)
    const stale=await erase(path,'{}')
    assert.equal(stale.status,409)
    assert.equal(JSON.parse(stale.text).code,'DELETION_IMPACT_CHANGED')
    for(const patch of [{origin:'https://qualisense.top'},{'sec-fetch-site':'same-site'},
      {'x-csrf-token':'invalid'},{'idempotency-key':'invalid'}])assert.equal((await erase(path,'{}',patch)).status,403)
    assert.equal((await erase(path,'{}',{'content-type':'text/plain'})).status,415)
    assert.equal((await erase(path,'')).status,400)
  }
  for(const path of [hook,'/','/member.mjs',api+'/consents',api+'/auth/logout',api+'/messages/not-a-uuid',
    api+'/conversations/pause',api+'/messages/'+id+'/deletion-impact',api+'/relationship-assets/'+id]){
    const result=await erase(path,'{}')
    assert.ok([404,405].includes(result.status))
  }
  assert.equal(calls.length,4)
  assert.equal(events.length,0)
})

test('foreign or ambiguous requests cannot reach the member handler',async t=>{
  const {call,calls,events}=await setup(t)
  for(const patch of [{origin:'https://qualisense.top'},{'sec-fetch-site':'same-site'},{cookie:'old=value'},
    {cookie:'__Host-me_sa='+nonce()+'; other=value'},{authorization:'test'},{'x-real-ip':'192.0.2.7'},
    {'x-sa-proxy':nonce()},{'x-forwarded-proto':'https'},{forwarded:'for=192.0.2.1'},{'x-forwarded-for':'192.0.2.2'},
    {'proxy-authorization':'test'},{'x-sa-display':[nonce(),nonce()]},{'svix-id':'test'},{connection:'cookie'}])
    assert.equal((await call(api+'/state',patch)).status,403)
  for(const path of ['/app.mjs','//resend/events',hook+'?id=x','/me/v1/../resend/events','/me/v1/%73tate','/me/v1/state?code=x'])
    assert.equal((await call(path)).status,404)
  assert.equal((await call(api+'/consents',post,'x'.repeat(65537))).status,413)
  assert.equal((await call(api+'/consents',{...post,'content-type':'text/plain'},'{}')).status,415)
  assert.equal(calls.length+events.length,0)
})

test('only the exact signed callback forwards bytes and signatures, without a browser or proxy identity',async t=>{
  const {call,calls,events,feedbackPort}=await setup(t)
  assert.equal((await call(hook)).status,404)
  assert.equal((await call(hook,{'sec-fetch-mode':'navigate','sec-fetch-site':'none'})).status,404)
  for(const patch of [{cookie:'__Host-me_sa='+nonce()},{origin},{referer:origin+'/app'},
    {'x-sa-display':nonce()},{'x-csrf-token':nonce()},{'sec-fetch-mode':'cors'},{'sec-fetch-site':'none'},
    {'sec-ch-ua':'test'},{authorization:'test'},{'idempotency-key':randomUUID()},{'x-forwarded-for':'192.0.2.3'},
    {'svix-signature':['sig1','sig2']},{'svix-timestamp':['0','1']},{'svix-id':['a','b']}])
    assert.equal((await call(hook,{...signature,...patch},data)).status,403)
  for(const key of ['svix-id','svix-signature','svix-timestamp']){
    const incomplete={...signature}
    delete incomplete[key]
    assert.equal((await call(hook,incomplete,data)).status,403)
  }
  assert.equal((await call(hook,signature,'x'.repeat(65537))).status,413)
  assert.equal(events.length,0)
  const response=await call(hook,{...signature,'user-agent':'Svix-Webhooks/1.0','accept-encoding':'gzip'},data)
  assert.equal(response.status,204)
  assert.equal(response.headers['cache-control'],'no-store')
  assert.equal(response.headers['set-cookie'],undefined)
  assert.equal(response.headers['access-control-allow-origin'],undefined)
  assert.equal(events.length,1)
  assert.equal(events[0].path,hook)
  assert.equal(events[0].method,'POST')
  assert.equal(events[0].headers.host,ip+':'+feedbackPort)
  assert.ok(events[0].raw.equals(data))
  for(const [name,value] of Object.entries(signature))assert.ok(events[0].headers[name]===value)
  assert.deepEqual(Object.keys(events[0].headers).sort(),['connection','content-length','host',...Object.keys(signature)].sort())
  const tampered=await call(hook,signature,Buffer.concat([data,Buffer.from(' ')]))
  assert.equal(tampered.status,403)
  assert.ok(!tampered.text.includes('private detail'))
  assert.equal(calls.length,0)
})

test('no upgraded socket, tunnel, duplicate host, chunked body or expectation can bypass routing',async t=>{
  const {raw,calls,events}=await setup(t)
  for(const message of ['CONNECT '+host+':443 HTTP/1.1\r\nHost: '+host,
    'GET / HTTP/1.1\r\nHost: '+host+'\r\nConnection: Upgrade\r\nUpgrade: websocket',
    'GET / HTTP/1.1\r\nHost: '+host+'\r\nHost: wrong.invalid',
    'POST '+hook+' HTTP/1.1\r\nHost: '+host+'\r\nTransfer-Encoding: chunked',
    'POST '+hook+' HTTP/1.1\r\nHost: '+host+'\r\nExpect: 100-continue']){
    const response=await raw(message)
    assert.match(response,/^HTTP\/1\.1 4\d\d /)
    assert.match(response,/cache-control: no-store/i)
  }
  assert.equal(events.length+calls.length,0)
})

test('unexpected upstream responses fail closed without cookies, redirects or private details',async t=>{
  const bad=[
    (req,res)=>{res.writeHead(302,{Location:origin});res.end('private detail')},
    (req,res)=>{res.writeHead(200,{...json,'Set-Cookie':'other=value; Domain=qualisense.top'});res.end('private detail')},
    (req,res)=>{res.writeHead(200,{...json,'Set-Cookie':'__Host-me_sa='+nonce()+'; Path=/; Secure; HttpOnly; SameSite=Strict'});res.end('private detail')},
    (req,res)=>{res.writeHead(503,json);res.end('{"detail":"private detail"}')},
    (req,res)=>{res.writeHead(500,{'X-Trace':'private detail'});res.end('private detail')},
    req=>req.socket.destroy()
  ]
  const {call}=await setup(t,(req,res)=>bad.shift()(req,res))
  for(let remaining=bad.length;remaining;remaining--){
    const result=await call(api+'/state')
    assert.equal(result.status,503)
    assert.equal(result.headers['cache-control'],'no-store')
    assert.ok(!JSON.stringify(result).includes('private detail'))
    assert.ok(!result.headers.location&&!result.headers['set-cookie'])
  }
  assert.equal(bad.length,0)
})
