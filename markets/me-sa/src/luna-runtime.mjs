// The application supplies a dedicated SA secret, durable ledger and trusted transport.
// No environment lookup, provider fallback or automatic retry.
import {createHash} from 'node:crypto'
import {isUtf8} from 'node:buffer'
import {setTimeout as wait} from 'node:timers/promises'
import {idValid} from './content.mjs'
import {createLunaChat,createMemberLunaChat} from './luna-chat.mjs'
import {cost} from './luna.mjs'

const endpoint='https://api.openai.com/v1/responses'
const receiptLimit=1048576
// Standard short context and default 30m cache writes only. Match the maximum
// accepted by cost() even if the entire input is billed as cache writes.
export const lunaReserveNanoUSD=99999*125+256*500
const requireValid=(ok,code='LUNA_UNCERTAIN')=>{if(!ok)throw Error(code)}

async function within(signals,deadline,work){
  const remaining=Math.floor(deadline-performance.now())
  requireValid(remaining>0)
  const controller=new AbortController()
  const signal=AbortSignal.any([...signals,controller.signal])
  requireValid(!signal.aborted)
  const expired=Promise.withResolvers()
  const abort=()=>expired.reject(Error('LUNA_UNCERTAIN'))
  signal.addEventListener('abort',abort,{once:true})
  const timer=setTimeout(()=>controller.abort(),remaining)
  try{
    const value=await Promise.race([expired.promise,work(signal)])
    requireValid(!signal.aborted&&performance.now()<deadline)
    return value
  }finally{
    clearTimeout(timer)
    signal.removeEventListener('abort',abort)
  }
}

async function readReceipt(response,signal){
  const type=response?.headers?.get('content-type')?.split(';')[0].trim().toLowerCase()
  if(response?.status!==200||response.redirected||response.url&&response.url!==endpoint||
    type!=='application/json'||Number(response.headers.get('content-length'))>receiptLimit){
    await response?.body?.cancel()
    throw Error('LUNA_UNCERTAIN')
  }
  const reader=response.body.getReader(),pieces=[]
  const cancel=()=>{void reader.cancel().catch(()=>{})}
  signal.addEventListener('abort',cancel,{once:true})
  let size=0
  try{
    while(true){
      const {done,value}=await reader.read()
      requireValid(!signal.aborted)
      if(done)break
      size+=value.byteLength
      if(size>receiptLimit){await reader.cancel();throw Error('LUNA_UNCERTAIN')}
      pieces.push(value)
    }
  }finally{
    signal.removeEventListener('abort',cancel)
    reader.releaseLock()
  }
  const bytes=Buffer.concat(pieces)
  requireValid(isUtf8(bytes))
  return JSON.parse(bytes.toString('utf8'))
}

export function receipt(data,attempt){
  requireValid(typeof data?.id==='string'&&/^resp_[a-zA-Z0-9_-]{1,200}$/.test(data.id)&&
    typeof data.model==='string'&&/^gpt-6-luna(?:-\d{4}-\d\d-\d\d)?$/.test(data.model)&&
    (data.service_tier===undefined||data.service_tier==='default'))
  const u=data.usage,nanoUSD=cost(u)
  const inputTokens=u.input_tokens,outputTokens=u.output_tokens
  const details=u.input_tokens_details
  const cachedTokens=details?.cached_tokens??0,writeTokens=details?.cache_write_tokens??0
  const ttl=details?.cache_write_tokens_details
  requireValid(inputTokens>0&&outputTokens>0&&nanoUSD<=lunaReserveNanoUSD&&
    (u.total_tokens===undefined||u.total_tokens===inputTokens+outputTokens)&&
    u.cache_write_tokens===undefined&&details?.cache_creation_tokens===undefined&&
    (ttl==null||ttl.ttl_12h_tokens===0&&ttl.ttl_30m_tokens===writeTokens))
  const receiptHash=createHash('sha256').update('me-sa:luna:'+data.id).digest('hex')
  return {attempt,receiptHash,inputTokens,outputTokens,cachedTokens,writeTokens,nanoUSD}
}

export function createMemberLunaRuntime(options={}){
  requireValid(options&&Object.getPrototypeOf(options)===Object.prototype&&
    Reflect.ownKeys(options).every(key=>['config','ledger','transport','timeoutMs'].includes(key)),'LUNA_CONFIG')
  return responseRuntime(options,submit=>createMemberLunaChat({submit}))
}

// Existing reviewed regression runs must still supply the independent review function.
export function createLunaRuntime({review,...options}={}){
  requireValid(typeof review==='function','LUNA_CONFIG')
  return responseRuntime(options,submit=>createLunaChat({review,submit}))
}

function responseRuntime({config,ledger,transport,timeoutMs=12000},createAdapter){
  const key=config?.QIYU_ME_SA_OPENAI_API_KEY
  requireValid(config&&Object.getPrototypeOf(config)===Object.prototype&&Object.keys(config).length===1&&
    Object.hasOwn(config,'QIYU_ME_SA_OPENAI_API_KEY')&&typeof key==='string'&&/^sk-[A-Za-z0-9_-]{24,240}$/.test(key)&&
    typeof transport==='function'&&Number.isSafeInteger(timeoutMs)&&timeoutMs>0&&timeoutMs<=30000&&
    ['available','reserve','settle'].every(name=>typeof ledger?.[name]==='function'),'LUNA_CONFIG')
  return Object.freeze({
    async prepare(payload,{signal,started}){
      const deadline=performance.now()+timeoutMs
      let attempt,access,execute
      const adapter=createAdapter(async(request,{signal:delivery})=>{
        const body=JSON.stringify(request)
        // Leave room for protocol framing. Never send identifiers, the attempt, or reviewer proofs.
        if(Buffer.byteLength(body)>96000||delivery.aborted)return {}
        if(await ledger.reserve(attempt,access)!==true)return {}
        requireValid(!delivery.aborted)
        const response=await transport(endpoint,{method:'POST',redirect:'error',signal:delivery,
          headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body})
        requireValid(!delivery.aborted)
        const data=await readReceipt(response,delivery)
        // A later rejection of the answer does not erase supplier usage.
        requireValid(await ledger.settle(receipt(data,attempt))===true)
        requireValid(!delivery.aborted)
        return data
      })
      try{
        execute=await within([signal],deadline,async local=>{
          const ready=await adapter.prepare(payload,{signal:local})
          return ready&&!local.aborted&&await ledger.available({started,signal:local})===true?ready:null
        })
      }catch{return null}
      if(!execute)return null
      return async({attempt:id,access:binding,signal:delivery,recordUsage})=>{
        requireValid(!attempt,'SPENT')
        requireValid(idValid(id),'LUNA_ATTEMPT')
        attempt=id
        access=binding
        try{
          return await within([signal,delivery],deadline,local=>execute({signal:local,recordUsage}))
        }catch{
          // A failed/uncertain call leaves its charge held. No exception body, bearer or prompt escapes.
          throw Error('LUNA_UNCERTAIN')
        }
      }
    }
  })
}

// The admin installs luna-runtime.sql separately. Worker access cannot change the limit.
export function createLunaLedger(worker){
  requireValid(typeof worker?.query==='function','LUNA_LEDGER')
  const call=async(sql,args=[])=>{
    const {rows}=await worker.query(sql,args)
    return rows.length===1&&rows[0].ok===true
  }
  return Object.freeze({
    async available({started,signal}={}){
      if(started===undefined)return call('select sa_luna.available() as ok')
      if(!Number.isSafeInteger(started)||started<=0||signal?.aborted)return false
      // The turn's journal uses the application clock. Sample PG in the existing
      // read, then release the pool connection before any short cancellable wait.
      // reserve() still verifies time, quota, epoch and session exactly once.
      const {rows}=await worker.query('select sa_luna.available() as ok, floor(extract(epoch from clock_timestamp())*1000)::bigint as stamp')
      const stamp=Number(rows[0]?.stamp)
      if(rows.length!==1||rows[0].ok!==true||!Number.isSafeInteger(stamp)||stamp<=0)return false
      const lead=started-stamp
      if(lead>1000)return false
      if(lead>0)await wait(lead,undefined,{signal})
      return !signal?.aborted
    },
    reserve:(attempt,access)=>call('select sa_luna.reserve($1,$2,$3) as ok',
      [attempt,access?.session??null,access?.display??null]),
    settle:bill=>call('select sa_luna.settle($1,$2,$3,$4,$5,$6,$7) as ok',
      [bill.attempt,bill.receiptHash,bill.inputTokens,bill.outputTokens,bill.cachedTokens,bill.writeTokens,bill.nanoUSD])
  })
}
