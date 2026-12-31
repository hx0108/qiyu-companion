// Loopback-only TLS-terminator contract. No live TLS listener, DNS, backend users or credentials.
// Both service handlers below are synthetic. These checks never approve an external release.
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {request} from 'node:http'
import {once} from 'node:events'
import {saApplicationHost} from '../src/site-host.mjs'
import {createSaudiIngress} from '../src/sa-ingress.mjs'

const auth='/me/v1/auth/email-sessions',logout='/me/v1/auth/logout',state='/me/v1/state'
const routes=['GET /','GET '+state,'POST '+auth,'POST '+logout,'POST /me/v1/auth/email-challenges']
const source='203.0.113.9',timings=[]
function realm(host){
  const proxySecret=randomBytes(32),csrf=randomBytes(32).toString('hex')
  const sessions=new Set()
  let visits=0
  const server=createSaudiIngress({host,trustedProxy:'127.0.0.1',proxySecret,routes,handle:async input=>{
    visits++
    if(input.source!==source)return {status:403}
    if(input.path==='/')return {status:200,body:Buffer.from('SA')}
    if(input.method!=='GET'&&input.csrf!==csrf)return {status:403}
    if(input.path===auth){
      const session=randomBytes(32).toString('base64url')
      sessions.add(session)
      return {status:201,session,body:{next:'AGE_CHECK'}}
    }
    if(input.path==='/me/v1/auth/email-challenges')
      return {status:429,retryAfter:36,body:{code:'LIMIT',detail:'private provider diagnostic'}}
    if(!sessions.has(input.session))return {status:401}
    if(input.path===logout){
      sessions.delete(input.session)
      return {status:204,session:null}
    }
    return {status:200,body:{authenticated:true}}
  }})
  function call(path,extra={}){
    const isPost=path!==state&&path!=='/'
    const headers={host,'x-forwarded-proto':'https','x-forwarded-for':'::ffff:'+source,
      'x-sa-proxy':proxySecret.toString('base64url'),'sec-fetch-site':'same-origin',
      ...(isPost?{origin:'https://'+host,'x-csrf-token':csrf,'content-type':'application/json','idempotency-key':randomUUID()}:{}),
      ...extra}
    for(const [k,v] of Object.entries(headers))if(v===null)delete headers[k]
    const start=performance.now()
    return new Promise((resolve,reject)=>{
      const req=request({host:'127.0.0.1',port:server.address().port,path,method:isPost?'POST':'GET',headers,agent:false},res=>{
        const buffers=[]
        res.on('data',chunk=>buffers.push(chunk))
        res.on('error',reject)
        res.on('end',()=>{
          timings.push(performance.now()-start)
          resolve({status:res.statusCode,h:res.headers,body:Buffer.concat(buffers).toString('utf8')})
        })
      })
      req.on('error',reject)
      req.end(isPost?'{}':undefined)
    })
  }
  return {server,call,visits:()=>visits}
}

const a=realm(saApplicationHost),b=realm('pre.qiyu-example.test')
try{
  for(const site of [a,b]){
    site.server.listen(0,'127.0.0.1')
    await once(site.server,'listening')
  }
  for(const patch of [{'x-sa-proxy':null},{'x-forwarded-for':null},{host:'qualisense.top'},
    {origin:'https://qualisense.top'},{'sec-fetch-site':'same-site'},{'x-sa-proxy':randomBytes(32).toString('base64url')},
    {cookie:'domestic=unsupported'},{'x-forwarded-host':'other.qiyu-example.test'}]){
    assert.equal((await a.call(auth,patch)).status,403)
  }
  assert.equal(a.visits(),0)
  assert.equal((await a.call(auth,{'x-csrf-token':randomBytes(32).toString('hex')})).status,403)
  const entry=await a.call(auth)
  assert.equal(entry.status,201)
  const set=entry.h['set-cookie']
  assert.ok(set?.length===1&&/^__Host-me_sa=[\w-]{43}; Path=\/; Secure; HttpOnly; SameSite=Strict$/.test(set[0]))
  const cookie=set[0].split(';')[0]
  assert.ok(!entry.body.includes(cookie.split('=')[1]))
  assert.equal(JSON.parse(entry.body).next,'AGE_CHECK')
  assert.equal(entry.h['cache-control'],'no-store')
  assert.equal((await a.call(state,{cookie})).status,200)
  assert.equal((await b.call(state,{cookie})).status,401)
  assert.equal((await a.call(state,{cookie,origin:'https://pre.qiyu-example.test'})).status,403)
  assert.equal((await a.call(state,{cookie,host:'pre.qiyu-example.test'})).status,403)
  assert.equal((await a.call(state,{cookie:cookie+'; '+cookie})).status,403)
  const page=await a.call('/',{cookie})
  assert.equal(page.status,200)
  assert.equal(page.h['cache-control'],'no-store')
  assert.equal(page.h['set-cookie'],undefined)
  const throttled=await a.call('/me/v1/auth/email-challenges')
  assert.equal(throttled.status,429)
  assert.equal(throttled.h['retry-after'],'36')
  assert.equal(JSON.parse(throttled.body).retry_after,36)
  assert.ok(!throttled.body.includes('provider'))
  const end=await a.call(logout,{cookie})
  assert.equal(end.status,204)
  assert.equal(end.h['set-cookie']?.[0],'__Host-me_sa=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0')
  assert.equal((await a.call(state,{cookie})).status,401)
  console.log('PASS two loopback origins, isolated synthetic sessions, trusted proxy, no-store, safe 429 and logout')
  console.log('requests='+timings.length+' max_ms='+Math.max(...timings).toFixed(1)+' over_1s='+timings.filter(ms=>ms>1000).length)
}finally{
  for(const site of [a,b])if(site.server.listening)await new Promise(resolve=>site.server.close(resolve))
}
