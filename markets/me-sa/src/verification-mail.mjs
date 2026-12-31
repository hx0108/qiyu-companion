import {isIP} from 'node:net'
import {idValid} from './content.mjs'

// The caller supplies the connected peer, never a forwarded header.
export function networkSource(peer){
  if(typeof peer!=='string'||peer.includes('%')||!isIP(peer))throw Error('INVALID')
  if(isIP(peer)===4)return peer
  const address=new URL('http://['+peer+']/').hostname.slice(1,-1)
  const mapped=address.match(/^::ffff:([a-f0-9]{1,4}):([a-f0-9]{1,4})$/)
  return mapped?mapped.slice(1).flatMap(word=>{
    const n=parseInt(word,16)
    return [n>>8,n&255]
  }).join('.'):address
}

// Unapproved test copy. No user-controlled content other than an ASCII six-digit code.
export function verificationEmail(locale,code){
  if(!['ar-SA','en'].includes(locale)||typeof code!=='string'||!/^\d{6}$/.test(code))throw Error('INVALID')
  const ar=locale==='ar-SA'
  const subject=ar?'رمز التحقق من قِيو':'Your Qiyu verification code'
  const preview=ar?'استخدم هذا الرمز فقط إذا طلبته بنفسك.':'Use this code only if you requested it.'
  const expiry=ar?'الرمز صالح لمدة 10 دقائق. لا تشاركه مع أحد.':'The code expires in 10 minutes. Do not share it with anyone.'
  const ignore=ar?'إذا لم تطلب الرمز، فتجاهل هذه الرسالة.':'If you did not request a code, ignore this email.'
  return {subject,preview,text:[preview,expiry,ignore,'\u2066'+code+'\u2069'].join('\n\n'),
    html:'<!doctype html><html lang="'+locale+'" dir="'+(ar?'rtl':'ltr')+'"><body><p>'+preview+'</p><p>'+expiry+
      '</p><p>'+ignore+'</p><p><strong><bdi dir="ltr">'+code+'</bdi></strong></p></body></html>'}
}

// ACCEPTED means the local mail relay accepted this exact request. It does not prove delivery.
export async function deliverVerification({id,to,locale,code},send,timeout=2500){
  if(typeof to!=='string'||!(/^[a-z0-9._+-]{1,60}@example\.invalid$/).test(to))throw Error('SYNTHETIC_ONLY')
  return submitVerification({id,to,locale,code},send,timeout)
}

// Identity policies validate and bind their own address space before entering this transport protocol.
export async function submitVerification({id,to,locale,code},send,timeout=2500){
  if(!idValid(id)||typeof send!=='function'||!Number.isSafeInteger(timeout)||timeout<1||timeout>5000)throw Error('INVALID')
  const envelope={id,to,message:verificationEmail(locale,code)}
  const controller=new AbortController()
  let timer
  try{
    const expired=new Promise(resolve=>{
      timer=setTimeout(()=>{resolve(null);controller.abort()},timeout)
    })
    const reply=await Promise.race([send(envelope,controller.signal),expired])
    return reply&&Object.getPrototypeOf(reply)===Object.prototype&&Object.keys(reply).length===2&&
      reply.id===id&&['ACCEPTED','REJECTED','BOUNCED'].includes(reply.state)?reply.state:'UNKNOWN'
  }catch{
    // Never propagate response text, the recipient or the code to request logs.
    return 'UNKNOWN'
  }finally{clearTimeout(timer)}
}
