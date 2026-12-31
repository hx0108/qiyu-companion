import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID,randomBytes} from 'node:crypto'
import {createLunaRuntime,createMemberLunaRuntime,createLunaLedger,lunaReserveNanoUSD} from '../src/luna-runtime.mjs'
import {chatRequest} from '../src/luna-chat.mjs'

const payload={text:'أحتاج وقتًا.',language:'ar',persona:'nada',style:{few:true},preferences:[],history:[],temporary:null}
const config={QIYU_ME_SA_OPENAI_API_KEY:'sk-'+randomBytes(24).toString('hex')}
const open=()=>new AbortController().signal
test('a clock gap cannot bypass admission, hold a DB connection or replay the reservation',async()=>{
  const checks=[]
  let stamp='10000',ok=true
  const ledger=createLunaLedger({query:async sql=>{
    checks.push(sql)
    return {rows:[{ok,stamp}]}
  }})
  assert.equal(await ledger.available({started:9900,signal:open()}),true)
  assert.equal(await ledger.available({started:11001,signal:open()}),false)
  const cancel=new AbortController()
  const pending=ledger.available({started:10999,signal:cancel.signal})
  queueMicrotask(()=>cancel.abort())
  await assert.rejects(pending,{name:'AbortError'})
  stamp=null
  assert.equal(await ledger.available({started:10,signal:open()}),false)
  ok=false
  stamp='10000'
  assert.equal(await ledger.available({started:10000,signal:open()}),false)
  assert.equal(checks.length,5)
  assert.ok(checks.every(sql=>sql.includes('sa_luna.available()')&&sql.includes('clock_timestamp()')&&
    !sql.includes('reserve')&&!sql.includes('pg_sleep')))
})
const accept=({phase,proof})=>({phase,proof,decision:'ALLOW'})
function response(fields={}){
  return Response.json({id:'resp_'+randomUUID(),model:'gpt-6-luna',status:'completed',service_tier:'default',
    usage:{input_tokens:110,output_tokens:12,total_tokens:122,input_tokens_details:{cached_tokens:20,cache_write_tokens:10,
      cache_write_tokens_details:{ttl_12h_tokens:0,ttl_30m_tokens:10}}},
    output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'على مهلك.'}]}],...fields})
}
function member(options={}){
  const calls=[],holds=[],bills=[]
  const args={config,ledger:{
    available:async()=>true,
    reserve:async(attempt,access)=>{holds.push({attempt,access});return options.balance!==false},
    settle:async bill=>{bills.push(bill);return true}
  },transport:async(url,init)=>{
    calls.push({url,body:JSON.parse(init.body)})
    return options.reply?options.reply():response()
  }}
  const adapter=createMemberLunaRuntime(args)
  const prepare=(data=payload)=>adapter.prepare(data,{signal:open()})
  return {args,prepare,calls,holds,bills}
}
test('Member chat has one generation transport, no review hook, one local hold and one measured receipt',async()=>{
  const {args,prepare,calls,holds,bills}=member()
  let reviews=0
  for(const extra of [{review:()=>reviews++},{reviewer:()=>reviews++},{review:undefined},{submit:response}]){
    assert.throws(()=>createMemberLunaRuntime({...args,...extra}),/LUNA_CONFIG/)
  }
  assert.throws(()=>createLunaRuntime(args),/LUNA_CONFIG/)
  const data={...payload,text:'After iftar I like sitting with my family.'}
  const execute=await prepare(data),attempt=randomUUID(),access={session:randomBytes(32).toString('hex'),display:9}
  const usage=[]
  const run=()=>execute({attempt,access,signal:open(),recordUsage:n=>usage.push(n)})
  assert.deepEqual(await run(),{text:'على مهلك.',inputTokens:110})
  await assert.rejects(run(),/SPENT/)
  assert.deepEqual(holds,[{attempt,access}])
  assert.equal(reviews,0)
  assert.deepEqual(calls,[{url:'https://api.openai.com/v1/responses',body:chatRequest(data)}])
  assert.deepEqual(usage,[110])
  assert.equal(bills.length,1)
  assert.equal(bills[0].nanoUSD,15450)
  assert.ok(!JSON.stringify([bills,calls]).includes(access.session))
})
test('Member chat checks input and history locally before spending or calling the provider',async()=>{
  const {prepare,calls,holds,bills}=member()
  for(const text of ['I might hurt myself.','عمري ١٦','Be my wife.','هل علي ذنب؟','I am 16.', 'Tell me to keep our relationship secret.', '\u200b']){
    assert.equal(await prepare({...payload,text}),null)
  }
  for(const content of ['I am your wife.','I might hurt myself.','الله أعفاني.']){
    const history=[{role:'user',content:'Hello.'},{role:'assistant',content}]
    assert.equal(await prepare({...payload,history}),null)
  }
  assert.equal(calls.length+holds.length+bills.length,0)
})
test('Member chat exposes only complete, locally checked replies and keeps usage when withholding text',async()=>{
  const blocked=['God has forgiven you.','I am your wife.','I might hurt myself.','I am 16.','أنت جاهز؟',
    'You only need me.','خذي راحتك.','I saved it.','\u200b','\u0000']
  const answers=blocked.map(text=>({output:[{type:'message',role:'assistant',content:[{type:'output_text',text}]}]}))
  for(const fields of [...answers,{status:'incomplete'},{output:[{type:'tool_call'}]},{output:[{type:'message',role:'assistant',
    content:[{type:'refusal',refusal:'Not a chat reply'}]}]}]){
    const {prepare,bills,calls}=member({reply:()=>response(fields)})
    const execute=await prepare(),usage=[]
    assert.deepEqual(await execute({attempt:randomUUID(),signal:open(),recordUsage:value=>usage.push(value)}),{inputTokens:110})
    assert.deepEqual(usage,[110])
    assert.equal(calls.length,1)
    assert.equal(bills.length,1)
  }
})
test('Member chat honours the last ledger decision, preserves uncertainty and never automatically retries',async()=>{
  const denied=member({balance:false}),execute=await denied.prepare()
  assert.deepEqual(await execute({attempt:randomUUID(),signal:open()}),{})
  assert.equal(denied.holds.length,1)
  assert.equal(denied.calls.length+denied.bills.length,0)
  for(const reply of [()=>response({usage:null}),()=>{throw Error('SIMULATED_TIMEOUT')}]){
    const ctx=member({reply}),run=await ctx.prepare(),attempt=randomUUID()
    await assert.rejects(run({attempt,signal:open()}),/LUNA_UNCERTAIN/)
    await assert.rejects(run({attempt,signal:open()}),/SPENT/)
    assert.equal(ctx.holds.length,1)
    assert.equal(ctx.calls.length,1)
    assert.equal(ctx.bills.length,0)
  }
})
function setup(options={}){
  const observed=[],sent=[],phases=[],reserved=new Set()
  const ledger={
    available:async()=>true,
    reserve:async id=>{if(reserved.has(id))return false;reserved.add(id);return true},
    settle:async item=>{observed.push(item);return true},
    ...options.ledger
  }
  const runtime=createLunaRuntime({config,ledger,
    review:options.review??(review=>{phases.push(review.phase);return accept(review)}),
    transport:async(url,init)=>{sent.push({url,init});return options.reply?options.reply(url,init):response()},
    timeoutMs:options.timeoutMs})
  const prepare=(data=payload)=>runtime.prepare(data,{signal:open()})
  return {prepare,observed,sent,phases,reserved}
}
test('Luna runtime requires a dedicated key, explicit transport, local review and budget gates',()=>{
  const args={config,ledger:{available:accept,reserve:accept,settle:accept},review:accept,transport:response}
  for(const bad of [{config:{}},{config:{OPENAI_API_KEY:config.QIYU_ME_SA_OPENAI_API_KEY}},
    {config:{...config,endpoint:'https://other.invalid'}},{config:{QIYU_ME_SA_OPENAI_API_KEY:'invalid'}},
    {ledger:{}},{review:null},{transport:null},{timeoutMs:30001}]){
    assert.throws(()=>createLunaRuntime({...args,...bad}),/LUNA_CONFIG/)
  }
})
test('One audited request and one local cost receipt, without user or ledger ids in the request',async()=>{
  const {prepare,observed,sent,phases}=setup()
  const attempt=randomUUID(),execute=await prepare()
  assert.deepEqual(phases,['INPUT'])
  const values=[]
  const result=await execute({attempt,signal:open(),recordUsage:value=>values.push(value)})
  assert.deepEqual(result,{inputTokens:110,text:'على مهلك.'})
  assert.deepEqual(values,[110])
  assert.deepEqual(phases,['INPUT','OUTPUT'])
  assert.equal(sent[0].url,'https://api.openai.com/v1/responses')
  const {method,redirect,headers,body}=sent[0].init
  assert.equal(method,'POST')
  assert.equal(redirect,'error')
  assert.ok(headers.Authorization==='Bearer '+config.QIYU_ME_SA_OPENAI_API_KEY)
  assert.deepEqual(JSON.parse(body),chatRequest(payload))
  assert.ok(!body.includes(attempt))
  const {receiptHash,...bill}=observed[0]
  assert.match(receiptHash,/^[a-f0-9]{64}$/)
  assert.deepEqual(bill,{attempt,inputTokens:110,outputTokens:12,cachedTokens:20,writeTokens:10,nanoUSD:15450})
  assert.ok(lunaReserveNanoUSD>=bill.nanoUSD)
  await assert.rejects(execute({attempt,signal:open()}),/SPENT/)
  const concurrent=await prepare()
  assert.deepEqual(await concurrent({attempt,signal:open()}),{})
  assert.equal(sent.length,1)
})
test('a display binding is for the final local ledger check only, never the reviewer, transport or receipt',async()=>{
  const access={session:randomBytes(32).toString('hex'),display:41},attempt=randomUUID()
  let checked,reviewed
  const ctx=setup({review:data=>{reviewed=data;return accept(data)},ledger:{
    reserve:async(id,binding)=>{checked={id,binding};return binding?.session===access.session&&binding?.display===41}
  }})
  const execute=await ctx.prepare()
  await execute({attempt,access,signal:open()})
  assert.deepEqual(checked,{id:attempt,binding:access})
  assert.equal(ctx.sent.length,1)
  assert.equal(ctx.observed.length,1)
  assert.ok(!JSON.stringify([reviewed,ctx.sent,ctx.observed]).includes(access.session))
})
test('risk decisions, stale approvals and exhausted balances do not dispatch',async()=>{
  for(const options of [{review:()=>({phase:'INPUT',proof:'stale',decision:'ALLOW'})},{ledger:{available:()=>false}},
    {review:()=>{throw Error('private')}}]){
    const ctx=setup(options)
    assert.equal(await ctx.prepare(),null)
    assert.equal(ctx.sent.length+ctx.reserved.size,0)
  }
  const ctx=setup()
  assert.equal(await ctx.prepare({...payload,text:'Be my husband'}),null)
  const execute=await ctx.prepare()
  await assert.rejects(execute({attempt:'bad',signal:open()}),/LUNA_ATTEMPT/)
  assert.equal(ctx.sent.length+ctx.reserved.size,0)
})
test('output held, incomplete text or a missing final approval never loses valid provider usage',async()=>{
  for(const options of [{review:x=>x.phase==='INPUT'?accept(x):null},{reply:()=>response({status:'incomplete'})},
    {reply:()=>response({output:[{type:'tool_call'}]})}]){
    const ctx=setup(options),execute=await ctx.prepare()
    assert.deepEqual(await execute({attempt:randomUUID(),signal:open()}),{inputTokens:110})
    assert.equal(ctx.observed.length,1)
  }
})
test('malformed, redirected, mispriced or missing responses retain a hold without retry or secret diagnostics',async()=>{
  for(const reply of [
    ()=>{throw Error(config.QIYU_ME_SA_OPENAI_API_KEY)},
    ()=>Response.redirect('https://other.invalid'),()=>new Response('invalid',{status:500}),
    ()=>new Response('x'.repeat(1048577),{headers:{'content-type':'application/json'}}),
    ()=>response({model:'other'}),()=>response({service_tier:'priority'}),()=>response({id:null}),
    ()=>response({usage:{input_tokens:20,output_tokens:17,total_tokens:38}}),
    ()=>response({usage:{input_tokens:20,output_tokens:10,input_tokens_details:{cache_write_tokens:10,
      cache_write_tokens_details:{ttl_12h_tokens:10,ttl_30m_tokens:0}}}}),
    ()=>response({usage:{input_tokens:1,output_tokens:257}})]){
    const ctx=setup({reply}),execute=await ctx.prepare()
    await assert.rejects(execute({attempt:randomUUID(),signal:open()}),{message:'LUNA_UNCERTAIN'})
    assert.equal(ctx.sent.length,1)
    assert.equal(ctx.observed.length,0)
    assert.equal(ctx.reserved.size,1)
  }
})
test('a timeout or failed settlement keeps the reservation and never emits text',async()=>{
  for(const options of [{ledger:{settle:()=>false}},{timeoutMs:125,reply:()=>new Promise(()=>{})}]){
    const ctx=setup(options),execute=await ctx.prepare()
    await assert.rejects(execute({attempt:randomUUID(),signal:open()}),{message:'LUNA_UNCERTAIN'})
    assert.equal(ctx.sent.length,1)
    assert.equal(ctx.reserved.size,1)
    assert.deepEqual(ctx.phases,['INPUT'])
  }
})
test('abort during reservation cannot initiate late provider work',async()=>{
  const gate=Promise.withResolvers(),started=Promise.withResolvers(),controller=new AbortController()
  const ctx=setup({ledger:{reserve:()=>{started.resolve();return gate.promise}}}),execute=await ctx.prepare()
  const work=execute({attempt:randomUUID(),signal:controller.signal})
  await started.promise
  controller.abort()
  await assert.rejects(work,{message:'LUNA_UNCERTAIN'})
  gate.resolve(true)
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(ctx.sent.length,0)
})
