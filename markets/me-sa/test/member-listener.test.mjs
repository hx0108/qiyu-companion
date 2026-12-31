import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {randomBytes,randomUUID} from 'node:crypto'
import {createServer} from 'node:http'
import {request} from 'node:https'
import {testCertificate} from '../checks/member-cert.mjs'
import {saApplicationHost as host} from '../src/site-host.mjs'
import * as edge from '../src/member-edge.mjs'
import {matchMemberListeners} from '../src/member-listener.mjs'
import {startSocketMemberSite,startMemberSite,startProductionMemberSite} from '../src/member-site.mjs'

const v4='0100007F',v6='00000000000000000000000001000000'
const row=(hex,inode,port='480B',state='0A')=>
  '  1: '+hex+':'+port+' '+'0'.repeat(hex.length)+':0000 '+state+' 00000000:00000000 00:00000000 00000000 0 0 '+inode+' 1 0000000000000000\n'
const addresses=['127.0.0.1','::1'],inodes=['9097199254740993','34']
const tables={tcp:'  sl local_address rem_address st\n'+row(v4,'8','1538')+row(v4,inodes[0]),tcp6:row(v6,inodes[1])}
test('only exact interface, port and per-fd kernel socket inode match for IPv4, IPv6 or both',()=>{
  assert.ok(matchMemberListeners(addresses,inodes,tables,'LE'))
  assert.ok(matchMemberListeners([addresses[0]],[inodes[0]],{tcp:tables.tcp},'LE'))
  assert.ok(matchMemberListeners([addresses[1]],[inodes[1]],{tcp6:tables.tcp6},'LE'))
  assert.ok(matchMemberListeners(['192.0.2.3','2001:db8:1:2::9'],inodes,
    {tcp:row('030200C0',inodes[0]),tcp6:row('B80D0120020001000000000009000000',inodes[1])},'LE'))
  assert.ok(matchMemberListeners(['192.0.2.3','2001:db8:1:2::9'],inodes,
    {tcp:row('C0000203',inodes[0]),tcp6:row('20010DB8000100020000000000000009',inodes[1])},'BE'))
})
test('a partial pair, reversed order, ambiguous inode, non-listening socket or changed address rejects all',()=>{
  const refused=(a=addresses,i=inodes,t=tables)=>assert.equal(matchMemberListeners(a,i,t,'LE'),false)
  for(const list of [[],['::1','127.0.0.1'],['::1','::1'],['127.0.0.1','127.0.0.1'],[...addresses,'::1'],
    ['127.0.0.1','::2'],['127.0.0.1','::01'],['0.0.0.0','::1'],['127.0.0.1','::']])refused(list)
  for(const ids of [[inodes[0]],inodes.toReversed(),[inodes[0],inodes[0]],['9097199254740992','34'],['0','34']])
    refused(addresses,ids)
  for(const tcp6 of ['',tables.tcp6.repeat(2),row(v6,'34','01BB'),row(v6,'34','480B','01'),
    row(v6,'34','480B','07'),row('0'.repeat(32),'34'),row(v6,'034'),row(v6,'34').replace(':0000 0A',':0001 0A')])
    refused(addresses,inodes,{...tables,tcp6})
  refused(addresses,inodes,{tcp:tables.tcp6,tcp6:tables.tcp})
  assert.equal(matchMemberListeners(['0.0.0.0'],['5'],{tcp:row('00000000','5')},'LE'),false)
  assert.equal(matchMemberListeners(['::'],['5'],{tcp6:row('0'.repeat(32),'5')},'LE'),false)
})
test('there is no socket-mode fallback and both legacy launchers keep rejecting address options',async()=>{
  for(const addr of [undefined,null,'127.0.0.1',[],['::1','127.0.0.1'],['127.0.0.1:443'],['::ffff:127.0.0.1'],['fe80::1%lo']])
    await assert.rejects(startSocketMemberSite({},addr),/^Error: MEMBER_LISTENER$/)
  for(const start of [startMemberSite,startProductionMemberSite])
    await assert.rejects(start({addresses}),/^Error: MEMBER_CONFIG$/)
})

test('activated TLS accepts only the dedicated authority and canonicalizes a verified origin for loopback',async t=>{
  assert.equal(edge.memberSocketPort,18443)
  const certs=await testCertificate(),ip='127.0.0.1',authority=host+':18443',origin='https://'+authority
  const listen=async server=>{
    server.listen(0,ip)
    await once(server,'listening')
    t.after(()=>new Promise(resolve=>server.close(resolve)))
    return server.address().port
  }
  const delivered=[]
  const appPort=await listen(createServer((req,res)=>{
    req.resume()
    delivered.push([req.headers.host,req.headers.origin,req.headers['x-forwarded-for']])
    res.writeHead(200,{'content-type':'application/json'})
    res.end('{}')
  }))
  const feedback=await listen(createServer((req,res)=>{req.resume();res.writeHead(204);res.end()}))
  let ready=false
  const port=await listen(edge.createSocketMemberEdge({...certs,appPort,proxySecret:randomBytes(32),
    feedbackUrl:'http://'+ip+':'+feedback+'/resend/events'},()=>ready))
  const call=(headers,method='POST',servername=host)=>new Promise((resolve,reject)=>{
    const body=method==='POST'?'{}':undefined
    const options={host:ip,port,ca:certs.cert,agent:false,servername,method,path:'/me/v1/consents',
      signal:AbortSignal.timeout(4000),headers:{host:authority,'sec-fetch-site':'same-origin',
        ...(body?{'content-type':'application/json','content-length':'2','idempotency-key':randomUUID(),
          'x-csrf-token':randomBytes(32).toString('base64url')}:{}),...headers}}
    const client=request(options,res=>{
      res.resume()
      res.once('end',()=>resolve(res.statusCode))
      res.once('error',reject)
    })
    client.once('error',reject)
    client.end(body)
  })
  await assert.rejects(call({origin}))
  ready=true
  await assert.rejects(call({origin},'POST','other.example.org'))
  for(const wrong of [host,host+':443',host+':8443',host+':018443',host+':18444']){
    assert.equal(await call({host:wrong,origin}),403)
    assert.equal(await call({origin:'https://'+wrong}),403)
    assert.equal(await call({origin:'https://'+wrong},'GET'),403)
  }
  for(const wrong of [{},{origin:'null'},{origin:'http://'+authority},{origin,'x-forwarded-port':'18443'},
    {origin,'x-forwarded-for':'192.0.2.1'},{origin,forwarded:'host='+authority},{origin,'sec-fetch-site':'cross-site'}])
    assert.equal(await call(wrong),403)
  assert.equal(delivered.length,0)
  assert.equal(await call({origin}),200)
  assert.equal(await call({},'GET'),200)
  assert.deepEqual(delivered,[[host,'https://'+host,ip],[host,undefined,ip]])
})
