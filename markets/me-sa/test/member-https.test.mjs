import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter,getEventListeners} from 'node:events'
import {Readable} from 'node:stream'
import {randomBytes,randomUUID} from 'node:crypto'
import tls from 'node:tls'
import https from 'node:https'
import {sendMemberHttps} from '../src/member-https.mjs'
import {createMemberTransports} from '../src/member-transports.mjs'
import {resendEndpoint,resendRequest} from '../src/resend-mail.mjs'
import {chatRequest} from '../src/luna-chat.mjs'
import {verificationEmail} from '../src/verification-mail.mjs'

const token=()=>randomBytes(24).toString('hex')
const keys={modelKey:'sk-'+token(),resendKey:'re_'+token()}
const model='https://api.openai.com/v1/responses',mail=resendEndpoint
const json='application/json',refused={message:'MEMBER_HTTPS'}
const payload={text:'أنا بخير.',persona:'sama',language:'ar',history:[],preferences:[],
  style:{address:'MASCULINE'},selfStyle:'NEUTRAL',temporary:null}
function request(url,signal=new AbortController().signal){
  if(url===mail){
    const value=token()
    return resendRequest(verificationEmail('ar-SA','001234'),'guest@example.org',
      [{name:'sa_delivery',value}],'sa-registered-'+value,signal)
  }
  return {method:'POST',signal,redirect:'error',headers:{'Content-Type':json,Authorization:'Bearer '+keys.modelKey},
    body:JSON.stringify(chatRequest(payload))}
}
function wire(url,signal){
  const init=request(url,signal)
  if(url===mail)init.headers.Authorization='Bearer '+keys.resendKey
  return init
}

function response({status=200,parts=['{}'],headers={},complete=true,verified=true}={}){
  const stream=Readable.from(parts.map(value=>Buffer.from(value)))
  stream.statusCode=status
  stream.socket={authorized:verified,encrypted:true}
  stream.headersDistinct={'content-type':[json+'; charset=utf-8'],...headers}
  stream.complete=complete
  return stream
}

// Replace request before any call. A second tripwire prevents opening a TLS socket if a test regresses.
function offline(t,respond){
  const calls=[]
  const guard=t.mock.method(tls,'connect',()=>{throw Error('UNEXPECTED_NETWORK')})
  t.mock.method(globalThis,'fetch',()=>{throw Error('UNEXPECTED_FETCH')})
  t.after(()=>assert.equal(guard.mock.callCount(),0))
  t.mock.method(https,'request',(options,callback)=>{
    const req=new EventEmitter()
    req.destroy=()=>{req.destroyed=true}
    req.end=body=>{
      calls.push({options,body,req})
      queueMicrotask(()=>respond?.(req,callback))
    }
    return req
  })
  return calls
}

test('both member adapters reach their own fixed TLS origin once with byte-accurate Arabic payloads',async t=>{
  const id=randomUUID(),bodies=[{id},{id:'resp_'+randomUUID(),status:'completed'}]
  const calls=offline(t,(_,reply)=>{
    const bytes=Buffer.from(JSON.stringify(bodies[calls.length-1]))
    reply(response({parts:[bytes.subarray(0,3),bytes.subarray(3)],
      headers:{'content-length':[String(bytes.length)],'set-cookie':['ignored']}}))
  })
  const {post,transport}=createMemberTransports({...keys,send:sendMemberHttps})
  for(const [url,send,key] of [[mail,post,keys.resendKey],[model,transport,keys.modelKey]]){
    const init=request(url)
    const result=await send(url,init)
    assert.equal(result.status,200)
    assert.equal(result.headers.has('set-cookie'),false)
    assert.deepEqual(await result.json(),bodies[calls.length-1])
    const {options,body}=calls.at(-1)
    const {hostname,pathname}=new URL(url)
    assert.equal(options.protocol,'https:')
    assert.equal(options.hostname,hostname)
    assert.equal(options.servername,hostname)
    assert.equal(options.port,443)
    assert.equal(options.path,pathname)
    assert.equal(options.agent,false)
    assert.equal(options.rejectUnauthorized,true)
    assert.equal(options.checkServerIdentity,tls.checkServerIdentity)
    assert.equal(options.minVersion,'TLSv1.2')
    assert.equal(options.method,'POST')
    assert.equal(options.headers['Content-Length'],Buffer.byteLength(init.body))
    assert.equal(options.headers['Content-Type'],json)
    assert.equal(options.headers['Idempotency-Key'],init.headers['Idempotency-Key'])
    assert.ok(options.headers.Authorization==='Bearer '+key)
    assert.equal(body,init.body)
    assert.equal(getEventListeners(init.signal,'abort').length,0)
  }
  assert.equal(calls.length,2)
})

test('refuse alternate endpoints, crossed secrets or bodies, extra options and header injection before I/O',async t=>{
  const calls=offline(t,(_,reply)=>reply(response()))
  for(const url of [mail,model]){
    const init=wire(url),other=wire(url===mail?model:mail)
    for(const bad of [url+'/',url+'?a',url.replace('https:','http:'),url.replace('.com/','.com:443/'),
      url.replace('api.','relay@api.'),new URL(url),'https://localhost/'])
      await assert.rejects(sendMemberHttps(bad,init),refused)
    for(const change of [other,{body:other.body},{body:'{'},{body:'x'.repeat(url===mail?16385:96001)},
      {signal:AbortSignal.abort()},{method:'GET'},{agent:false},{redirect:'follow'},{proxy:'local'},{rejectUnauthorized:false}])
      await assert.rejects(sendMemberHttps(url,{...init,...change}),refused)
    for(const field of [{Authorization:other.headers.Authorization},{Authorization:init.headers.Authorization+'\n'},
      {'Content-Type':'text/plain'},{Cookie:'no'},{authorization:'no'},{Host:'other'},{'Idempotency-Key':'invalid'}])
      await assert.rejects(sendMemberHttps(url,{...init,headers:{...init.headers,...field}}),refused)
    const headers={...init.headers,get Authorization(){throw Error('private')}}
    await assert.rejects(sendMemberHttps(url,{...init,headers}),refused)
  }
  assert.equal(calls.length,0)
})

test('no redirects, TLS fallback, mixed framing, incomplete or oversized streamed receipts',async t=>{
  let mock
  const calls=offline(t,(_,reply)=>reply(response(mock)))
  let attempts=0
  for(const url of [mail,model]){
    const limit=url===mail?16384:1048576
    for(mock of [{status:307},{status:201},{verified:false},{complete:false},{parts:[]},
      {headers:{location:['https://example.org/']}},{headers:{'content-encoding':['gzip']}},
      {headers:{'content-type':['text/html']}},{headers:{'content-type':[json,json]}},
      {headers:{'content-length':['3']}},{headers:{'content-length':['2','2']}},
      {headers:{'content-length':['2'],'transfer-encoding':['chunked']}},
      {headers:{'content-length':[String(limit+1)]}},
      {parts:[Buffer.alloc(limit),Buffer.from('x')]}]){
      await assert.rejects(sendMemberHttps(url,wire(url)),refused)
      assert.equal(calls.length,++attempts)
    }
  }
})

test('only mail preserves the rejection status, with no provider diagnostics or retry',async t=>{
  let status
  const calls=offline(t,(_,reply)=>reply(response({status,parts:['private']})))
  for(status of [400,408,429,503]){
    const receipt=await sendMemberHttps(mail,wire(mail))
    assert.equal(receipt.status,status)
    assert.equal(receipt.body,null)
    await assert.rejects(sendMemberHttps(model,wire(model)),refused)
  }
  assert.equal(calls.length,8)
})

test('connection errors, aborts, stalled bodies and upgrades close once and expose no raw failure reason',async t=>{
  let action
  const calls=offline(t,(req,reply)=>action(req,reply))
  const controller=new AbortController()
  let stream
  for(action of [req=>req.emit('error',Error('private')),req=>req.emit('upgrade',null,req),
    (_,reply)=>{
      stream=response()
      stream._read=()=>{}
      reply(stream)
      controller.abort(Error('private'))
    }]){
    await assert.rejects(sendMemberHttps(mail,wire(mail,controller.signal)),refused)
    assert.ok(calls.at(-1).req.destroyed)
    assert.equal(getEventListeners(controller.signal,'abort').length,0)
  }
  assert.equal(calls.length,3)
  assert.ok(stream.destroyed)
})

test('absolute deadlines span DNS through the last byte, without relying on socket inactivity',async t=>{
  const calls=offline(t)
  let fire,ms
  t.mock.method(globalThis,'setTimeout',(callback,delay)=>{fire=callback;ms=delay})
  for(const url of [mail,model]){
    const pending=sendMemberHttps(url,wire(url))
    assert.equal(ms,url===mail?5000:30000)
    fire()
    await assert.rejects(pending,refused)
    assert.ok(calls.at(-1).req.destroyed)
  }
  assert.equal(calls.length,2)
})
