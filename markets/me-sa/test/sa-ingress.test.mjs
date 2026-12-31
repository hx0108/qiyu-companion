import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {request} from 'node:http'
import {once} from 'node:events'
import {createSaudiIngress} from '../src/sa-ingress.mjs'

const host='pre.qiyu-example.test',origin='https://'+host,proxySecret=randomBytes(32)
const challenge='/me/v1/auth/email-challenges',csrf=randomBytes(32).toString('hex')
const cfg={host,proxySecret,trustedProxy:'127.0.0.1',routes:['GET /','GET /me/v1/bootstrap',
  'GET /me/v1/conversations/:id/messages','POST '+challenge],handle:()=>({status:200,body:{safe:true}})}
const write={origin,'content-type':'application/json','x-csrf-token':csrf,'idempotency-key':randomUUID()}

async function start(t,handle=cfg.handle){
  let visits=0
  const server=createSaudiIngress({...cfg,handle:input=>{visits++;return handle(input)}})
  assert.equal(server.listening,false)
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>new Promise(resolve=>server.close(resolve)))
  const call=(path,extra={},data,method=data===undefined?'GET':'POST')=>new Promise((resolve,reject)=>{
    const headers={host,'x-forwarded-for':'192.0.2.5','x-forwarded-proto':'https',
      'x-sa-proxy':proxySecret.toString('base64url'),...extra}
    const req=request({host:'127.0.0.1',port:server.address().port,headers,path,method,agent:false},res=>{
      const chunks=[]
      res.on('data',chunk=>chunks.push(chunk))
      res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,text:Buffer.concat(chunks).toString()}))
      res.on('error',reject)
    })
    req.on('error',reject)
    req.end(data)
  })
  return {call,visits:()=>visits}
}

test('SA ingress accepts only a pinned site, loopback proxy, secret and explicit local routes',()=>{
  for(const input of [{host:'www.qualisense.top'},{host:host+'.'},{host:host+':443'},{trustedProxy:'0.0.0.0'},
    {proxySecret:undefined},{proxySecret:Buffer.alloc(16)},{handle:null},{routes:[]},
    ...['GET /api/v1/bootstrap','GET /me/v1/../other','POST /','GET /me/v1/*','GET /me/v1/:other','GET /me/v1/a?x=1'].map(route=>({routes:[route]}))]){
    assert.throws(()=>createSaudiIngress({...cfg,...input}),/INGRESS_CONFIG/)
  }
})

test('headers from other sites or ambiguous proxy chains never reach the backend',async t=>{
  const {call,visits}=await start(t)
  for(const patch of [{host:host+'.'},{host:host+':443'},{host:'different.qiyu-example.test'},
    {origin:'https://www.qualisense.top'},{'sec-fetch-site':'same-site'},{'sec-fetch-site':'cross-site'},
    {'x-forwarded-for':'192.0.2.2, 192.0.2.3'},{'x-forwarded-for':'invalid'},
    {'x-forwarded-for':['192.0.2.1','192.0.2.2']},{'x-forwarded-proto':'http'},
    {'x-sa-proxy':'untrusted'},{'x-real-ip':'192.0.2.2'},{forwarded:'for=192.0.2.1'},
    {'x-sa-owner':'not-a-browser-ticket'},{authorization:'test'},{cookie:'__Host-me_sa_lab=sample'},
    {cookie:'__Host-me_sa='+csrf+'; __Host-me_sa='+csrf}]){
    assert.equal((await call('/me/v1/bootstrap',patch)).status,403)
  }
  assert.equal(visits(),0)
})

test('only allowed paths and complete same-origin JSON writes are dispatched',async t=>{
  let seen
  const {call,visits}=await start(t,input=>{seen=input;return {body:{ok:true},status:200}})
  for(const path of ['/api/v1/bootstrap','/me/v1/unapproved','/me/v1/bootstrap?token=private',
    '/me/v1/a/../bootstrap','/me/v1/%62ootstrap','/me/v1/conversations/bad/messages']){
    assert.equal((await call(path)).status,404)
  }
  for(const k of ['origin','x-csrf-token','idempotency-key']){
    const copy={...write};delete copy[k]
    assert.equal((await call(challenge,copy,'{}')).status,403)
  }
  assert.equal((await call(challenge,{...write,'sec-fetch-site':'none'},'{}')).status,403)
  assert.equal((await call(challenge,{...write,'content-type':'text/plain'},'{}')).status,415)
  assert.equal((await call(challenge,write,'[]')).status,422)
  assert.equal((await call(challenge,write,Buffer.from([255]))).status,422)
  assert.equal((await call(challenge,write,'x'.repeat(65537))).status,413)
  assert.equal(visits(),0)
  assert.equal((await call(challenge,{...write,'x-forwarded-for':'::ffff:c000:205'},'{"locale":"ar-SA"}')).status,200)
  assert.equal(seen.source,'192.0.2.5')
  assert.equal(seen.body.locale,'ar-SA')
  assert.ok(seen.csrf===csrf&&seen.key===write['idempotency-key'])
  assert.ok(!JSON.stringify(seen).includes(proxySecret.toString('base64url')))
  const path='/me/v1/conversations/'+randomUUID()+'/messages'
  assert.equal((await call(path)).status,200)
  assert.equal(seen.path,path)
  assert.equal(visits(),2)
})

test('private material is not cached or echoed from errors, unexpected replies or static routes',async t=>{
  const secret='unpublished detail'
  const cases=[()=>{throw Error(secret)},()=>({status:503,body:{code:secret,detail:secret}}),
    ()=>({status:200,body:{token:secret}}),()=>({status:200,body:{data:{refresh_token:secret}}}),
    ()=>({status:200,body:{ok:true},session:'invalid'}),()=>({status:200,body:Buffer.from('local')} )]
  const {call}=await start(t,()=>cases.shift()())
  for(let i=0;i<5;i++){
    const res=await call('/me/v1/bootstrap')
    assert.equal(res.status,503)
    assert.equal(res.headers['cache-control'],'no-store')
    assert.ok(!res.text.includes(secret)&&!res.headers['set-cookie'])
    assert.ok(JSON.parse(res.text).request_id)
  }
  const page=await call('/')
  assert.equal(page.status,200)
  assert.equal(page.headers['cache-control'],'no-store')
  assert.equal(page.headers['referrer-policy'],'no-referrer')
  assert.match(page.headers['content-security-policy'],/frame-ancestors 'none'/)
  assert.ok(!page.headers['access-control-allow-origin'])
})

test('even a mistaken handler cannot echo its current session under a different field',async t=>{
  const cookie='__Host-me_sa='+randomBytes(32).toString('base64url')
  const {call}=await start(t,({session})=>({status:200,body:{detail:'context '+session}}))
  const res=await call('/me/v1/bootstrap',{cookie})
  assert.equal(res.status,503)
  assert.ok(!res.text.includes(cookie.slice(cookie.indexOf('=')+1)))
})
