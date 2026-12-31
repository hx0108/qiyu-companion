// Shared request and receipt protocol. No credentials, network client or recipient lookup here.
import {isDeepStrictEqual} from 'node:util'
import {verificationEmail} from './verification-mail.mjs'
import {idValid} from './content.mjs'

export const resendEndpoint='https://api.resend.com/emails'
const sites=new WeakMap()
export function isCohortMailbox(send,db){
  if(!sites.has(send))return false
  if(sites.get(send)!==db)throw Error('MAIL_SITE')
  return true
}

export function validEnvelope(envelope,to){
  const {id,message}=envelope??{}
  const code=typeof message?.text==='string'&&message.text.match(/\u2066(\d{6})\u2069/)?.[1]
  const language=typeof message?.html==='string'&&message.html.includes('lang="ar-SA"')?'ar-SA':'en'
  return idValid(id)&&!!code&&isDeepStrictEqual(envelope,{id,to,message:verificationEmail(language,code)})
}

// Pure request serialization and receipt parsing shared by separate sending policies.
export function resendRequest({subject,text,html},recipient,tags,key,signal){
  return {method:'POST',redirect:'error',signal,
    headers:{'Content-Type':'application/json','Idempotency-Key':key},
    body:JSON.stringify({from:'Qiyu <verify@auth.me.qualisense.top>',to:[recipient],subject,text,html,tags})}
}

export async function resendReceipt(response){
  if(response.status!==200||response.redirected){
    await response.body?.cancel()
    return {state:response.status>=400&&response.status<500&&![408,409].includes(response.status)?'REJECTED':'UNKNOWN'}
  }
  const receipt=await response.json()
  if(typeof receipt?.id!=='string'||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(receipt.id))return {state:'UNKNOWN'}
  return {state:'ACCEPTED',receiptId:receipt.id}
}

// Only called after the caller has validated the exact template and recipient.
// The one-person trial also claims its single grant before any network activity.
export async function submitResend({id,message},signal,{recipient,feedback,post,grant,claim}){
  const unknown={id,state:'UNKNOWN'},refused={id,state:'REJECTED'}
  try{
    if(!grant&&!(typeof recipient==='string'&&/^guest[1-5]@example\.invalid$/.test(recipient)))return refused
    if(!(signal instanceof AbortSignal)||signal.aborted)return unknown
    const tags=feedback?await feedback.prepare(id):undefined
    if(signal.aborted)return unknown
    if(grant&&await claim()!==true)return refused
    if(signal.aborted)return unknown
    const options=resendRequest(message,recipient,tags,grant??'sa-verification-'+tags[0].value,signal)
    const receipt=await resendReceipt(await post(resendEndpoint,options))
    if(receipt.state==='REJECTED')return refused
    if(signal.aborted||receipt.state!=='ACCEPTED')return unknown
    if(feedback&&await feedback.bind(id,receipt.receiptId)!==true)return unknown
    return {id,state:'ACCEPTED'}
  }catch{
    // Do not forward diagnostics containing a recipient, code or credentials. Never retry an uncertain send.
    return unknown
  }
}

export function cohortMailbox(db,feedback,post){
  if(!db||typeof feedback?.prepare!=='function'||typeof feedback?.bind!=='function'||typeof post!=='function'||post===globalThis.fetch)
    throw Error('MAIL_CONFIG')
  const mailbox=async(envelope,signal)=>{
    const to=envelope?.to
    if(typeof to!=='string'||!/^guest[1-5]@example\.invalid$/.test(to)||!validEnvelope(envelope,to))throw Error('SYNTHETIC_ONLY')
    return submitResend(envelope,signal,{post,feedback,recipient:to})
  }
  sites.set(mailbox,db)
  return mailbox
}
