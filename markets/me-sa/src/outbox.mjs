import {one} from './data.mjs'
import {idValid} from './content.mjs'
import {requireThat as check} from './identity.mjs'

const destinations=['QUEUE','OBJECT','EXPORT','PROVIDER','BACKUP']
const clock=now=>{
  const value=now()
  check(Number.isSafeInteger(value)&&value>=0,'CLOCK')
  return value
}

// There is no provider in the local runner. Only a bound synthetic adapter may exercise this path.
// One receipt is bound to one obligation, and never attests to external completion.
export async function runErasureCheck({worker,destination,adapter,now=Date.now}){
  check(destinations.includes(destination)&&adapter?.stage==='SYNTHETIC'&&
    typeof adapter.lookup==='function'&&typeof adapter.erase==='function','NO_ERASURE_ADAPTER')
  const start=clock(now)
  const job=await one(worker,'select * from sa.lease_erasure($1,$2)',[destination,start])
  if(!job)return null
  const {item,request_id:request,lease,lease_until,lookup_only}=job
  const binding=Object.freeze({item,request,destination})
  const remaining=()=>{
    const at=clock(now)
    check(at>=start&&at<Number(lease_until),'LEASE_LOST')
    return Number(lease_until)-at
  }
  const call=async method=>{
    const controller=new AbortController()
    const budget=Math.min(20000,remaining())
    let timer
    try{
      const timeout=new Promise(resolve=>{
        timer=setTimeout(()=>{resolve(null);controller.abort()},budget)
      })
      return await Promise.race([timeout,adapter[method](binding,controller.signal)])
    }catch{
      // Unknown delivery: only a receipt lookup can settle this attempt.
      return null
    }finally{clearTimeout(timer)}
  }
  const bound=r=>r?.item===item&&r.request===request&&r.destination===destination
  let r=await call('lookup')
  let sent=false
  if(bound(r)&&r.state==='MISSING'&&!lookup_only){
    sent=true
    r=await call('erase')
  }
  let outcome='REVIEW',proof=null
  if(!r||bound(r)&&r.state==='UNKNOWN')outcome='UNKNOWN'
  else if(bound(r)&&r.state==='CHECKED'&&idValid(r.receipt)){
    outcome='LAB_CHECKED'
    proof=r.receipt
  }else if(bound(r)&&r.state==='RETRYABLE'&&(sent||!lookup_only))outcome='RETRYABLE'
  else if(bound(r)&&lookup_only&&['MISSING','RETRYABLE'].includes(r.state))outcome='UNKNOWN'
  const finish=(state,evidence)=>one(worker,'select * from sa.settle_erasure($1,$2,$3,$4,$5)',
    [item,lease,state,evidence,clock(now)])
  let result
  try{result=await finish(outcome,proof)}
  catch(error){
    if(error.code!=='23505'||error.constraint!=='erase_outbox_proof_key')throw error
    result=await finish('REVIEW',null)
  }
  return {stage:result.stage,retryAt:result.retry_at===null?null:Number(result.retry_at),sent}
}

export async function progressFor(c,job){
  const {rows}=await c.query('select * from sa.erasure_summary($1)',[job])
  return summarizeTargets(rows)
}
export function summarizeTargets(rows){
  const stages=new Map(rows.map(r=>[r.destination,r.stage]))
  const summarize=keys=>{
    const values=keys.map(k=>stages.get(k))
    if(values.some(v=>!v))return 'UNVERIFIED'
    if(values.includes('REVIEW'))return 'REVIEW'
    if(values.includes('RECONCILE'))return 'RECONCILE'
    if(values.every(v=>v==='LAB_CHECKED'))return 'LAB_CHECKED'
    return 'UNVERIFIED'
  }
  return {downstream:summarize(destinations.filter(k=>k!=='BACKUP')),backup:summarize(['BACKUP'])}
}
