// SMTP protocol integration for synthetic SA mail only. No environment or provider fallback.
import {connect} from 'node:tls'
import {isDeepStrictEqual} from 'node:util'
import SMTPConnection from 'nodemailer/lib/smtp-connection'
import MailComposer from 'nodemailer/lib/mail-composer'
import {idValid} from './content.mjs'
import {verificationEmail} from './verification-mail.mjs'

const sender='verify@sa.example.invalid',name='smtp.sa.example.invalid'
export async function composeSynthetic(envelope,reference){
  const {id,to,message}=envelope??{}
  const locale=typeof message?.html==='string'&&message.html.includes('lang="ar-SA"')?'ar-SA':'en'
  const code=typeof message?.text==='string'&&message.text.match(/\u2066(\d{6})\u2069/)?.[1]
  if(!idValid(id)||!idValid(reference)||id.toLowerCase()===reference.toLowerCase()||
    typeof to!=='string'||!/^guest[1-5]@example\.invalid$/.test(to)||!code||
    !isDeepStrictEqual(envelope,{id,to,message:verificationEmail(locale,code)}))throw Error('SYNTHETIC_ONLY')
  return new MailComposer({from:sender,to,subject:message.subject,text:message.text,html:message.html,
    messageId:'<'+reference+'@sa.example.invalid>',headers:{'Auto-Submitted':'auto-generated','Content-Language':locale},
    disableUrlAccess:true,disableFileAccess:true}).compile().build()
}

export function createLocalSubmission(profile){
  const {port,ca,pass}=profile??{}
  if(!Number.isInteger(port)||port<1024||port>65535||typeof ca!=='string'||!ca||
    typeof pass!=='string'||!/^[a-f0-9]{64}$/.test(pass)||!isDeepStrictEqual(profile,{port,ca,pass}))throw Error('LOCAL_ONLY')
  return async function submit(envelope,signal,reference){
    const to=envelope?.to
    const bytes=await composeSynthetic(envelope,reference)
    if(!(signal instanceof AbortSignal)||signal.aborted)return 'UNKNOWN'
    return new Promise(resolve=>{
      let done=false,socket,client
      function finish(state){
        if(done)return
        done=true
        clearTimeout(deadline)
        signal.removeEventListener('abort',unknown)
        socket?.destroy()
        client?.close()
        resolve(state)
      }
      const unknown=()=>finish('UNKNOWN')
      // A missing final reply is ambiguous even if the server already received DATA. Never retry.
      const failed=err=>finish(err?.responseCode>=400&&err.responseCode<600?'REJECTED':'UNKNOWN')
      const deadline=setTimeout(unknown,2500)
      signal.addEventListener('abort',unknown,{once:true})
      socket=connect({host:'127.0.0.1',port,servername:name,ca,rejectUnauthorized:true,minVersion:'TLSv1.2'})
      socket.on('error',unknown)
      socket.once('close',unknown)
      socket.once('secureConnect',()=>{
        if(done||!socket.authorized)return unknown()
        client=new SMTPConnection({host:name,port,name:'app.sa.example.invalid',connection:socket,secure:true,secured:true,
          logger:false,debug:false,socketCloseTimeout:0,greetingTimeout:2000,socketTimeout:2500})
        client.on('error',failed)
        client.on('end',unknown)
        client.connect(err=>{
          if(done||err||!client.allowsAuth)return failed(err)
          client.login({user:'sa-lab',pass,method:'PLAIN'},(error,ok)=>{
            if(done||error||!ok)return failed(error)
            client.send({from:sender,to:[to]},bytes,(failure,info)=>{
              if(failure)return failed(failure)
              const accepted=info?.accepted?.length===1&&info.accepted[0]===to&&
                info.rejected?.length===0&&/^250[ -]/.test(info.response)
              finish(accepted?'ACCEPTED':'UNKNOWN')
            })
          })
        })
      })
    })
  }
}
