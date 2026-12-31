import {extract,responseRequest} from '../luna.mjs'
import {receipt} from '../luna-runtime.mjs'
// Only the local reservation decision can signal definite non-dispatch.
// A transport error with the same message is not proof of a refused hold.
export class StoryReservationDeclined extends Error {
  constructor(){super('BUDGET')}
}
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

// JSON.parse discards duplicate keys. Walk lexical tokens too, decoding escaped key names.
export function strictParse(s){
  requireOk(typeof s==='string'&&s.length<=131072,'INVALID_JSON')
  let data
  try{data=JSON.parse(s)}catch{throw new Error('INVALID_JSON')}
  requireOk(data&&typeof data==='object'&&!Array.isArray(data),'INVALID_JSON')
  const stack=[]
  for(const match of s.matchAll(/"(?:[^"\\]|\\.)*"|[{}\[\]]/gs)){
    const token=match[0]
    if(token==='{'||token==='['){requireOk(stack.length<32,'INVALID_JSON');stack.push(new Set())}
    else if(token==='}'||token===']')stack.pop()
    else if(s.slice(match.index+token.length).trimStart().startsWith(':')){
      const k=JSON.parse(token), keys=stack.at(-1)
      requireOk(keys&&!keys.has(k)&&!['__proto__','constructor','prototype'].includes(k),'INVALID_JSON')
      keys.add(k)
    }
  }
  return data
}

function billSA(data,key){
  const bill=receipt(data,key)
  // The local meter hashes the original response ID itself. Keep its
  // existing duplicate detection across versions of the receipt validator.
  return {receipt:data.id,model:data.model,input:bill.inputTokens,output:bill.outputTokens,
    cached:bill.cachedTokens,nano:bill.nanoUSD}
}
export function saRequest(instructions,input){
  const schema={type:'object',additionalProperties:false,required:['schema','language','line','proposal'],
    properties:{schema:{type:'integer',enum:[1]},language:{type:'string',enum:['en','ar']},
      line:{type:'string'},proposal:{type:['string','null']}}}
  return {...responseRequest(instructions,input),text:{format:{type:'json_schema',name:'story_reply',strict:true,schema}}}
}
export async function generateOnce({key,request,token,meter,signal,fetcher=fetch}){
  requireOk(meter.market==='sa'&&token,'CONFIG')
  const {instructions,input}=request
  requireOk([instructions,input].every(t=>typeof t==='string'&&t.trim()),'INVALID_INPUT')
  const wire=saRequest(instructions,input)
  const body=JSON.stringify(wire)
  requireOk(Buffer.byteLength(body)<=96000,'INPUT_LIMIT')
  const timeout=12000, start=performance.now()
  const abort=AbortSignal.any([AbortSignal.timeout(timeout),...(signal?[signal]:[])])
  requireOk(!abort.aborted,'CANCELLED')
  await meter.reserve(key,'model')
  try {
    requireOk(!abort.aborted,'CANCELLED')
    const res=await fetcher('https://api.openai.com/v1/responses',{
      method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},redirect:'error',signal:abort,body})
    const data=await responseJson(res)
    const bill=billSA(data,key)
    await meter.settle(key,bill,receipt(data,key))
    requireOk(!abort.aborted&&performance.now()-start<timeout,'TIMEOUT')
    requireOk(bill.output>0,'LIMIT_MISMATCH')
    const raw=extract(data)
    return strictParse(raw)
  }catch(e){
    const reason=abort.aborted?(signal?.aborted?'CANCELLED':'TIMEOUT'):safeCode(e)
    await meter.fail(key,reason)
    throw new Error(reason)
  }
}

export function createStoryChannel({token,fetcher},meter){
  requireOk(meter.market==='sa'&&token,'CONFIG')
  return {market:'sa',live:true,meter,generate:(key,request,signal)=>generateOnce({key,request,token,signal,meter,fetcher})}
}
