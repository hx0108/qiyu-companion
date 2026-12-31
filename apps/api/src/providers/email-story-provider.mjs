import {randomUUID} from 'node:crypto'
import {TencentModerationAdapter} from './tencent-moderation-adapter.js'
import {TencentTc3Client} from './tencent-tc3-client.js'
import json from '../domain/story-v2/json.js'
const {strictParse}=json
const integer=n=>Number.isSafeInteger(n)&&n>=0
const requireOk=(ok,code)=>{if(!ok)throw new Error(code)}
export function safeCode(e){
  const code=e?.code||e?.message||e
  return typeof code==='string'&&/^[A-Z][A-Z_0-9]{1,60}$/.test(code)?code:'MODEL_FAILED'
}
async function responseJson(r){
  if(!r.ok)throw new Error('HTTP_'+Number(r.status))
  let size=0;const bytes=[]
  for await(const b of r.body){
    size+=b.byteLength
    requireOk(size<=131072,'RECEIPT')
    bytes.push(b)
  }
  return strictParse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(bytes)))
}

function billCN(data){
  const u=data.usage,input=u?.prompt_tokens,output=u?.completion_tokens,cached=u?.prompt_tokens_details?.cached_tokens??0
  requireOk(typeof data.model==='string'&&/^qwen3\.8-flash(?:-\d{4}-\d\d-\d\d)?$/.test(data.model)&&
    integer(input)&&input>0&&integer(output)&&integer(cached)&&cached<=input&&
    (u.total_tokens===undefined||u.total_tokens===input+output),'RECEIPT')
  return {receipt:data.id,model:data.model,input,output,cached,nano:(input-cached)*800+cached*100+output*2700}
}
export async function generateOnce({key,request,token,meter,signal,fetcher=fetch}){
  requireOk(meter.market==='cn'&&token,'CONFIG')
  const {instructions,input}=request
  requireOk([instructions,input].every(t=>typeof t==='string'&&t.trim()),'INVALID_INPUT')
  const wire={model:'qwen3.8-flash',stream:false,enable_thinking:false,preserve_thinking:false,max_tokens:384,
    messages:[{role:'system',content:instructions},{role:'user',content:input}],response_format:{type:'json_object'}}
  const body=JSON.stringify(wire)
  requireOk(Buffer.byteLength(body)<=12000,'INPUT_LIMIT')
  const timeout=12000, start=performance.now()
  const abort=AbortSignal.any([AbortSignal.timeout(timeout),...(signal?[signal]:[])])
  requireOk(!abort.aborted,'CANCELLED')
  await meter.reserve(key,'model')
  try {
    requireOk(!abort.aborted,'CANCELLED')
    const res=await fetcher('https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',{
      method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},redirect:'error',signal:abort,body})
    const data=await responseJson(res)
    const bill=billCN(data)
    await meter.settle(key,bill)
    requireOk(!abort.aborted&&performance.now()-start<timeout,'TIMEOUT')
    requireOk(bill.output>0&&bill.input<=3200&&bill.output<=384,'LIMIT_MISMATCH')
    let raw
    {
      const list=data.choices,m=list?.[0]?.message
      requireOk(Array.isArray(list)&&list.length===1&&list[0]?.finish_reason==='stop','TRUNCATED')
      requireOk(m?.role==='assistant'&&!m.tool_calls&&!m.function_call&&!m.refusal,'RECEIPT')
      raw=m.content
    }
    return strictParse(raw)
  }catch(e){
    const reason=abort.aborted?(signal?.aborted?'CANCELLED':'TIMEOUT'):safeCode(e)
    await meter.fail(key,reason)
    throw new Error(reason)
  }
}

export function createStoryChannel(cfg,meter){
  const market='cn'
  requireOk(meter.market===market&&cfg.token&&cfg.id&&cfg.secret&&cfg.biz&&cfg.region,'CONFIG')
  const timings=new Map()
  const moderator=new TencentModerationAdapter({
    client:new TencentTc3Client({secretId:cfg.id,secretKey:cfg.secret,region:cfg.region,timeoutMs:3000,
      fetchImpl:(url,init)=>{
        requireOk(url==='https://tms.tencentcloudapi.com','ENDPOINT')
        return (cfg.moderatorFetch||fetch)(url,{...init,redirect:'error'})
      }}),textBizType:cfg.biz})
  return {
    market,live:true,meter,timings,
    generate:(key,request,signal)=>generateOnce({key,request,token:cfg.token,meter,signal,
      fetcher:async (url,init)=>{
        const start=performance.now()
        const response=await (cfg.fetcher||fetch)(url,init)
        timings.set(key,{bytes:Buffer.byteLength(init.body),headersMs:response.headersMs??Math.round(performance.now()-start),reused:response.reused})
        return response
      }}),
    async review(key,stage,text,signal){
      requireOk(!signal.aborted,'CANCELLED')
      const id=key+':'+stage,units=Math.ceil([...text].length/500)
      await meter.reserve(id,stage,units)
      try{
        requireOk(!signal.aborted,'CANCELLED')
        const result=await moderator.moderateText({text,dataId:randomUUID(),signal,textDeadlineMs:3000})
        await meter.settle(id,{receipt:result.providerRequestId,model:'TMS',nano:units*2500000})
        requireOk(result.decision==='PASS','BLOCKED')
      }catch(e){
        await meter.fail(id,e)
        throw new Error(safeCode(e))
      }
    }
  }
}
