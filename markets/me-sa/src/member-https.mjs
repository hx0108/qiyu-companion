// Explicitly injected into createMemberTransports only. That adapter owns template,
// recipient, model instructions, credential equality and receipt validation.
import https from 'node:https'
import {checkServerIdentity,rootCertificates} from 'node:tls'
import {addAbortListener} from 'node:events'
import {resendEndpoint,resendRequest} from './resend-mail.mjs'
import {responseRequest} from './luna.mjs'

const modelEndpoint='https://api.openai.com/v1/responses'
const json='application/json'
const check=value=>{if(!value)throw Error('MEMBER_HTTPS')}

// Snapshot only own data properties. No caller options enter the TLS configuration.
function fields(input,names){
  check(input&&Object.getPrototypeOf(input)===Object.prototype)
  const entries=Object.getOwnPropertyDescriptors(input)
  check(Reflect.ownKeys(entries).length===names.length)
  return Object.fromEntries(names.map(name=>{
    check(Object.hasOwn(entries,name)&&Object.hasOwn(entries[name],'value'))
    return [name,entries[name].value]
  }))
}

function outbound(url,init,storyRequest){
  const mail=url===resendEndpoint
  check((mail&&!storyRequest)||url===modelEndpoint)
  const {method,redirect,headers,signal,body}=fields(init,['method','redirect','headers','signal','body'])
  check(method==='POST'&&redirect==='error'&&signal instanceof AbortSignal&&!signal.aborted)
  const names=['Content-Type','Authorization']
  if(mail)names.push('Idempotency-Key')
  const h=fields(headers,names)
  const key=mail?/^Bearer re_[A-Za-z0-9_-]{12,200}$/:/^Bearer sk-[A-Za-z0-9_-]{24,240}$/
  check(h['Content-Type']===json&&typeof h.Authorization==='string'&&key.test(h.Authorization))
  check(typeof body==='string'&&Buffer.byteLength(body)<=(mail?16384:96000)&&!body.includes(h.Authorization.slice(7)))
  const data=JSON.parse(body)
  if(mail){
    const label=h['Idempotency-Key']
    check(typeof label==='string'&&/^sa-registered-[a-f0-9]{48}$/.test(label))
    const tags=[{name:'sa_delivery',value:label.slice('sa-registered-'.length)}]
    check(Array.isArray(data.to)&&typeof data.to[0]==='string'&&typeof data.subject==='string'&&
      typeof data.text==='string'&&typeof data.html==='string'&&
      body===resendRequest(data,data.to[0],tags,label,signal).body)
  }else if(storyRequest){
    check(typeof data.instructions==='string'&&typeof data.input==='string'&&
      body===JSON.stringify(storyRequest(data.instructions,data.input)))
  }else{
    check(typeof data.instructions==='string'&&Array.isArray(data.input)&&
      body===JSON.stringify(responseRequest(data.instructions,data.input)))
  }
  const {hostname,pathname}=new URL(mail?resendEndpoint:modelEndpoint)
  const options={protocol:'https:',hostname,port:443,servername:hostname,path:pathname,method:'POST',
    agent:false,minVersion:'TLSv1.2',rejectUnauthorized:true,checkServerIdentity,ca:rootCertificates,
    maxHeaderSize:16384,headers:{...h,'Content-Length':Buffer.byteLength(body),'User-Agent':'sa-member/1'}}
  return {mail,options,signal,body}
}

async function receive(reply,mail){
  check(reply.socket?.encrypted===true&&reply.socket.authorized===true)
  const status=reply.statusCode
  if(mail&&Number.isInteger(status)&&status>=400&&status<=599)return new Response(null,{status})
  check(status===200)
  const header=name=>{
    const values=reply.headersDistinct[name]
    check(values===undefined||values.length===1)
    return values?.[0]
  }
  for(const name of ['location','content-encoding','upgrade','trailer'])check(header(name)===undefined)
  check(/^application\/json(?:;\s*charset=utf-8)?$/i.test(header('content-type')))
  const length=header('content-length'),transfer=header('transfer-encoding'),limit=mail?16384:1048576
  check(transfer===undefined||length===undefined&&/^chunked$/i.test(transfer))
  check(length===undefined||/^[1-9]\d*$/.test(length)&&Number(length)<=limit)
  const parts=[]
  let size=0
  for await(const chunk of reply){
    check(Buffer.isBuffer(chunk)&&chunk.length>0)
    size+=chunk.length
    check(size<=limit)
    parts.push(chunk)
  }
  check(reply.complete&&size>0&&(length===undefined||Number(length)===size))
  return new Response(Buffer.concat(parts,size),{headers:{'Content-Type':json}})
}

// One attempt, including DNS and receipt, even when the caller supplies no earlier deadline.
export async function sendMemberHttps(url,init){return transmit(url,init)}
export async function sendStoryHttps(url,init){
  const {saRequest}=await import('./story/provider.mjs')
  return transmit(url,init,saRequest)
}
async function transmit(url,init,storyRequest){
  let request,response,abort,timer
  try{
    const {mail,options,signal,body}=outbound(url,init,storyRequest)
    const {promise,resolve,reject}=Promise.withResolvers()
    const fail=()=>reject(Error('MEMBER_HTTPS'))
    timer=setTimeout(fail,mail?5000:30000)
    abort=addAbortListener(signal,fail)
    request=https.request(options,reply=>{
      if(signal.aborted||request.destroyed)return reply.destroy()
      response=reply
      receive(reply,mail).then(resolve,fail)
    })
    request.once('error',fail)
    request.once('upgrade',(_,socket)=>{socket.destroy();fail()})
    request.end(body)
    return await promise
  }catch{
    throw Error('MEMBER_HTTPS')
  }finally{
    clearTimeout(timer)
    abort?.[Symbol.dispose]()
    response?.destroy()
    request?.destroy()
  }
}
