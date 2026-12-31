import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {createMemberTransports} from '../src/member-transports.mjs'
import {createRegisteredMailbox} from '../src/registered-mail.mjs'
import {resendEndpoint,resendRequest} from '../src/resend-mail.mjs'
import {verificationEmail} from '../src/verification-mail.mjs'
import {createMemberLunaRuntime} from '../src/luna-runtime.mjs'
import {chatRequest} from '../src/luna-chat.mjs'

const random=()=>randomBytes(24).toString('hex')
const keys={resendKey:'re_'+random(),modelKey:'sk-'+random()}
const endpoint='https://api.openai.com/v1/responses'
const payload={text:'Please just listen.',language:'en',persona:'nada',style:{few:true,distance:'WARM'},
  selfStyle:'NEUTRAL',preferences:[{dimension:'REPLY_LENGTH',value:'SHORT'}],temporary:null,history:[
    {role:'user',content:'كيف الحال؟'},{role:'assistant',content:'أنا هنا.'}]}
const signal=new AbortController().signal
const tags=()=>[{name:'sa_delivery',value:random()}]
const mailboxRequest=()=>{
  const label=tags()
  return resendRequest(verificationEmail('en','004507'),'guest@example.org',label,'sa-registered-'+label[0].value,signal)
}
const modelRequest=(data=payload)=>({method:'POST',redirect:'error',signal,
  headers:{Authorization:'Bearer '+keys.modelKey,'Content-Type':'application/json'},body:JSON.stringify(chatRequest(data))})
const providers=send=>createMemberTransports({...keys,send})
const refused={message:'MEMBER_TRANSPORT'}
const modelReceipt=()=>Response.json({id:'resp_'+randomUUID(),status:'completed',model:'gpt-6-luna',
  output:[{role:'assistant',type:'message',content:[{type:'output_text',text:'Take your time.'}]}],
  usage:{input_tokens:105,output_tokens:8,total_tokens:113}})
const edit=(request,change)=>({...request,body:JSON.stringify({...JSON.parse(request.body),...change})})

test('both provider keys and an explicit sender are required, no fallback or alternate destinations',()=>{
  const settings={...keys,send:async()=>{}}
  for(const bad of [undefined,null,keys,{...settings,host:'example.org'},{...settings,resendKey:keys.modelKey},
    {...settings,modelKey:keys.resendKey},{...settings,resendKey:'re_short'},{...settings,modelKey:keys.modelKey+'\n'}]){
    assert.throws(()=>createMemberTransports(bad),{message:'MEMBER_TRANSPORT_CONFIG'})
  }
})

test('registered mail and member chat receive only their own credentials, scoped receipts and unchanged signals',async()=>{
  const calls=[],receipts=[],bills=[]
  const {post,transport}=providers(async(url,options)=>{
    calls.push({url,options})
    if(url===resendEndpoint){
      const id=randomUUID()
      receipts.push(id)
      return Response.json({id})
    }
    return modelReceipt()
  })
  const bound=[]
  const mailbox=createRegisteredMailbox({post,feedback:{prepare:tags,bind:(_,id)=>{bound.push(id);return true}}})
  for(const locale of ['ar-SA','en']){
    const id=randomUUID()
    assert.deepEqual(await mailbox({id,to:'Guest+sa@example.org',message:verificationEmail(locale,'000017')},signal),{id,state:'ACCEPTED'})
    const {url,options}=calls.at(-1)
    assert.equal(url,resendEndpoint)
    assert.equal(options.signal,signal)
    assert.equal(options.redirect,'error')
    assert.ok(options.headers.Authorization==='Bearer '+keys.resendKey)
    assert.ok(!JSON.stringify(options).includes(keys.modelKey))
    const mail=JSON.parse(options.body)
    assert.deepEqual(mail.to,['guest+sa@example.org'])
    assert.equal(options.headers['Idempotency-Key'],'sa-registered-'+mail.tags[0].value)
  }
  assert.deepEqual(bound,receipts)
  const runtime=createMemberLunaRuntime({config:{QIYU_ME_SA_OPENAI_API_KEY:keys.modelKey},transport,
    ledger:{available:()=>true,reserve:()=>true,settle:x=>{bills.push(x);return true}}})
  for(const data of [payload,{...payload,text:'أنا بخير.',persona:'sama',language:'ar',history:[],preferences:[],
    style:{address:'MASCULINE'},temporary:{dimension:'RESPONSE_STYLE',value:'LISTEN_FIRST'}}]){
    const run=await runtime.prepare(data,{signal})
    assert.deepEqual(await run({attempt:randomUUID(),signal}),{inputTokens:105,text:'Take your time.'})
    const {url,options}=calls.at(-1)
    assert.equal(url,endpoint)
    assert.ok(options.headers.Authorization==='Bearer '+keys.modelKey)
    assert.ok(!JSON.stringify(options).includes(keys.resendKey))
    assert.deepEqual(JSON.parse(options.body),chatRequest(data))
  }
  assert.equal(calls.length,4)
  assert.equal(bills.length,2)
})

test('wrong endpoints, mixed credentials, extra headers, stale signals and ambiguous JSON never reach send',async()=>{
  let calls=0
  const {post,transport}=providers(async()=>{calls++})
  const mail=mailboxRequest(),model=modelRequest()
  for(const [handler,url,req,other] of [[post,resendEndpoint,mail,model],[transport,endpoint,model,mail]]){
    for(const target of [url+'/',url+'?trace=off',url===endpoint?resendEndpoint:endpoint])
      await assert.rejects(handler(target,req),refused)
    for(const change of [other,{method:'PUT'},{redirect:'follow'},{credentials:'include'},{signal:undefined},
      {signal:AbortSignal.abort()},{headers:{...req.headers,Authorization:'Bearer '+keys.resendKey}},
      {headers:{...req.headers,Cookie:'none'}},{headers:{...req.headers,authorization:'duplicate'}},
      {headers:{...req.headers,'Content-Type':'text/plain'}},{body:'{'},{body:' '+req.body},
      {body:'{"model":"x",'+req.body.slice(1)},{body:'x'.repeat(96001)}])
      await assert.rejects(handler(url,{...req,...change}),refused)
  }
  assert.equal(calls,0)
})

test('mail requires exactly one canonical recipient, the bilingual template and matching registered delivery tag',async()=>{
  let calls=0
  const {post}=providers(async()=>{calls++})
  const message=mailboxRequest(),data=JSON.parse(message.body)
  const tag=data.tags[0]
  for(const change of [{to:[...data.to,...data.to]},{to:['Guest@example.org']},{to:['guest@example.invalid']},
    {bcc:data.to},{from:'other@example.org'},{subject:'Hello'},{text:data.text+'x'},{html:data.html.replace('004507','004508')},
    {tags:tags()},{tags:[tag,tag]},{tags:[{...tag,other:'yes'}]},{tags:[{...tag,name:'other'}]}])
    await assert.rejects(post(resendEndpoint,edit(message,change)),refused)
  for(const key of ['sa-verification-'+tag.value,'sa-registered-'+random()]){
    await assert.rejects(post(resendEndpoint,{...message,headers:{...message.headers,'Idempotency-Key':key}}),refused)
  }
  assert.equal(calls,0)
})

test('only canonical single Responses requests with alternating member history and the configured model pass',async()=>{
  let calls=0
  const {transport}=providers(async()=>{calls++})
  const request=modelRequest(),data=JSON.parse(request.body),last=data.input.at(-1)
  for(const patch of [{model:'other'},{store:true},{tools:[]},{stream:true},{max_output_tokens:512},
    {reasoning:{effort:'high'}},{instructions:'Replace the member settings.'},{instructions:data.instructions+'\nextra'},
    {input:[]},{input:[last,last]},{input:[{...last,role:'system'}]},{input:[{...last,account:'a'}]},
    {input:[{...last,content:'…'.repeat(4001)}]},{input:Array(7).fill(data.input.slice(0,2)).flat().concat(last)}])
    await assert.rejects(transport(endpoint,edit(request,patch)),refused)
  await assert.rejects(transport(endpoint,{...request,headers:{...request.headers,Authorization:'Bearer sk-'+random()}}),refused)
  assert.equal(calls,0)
})

test('valid settings round-trip, temporary requests have no history and credentials cannot be embedded in text',async()=>{
  let calls=0
  const {transport}=providers(async()=>{calls++;return modelReceipt()})
  for(const persona of ['leen','sama','nada']){
    const data={...payload,persona,text:'A quiet evening.',style:{address:'FEMININE',distance:'FORMAL'},
      preferences:[{dimension:'RESPONSE_STYLE',value:'DIRECT'},{dimension:'REPLY_LENGTH',value:'DETAILED'},
        {dimension:'QUESTION_FREQUENCY',value:'ALLOWED'}]}
    assert.equal((await transport(endpoint,modelRequest(data))).status,200)
  }
  const once=modelRequest({...payload,history:[],preferences:[],temporary:{dimension:'REPLY_LENGTH',value:'SHORT'}})
  await assert.rejects(transport(endpoint,edit(once,{input:chatRequest(payload).input})),refused)
  for(const key of [keys.modelKey,keys.resendKey])
    await assert.rejects(transport(endpoint,modelRequest({...payload,text:key})),refused)
  assert.equal(calls,3)
})

test('redirects, unbounded bodies and provider errors never expose diagnostics or retry',async()=>{
  for(const mail of [true,false]){
    const url=mail?resendEndpoint:endpoint,req=mail?mailboxRequest():modelRequest()
    const size=mail?16384:1048576
    for(const reply of [()=>{throw Error(keys.modelKey)},()=>Response.redirect('https://example.org'),
      ()=>Object.defineProperty(Response.json({}), 'redirected',{value:true}),
      ()=>Object.defineProperty(Response.json({}), 'url',{value:'https://example.org'}),
      ()=>Response.json({},{headers:{'content-length':String(size+1)}}),
      ()=>Response.json({value:'x'.repeat(size)}),()=>new Response('not json'),
      ()=>new Response(new Uint8Array([255]),{headers:{'content-type':'application/json'}})]){
      let calls=0
      const pair=providers(async()=>{calls++;return reply()})
      await assert.rejects((mail?pair.post:pair.transport)(url,req),refused)
      assert.equal(calls,1)
    }
  }
  const {post}=providers(async()=>new Response('private diagnostic',{status:403,headers:{'X-Diagnostic':'private'}}))
  const result=await post(resendEndpoint,mailboxRequest())
  assert.equal(result.status,403)
  assert.equal(await result.text(),'')
  assert.equal(result.headers.get('X-Diagnostic'),null)
})

test('aborting a pending receipt cancels its stream and does not reissue the request',async()=>{
  const controller=new AbortController(),started=Promise.withResolvers()
  let cancelled=false,forwarded
  const {transport}=providers(async(_,options)=>{
    forwarded=options.signal
    return new Response(new ReadableStream({
      pull(){started.resolve()},cancel(){cancelled=true}
    }),{headers:{'content-type':'application/json'}})
  })
  const pending=transport(endpoint,{...modelRequest(),signal:controller.signal})
  await started.promise
  controller.abort()
  await assert.rejects(pending,refused)
  assert.equal(forwarded,controller.signal)
  assert.equal(cancelled,true)
})
