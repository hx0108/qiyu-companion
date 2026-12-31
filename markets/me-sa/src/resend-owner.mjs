// Owner-only acceptance. The real recipient never enters the synthetic account store.
// Only the opt-in terminal launcher provides a network transport and the grant location.
import {open} from 'node:fs/promises'
import {randomBytes} from 'node:crypto'
import {resendEndpoint as endpoint,submitResend,validEnvelope} from './resend-mail.mjs'

const trials=new WeakSet()
const internal='guest1@example.invalid'
const grant='qiyu-sa-owner-login-20261227-01'
export const isOwnerTrial=value=>trials.has(value)

export function ownerAddress(value){
  if(typeof value!=='string'||value.length>254||!(/^[a-z0-9._+-]{1,64}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(value))||
    value.startsWith('.')||value.includes('..')||value.includes('.@')||/\.(invalid|test|localhost|local)$/i.test(value))throw Error('OWNER_ADDRESS')
  return value.toLowerCase()
}

// Reserve before I/O. A crash, provider rejection or ambiguous result cannot restore the budget.
export async function claimGrant(path){
  let file
  try{file=await open(path,'wx',0o600)}
  catch(error){if(error.code==='EEXIST')return false;throw Error('OWNER_RESERVATION')}
  try{await file.sync()}finally{await file.close()}
  return true
}

export function resendPost(apiKey,transport=globalThis.fetch){
  if(typeof apiKey!=='string'||!/^re_[A-Za-z0-9_-]{12,200}$/.test(apiKey)||typeof transport!=='function')throw Error('OWNER_KEY')
  return (url,options)=>{
    if(url!==endpoint||options?.method!=='POST'||options.redirect!=='error'||!apiKey)throw Error('OWNER_TRANSPORT')
    const authorization='Bearer '+apiKey
    apiKey=null
    return transport(endpoint,{...options,headers:{...options.headers,Authorization:authorization}})
  }
}

export function ownerTrial({recipient,claim,post,feedback}){
  const address=ownerAddress(recipient)
  if(typeof claim!=='function'||typeof post!=='function')throw Error('OWNER_CONFIG')
  if(feedback!==undefined&&(typeof feedback?.prepare!=='function'||typeof feedback?.bind!=='function'))throw Error('OWNER_CONFIG')
  let spent=false
  const trial=Object.freeze({
    ticket:randomBytes(32).toString('hex'),
    alias(value){
      if(ownerAddress(value)!==address)throw Error('OWNER_ADDRESS')
      return internal
    },
    async mailbox(envelope,signal){
      if(!validEnvelope(envelope,internal))throw Error('OWNER_MESSAGE')
      const {id}=envelope
      const unknown={id,state:'UNKNOWN'},refused={id,state:'REJECTED'}
      if(!(signal instanceof AbortSignal)||signal.aborted)return unknown
      if(spent)return refused
      spent=true
      return submitResend(envelope,signal,{recipient,feedback,post,grant,claim})
    }
  })
  trials.add(trial)
  return trial
}
