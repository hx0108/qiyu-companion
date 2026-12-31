// Explicit transport only. The invitation service supplies the recipient after authorization.
// No owner grant, API key access, default network or attachment to a public route.
import {isDeepStrictEqual} from 'node:util'
import {canonicalEmail} from './registered-identity.mjs'
import {resendEndpoint,resendRequest,resendReceipt,validEnvelope} from './resend-mail.mjs'

export function createRegisteredMailbox(config){
  const {feedback,post}=config??{}
  if(typeof post!=='function'||post===globalThis.fetch||typeof feedback?.prepare!=='function'||
    typeof feedback?.bind!=='function'||!isDeepStrictEqual(config,{feedback,post}))throw Error('MAIL_CONFIG')

  return async function send(envelope,signal){
    const {id,to}=envelope??{}
    const recipient=canonicalEmail(to)
    if(!validEnvelope(envelope,to))throw Error('INVALID')
    const message={...envelope.message},unknown={id,state:'UNKNOWN'}
    if(!(signal instanceof AbortSignal)||signal.aborted)return unknown
    try{
      // The database permits exactly one tag reservation for this pending attempt, across workers.
      const tags=await feedback.prepare(id),value=tags?.[0]?.value
      if(signal.aborted||typeof value!=='string'||!/^[0-9a-f]{48}$/.test(value)||
        !isDeepStrictEqual(tags,[{name:'sa_delivery',value}]))return unknown
      const request=resendRequest(message,recipient,tags,'sa-registered-'+value,signal)
      const receipt=await resendReceipt(await post(resendEndpoint,request))
      if(signal.aborted)return unknown
      if(receipt.state!=='ACCEPTED')return {id,state:receipt.state}
      if(await feedback.bind(id,receipt.receiptId)!==true||signal.aborted)return unknown
      return {id,state:'ACCEPTED'}
    }catch{
      // A lost receipt or a reservation conflict is not permission to retry or to expose diagnostics.
      return unknown
    }
  }
}
