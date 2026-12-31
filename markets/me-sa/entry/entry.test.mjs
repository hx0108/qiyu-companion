import test from 'node:test'
import assert from 'node:assert/strict'
import {request} from 'node:https'
import {testCertificate} from '../checks/member-cert.mjs'
import {saApplicationHost as domain} from '../src/site-host.mjs'
import {createEntry,trafficGuard} from './server.mjs'
import {pages} from './pages.mjs'
const host=domain+':18443'

test('empty cohort: only public pages and their own static assets, no identity or session transport',async t=>{
  const {cert,key}=await testCertificate()
  const server=await createEntry({cert,key,content:await pages()})
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok))
  t.after(()=>server.close())
  const fetchPage=(path,method='GET',headers={},servername=domain)=>new Promise((resolve,reject)=>{
    request({hostname:'127.0.0.1',port:server.address().port,servername,ca:cert,agent:false,
      method,path,headers:{host,...headers}},r=>{
        let body=''
        r.on('data',d=>{body+=d}).on('end',()=>resolve({status:r.statusCode,body,headers:r.headers}))
      }).on('error',reject).end()
  })
  for(const [path,dir] of [['/','rtl'],['/ar','rtl'],['/en','ltr']]){
    const res=await fetchPage(path)
    assert.equal(res.status,200)
    assert.match(res.body,new RegExp('dir="'+dir+'"'))
    assert.match(res.body,dir==='rtl'?/<title>سَمَرنا<\/title>/:/<title>Samarna<\/title>/)
    assert.doesNotMatch(res.body,/Qiyu|قِ?يو/)
    assert.match(res.body,/src="\/samarna\.png"/)
    assert.doesNotMatch(res.body,/<script|<form|<input|<iframe|https?:\/\/(?!www.w3.org)/)
    assert.match(res.headers['content-security-policy'],/connect-src 'none'/)
    assert.equal(res.headers['set-cookie'],undefined)
    assert.equal(res.headers['cache-control'],'no-store')
  }
  for(const p of ['/me/v1/auth/email-challenges','/me/v1/auth/email-sessions','/me/v1/turns',
    '/resend/events','/me/v1/state','/.env','/entry.mjs','/site.key','/%2e%2e/','/?email=x','/member.mjs']){
    for(const verb of ['GET','POST'])assert.equal((await fetchPage(p,verb)).status,404)
  }
  for(const h of ['qiyu.qualisense.top',domain,'localhost','104.233.148.6:18443'])
    assert.equal((await fetchPage('/','GET',{host:h})).status,421)
  await assert.rejects(fetchPage('/','GET',{},'bad.example.org'))
  assert.equal((await fetchPage('/','HEAD')).body,'')
  assert.equal((await fetchPage('/en','POST')).status,405)
  assert.equal((await fetchPage('/','GET',{cookie:'session=synthetic'})).headers['set-cookie'],undefined)
  assert.equal((await fetchPage('/samarna.png','HEAD')).headers['content-type'],'image/png')
  for(const p of ['/entry.css','/entry-scenes.webp','/entry-oasis.webp'])
    assert.equal((await fetchPage(p,'HEAD')).status,200)
})
test('per-source request and aggregate byte ceilings apply without relying on forwarded headers',()=>{
  let now=100
  const allow=trafficGuard(()=>now)
  for(let i=0;i<60;i++)assert.ok(allow('a',0))
  assert.ok(!allow('a',1))
  assert.ok(allow('b',1))
  assert.ok(!allow('c',10*1024*1024))
  now+=60000
  assert.ok(allow('a',1))
})
