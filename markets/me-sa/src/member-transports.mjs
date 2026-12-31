// Private adapters for the registered mailbox and member chat only. The caller
// supplies the network boundary. Never pass caller-provided headers through.
import {isUtf8} from 'node:buffer'
import {timingSafeEqual} from 'node:crypto'
import {canonicalEmail} from './registered-identity.mjs'
import {verificationEmail} from './verification-mail.mjs'
import {resendEndpoint,resendReceipt,resendRequest} from './resend-mail.mjs'
import {chatRequest} from './luna-chat.mjs'
import {inspectMessage} from './chat-input.mjs'
import {responseRequest} from './luna.mjs'

const modelEndpoint='https://api.openai.com/v1/responses'
const json='application/json'
const check=value=>{if(!value)throw Error('MEMBER_TRANSPORT')}
const exact=(object,keys)=>object&&Object.getPrototypeOf(object)===Object.prototype&&
  Reflect.ownKeys(object).length===keys.length&&keys.every(key=>Object.hasOwn(object,key)&&
    Object.hasOwn(Object.getOwnPropertyDescriptor(object,key),'value'))
const matches=(expected,value)=>typeof value==='string'&&expected.length===value.length&&
  Buffer.byteLength(expected)===Buffer.byteLength(value)&&timingSafeEqual(Buffer.from(expected),Buffer.from(value))

function registeredMail(data,headers,signal){
  check(exact(headers,['Content-Type','Idempotency-Key'])&&headers['Content-Type']===json)
  check(Array.isArray(data.to)&&data.to.length===1)
  const recipient=canonicalEmail(data.to[0])
  const value=data.tags?.[0]?.value
  check(typeof value==='string'&&/^[a-f0-9]{48}$/.test(value))
  const key='sa-registered-'+value
  check(headers['Idempotency-Key']===key)
  const code=typeof data.text==='string'&&data.text.match(/\u2066(\d{6})\u2069/u)?.[1]
  const locale=data.html.includes('lang="ar-SA"')?'ar-SA':'en'
  return resendRequest(verificationEmail(locale,code),recipient,[{name:'sa_delivery',value}],key,signal)
}

// Recover only the allowed settings from the serialized instruction block, then
// rebuild it with the existing serializer. No conversation text is reclassified.
function memberInstructions(text,count){
  check(typeof text==='string'&&text.length<=4096)
  const persona=text.match(/^You are a fictional adult AI companion named (\w+),/u)?.[1].toLowerCase()
  const [,language,distance,address]=text.match(/^Reply in (.+)\. Tone: (\w+)\. Address the user: (\w+)\.$/mu)
  const [,selfStyle]=text.match(/^Arabic first person: (\w+)\./mu)
  const setting=value=>{
    const [dimension,option]=value.split('=')
    return {dimension,value:option}
  }
  const [,confirmed]=text.match(/^Confirmed preferences: ([\w=, ]+)\./mu)
  const [,temporary]=text.match(/^For this turn only: ([\w=]+)\.$/mu)
  check(temporary==='none'||count===1)
  return chatRequest({
    text:text.includes('\nThis turn: ')?'Just listen.':'Hello.',
    language:language==='English'?'en':'ar',persona,selfStyle,
    style:{distance,address,few:text.includes('\nAsk fewer questions,')},
    history:[],preferences:confirmed==='none'?[]:confirmed.split(', ').map(setting),
    temporary:temporary==='none'?null:setting(temporary)
  }).instructions
}

function modelRequest(data,headers,signal,authorization){
  check(exact(headers,['Content-Type','Authorization'])&&headers['Content-Type']===json&&
    matches(authorization,headers.Authorization))
  check(Array.isArray(data.input)&&data.input.length<=13&&data.input.length%2===1)
  for(const [index,line] of data.input.entries()){
    check(exact(line,['role','content'])&&line.role===(index%2?'assistant':'user')&&!inspectMessage(line.content).problem)
  }
  const body=JSON.stringify(responseRequest(memberInstructions(data.instructions,data.input.length),data.input))
  return {method:'POST',redirect:'error',signal,headers:{'Content-Type':json},body}
}

async function boundedReceipt(reply,url,signal,mail){
  check(reply instanceof Response)
  let reader
  const cancel=()=>{void (reader??reply.body)?.cancel().catch(()=>{})}
  signal.addEventListener('abort',cancel,{once:true})
  try{
    check(!signal.aborted&&!reply.redirected&&(!reply.url||reply.url===url))
    if(mail&&reply.status>=400&&reply.status<=599){
      // Preserve rejection versus unknown delivery without forwarding diagnostics.
      cancel()
      return new Response(null,{status:reply.status})
    }
    const max=mail?16384:1048576
    const length=reply.headers.get('content-length')
    check(reply.status===200&&reply.headers.get('content-type')?.split(';')[0].trim().toLowerCase()===json&&
      (length===null||/^\d+$/.test(length)&&Number(length)<=max))
    reader=reply.body.getReader()
    const chunks=[]
    let size=0
    while(true){
      const {done,value}=await reader.read()
      check(!signal.aborted)
      if(done)break
      check(value instanceof Uint8Array&&value.byteLength>0)
      size+=value.byteLength
      check(size<=max)
      chunks.push(value)
    }
    const bytes=Buffer.concat(chunks)
    check(isUtf8(bytes))
    const data=JSON.parse(bytes.toString('utf8'))
    check(data&&Object.getPrototypeOf(data)===Object.prototype)
    // The runtime validates the model receipt, usage and candidate independently.
    const clean=new Response(bytes,{headers:{'Content-Type':json}})
    if(!mail)return clean
    const receipt=await resendReceipt(clean)
    check(receipt.state==='ACCEPTED'&&!signal.aborted)
    return Response.json({id:receipt.receiptId})
  }catch(error){
    cancel()
    throw error
  }finally{
    signal.removeEventListener('abort',cancel)
    reader?.releaseLock()
  }
}

export function createMemberTransports(options){
  if(!exact(options,['resendKey','modelKey','send'])||typeof options.send!=='function'||
    typeof options.resendKey!=='string'||!/^re_[A-Za-z0-9_-]{12,200}$/.test(options.resendKey)||
    typeof options.modelKey!=='string'||!/^sk-[A-Za-z0-9_-]{24,240}$/.test(options.modelKey))
    throw Error('MEMBER_TRANSPORT_CONFIG')
  const {resendKey,modelKey,send}=options
  const route=(target,mail)=>async(url,init)=>{
    let signal,abort
    try{
      check(url===target&&exact(init,['method','redirect','signal','headers','body'])&&
        init.method==='POST'&&init.redirect==='error'&&init.signal instanceof AbortSignal&&!init.signal.aborted)
      signal=init.signal
      const {headers,body}=init
      check(typeof body==='string'&&Buffer.byteLength(body)<=(mail?16384:96000)&&
        !body.includes(resendKey)&&!body.includes(modelKey))
      const data=JSON.parse(body)
      const authorization='Bearer '+(mail?resendKey:modelKey)
      const request=mail?registeredMail(data,headers,signal):modelRequest(data,headers,signal,authorization)
      // Byte equality also rejects duplicate JSON fields and unexpected message data.
      check(request.body===body&&!signal.aborted)
      request.headers.Authorization=authorization
      const cancelled=new Promise((_,reject)=>{
        abort=()=>reject(Error('MEMBER_TRANSPORT'))
        signal.addEventListener('abort',abort,{once:true})
      })
      const result=Promise.resolve(send(target,request)).then(reply=>boundedReceipt(reply,target,signal,mail))
      return await Promise.race([result,cancelled])
    }catch{
      throw Error('MEMBER_TRANSPORT')
    }finally{
      if(abort)signal.removeEventListener('abort',abort)
    }
  }
  return Object.freeze({post:route(resendEndpoint,true),transport:route(modelEndpoint,false)})
}
