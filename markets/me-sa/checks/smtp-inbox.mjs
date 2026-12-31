// A single process owns the loopback endpoint, short-lived certificate, mailbox and test password.
import {randomBytes,randomUUID} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {join} from 'node:path'
import {SMTPServer} from 'smtp-server'
import {simpleParser} from 'mailparser'
import {createLocalSubmission} from '../src/smtp-submission.mjs'

function certificate(host){
  try{
    const exe=process.platform==='win32'?join(process.env.ProgramFiles,'Git','usr','bin','openssl.exe'):'openssl'
    const pem=execFileSync(exe,['req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:prime256v1',
      '-nodes','-keyout','-','-out','-','-days','1','-subj','/CN='+host,'-addext','subjectAltName=DNS:'+host],
    {encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe'],timeout:10000})
    const key=pem.match(/-----BEGIN PRIVATE KEY-----[\s\S]*?-----END PRIVATE KEY-----/)[0]
    const cert=pem.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/)[0]
    return {key,cert}
  }catch{throw Error('TEST_CERTIFICATE_UNAVAILABLE')}
}
const reject=responseCode=>Object.assign(Error('Test refusal'),{responseCode})
const password=()=>randomBytes(32).toString('hex')
export async function startSMTPInbox({fault='none'}={}){
  const name='smtp.sa.example.invalid',sender='verify@sa.example.invalid'
  const {cert,key}=certificate(fault==='hostname'?'other.sa.example.invalid':name)
  const pass=password(),pending=new Map(),received=new Map(),letters=new Map()
  const stats={auth:0,rcpt:0,data:0,decoded:0,errors:0}
  const server=new SMTPServer({secure:true,key,cert,name,minVersion:'TLSv1.2',logger:false,
    authMethods:['PLAIN'],disableReverseLookup:true,hideSTARTTLS:true,size:16384,closeTimeout:1000,
    onAuth(auth,session,cb){
      stats.auth++
      if(!session.secure||auth.username!=='sa-lab'||auth.password!==pass)return cb(reject(535))
      cb(null,{user:'sa-lab'})
    },
    onMailFrom(address,session,cb){
      if(!session.secure||session.user!=='sa-lab'||address.address!==sender)return cb(reject(550))
      cb()
    },
    onRcptTo(address,session,cb){
      stats.rcpt++
      if(fault==='rcpt'||session.envelope.rcptTo.length||!/^guest[1-5]@example\.invalid$/.test(address.address))return cb(reject(550))
      cb()
    },
    onData(stream,session,cb){
      stats.data++
      const chunks=[]
      let size=0
      stream.on('data',chunk=>{size+=chunk.length;if(size<=16384)chunks.push(chunk)})
      stream.once('error',()=>{stats.errors++})
      stream.once('end',()=>{
        if(size>16384||stream.sizeExceeded)return cb(reject(552))
        simpleParser(Buffer.concat(chunks),{skipHtmlToText:true,skipTextToHtml:true}).then(mail=>{
          const job=pending.get(mail.messageId)
          if(!job||job.used)return cb(reject(554))
          job.used=true
          const {id,to,message}=job.envelope
          const text=mail.text?.replaceAll('\r\n','\n').trimEnd(),html=mail.html?.trimEnd()
          if(mail.from?.value.length!==1||mail.from.value[0].address!==sender||
            mail.to?.value.length!==1||mail.to.value[0].address!==to||session.envelope.rcptTo[0]?.address!==to||
            mail.cc||mail.bcc||mail.attachments.length||mail.subject!==message.subject||
            text!==message.text||html!==message.html)return cb(reject(554))
          stats.decoded++
          if(fault==='data')return cb(reject(451))
          if(fault==='lost'){job.late=cb;return}
          received.set(mail.messageId,{id,to,message:{subject:mail.subject,preview:message.preview,text,html},created:Date.now()})
          cb(null,'Accepted locally')
        },()=>cb(reject(554)))
      })
    }
  })
  await new Promise((resolve,rejectStart)=>{
    server.once('error',rejectStart)
    server.listen(0,'127.0.0.1',resolve)
  })
  server.on('error',()=>{stats.errors++})
  const submit=createLocalSubmission({port:server.server.address().port,ca:cert,pass:fault==='auth'?password():pass})
  return {
    async send(envelope,signal){
      const reference=randomUUID(),key='<'+reference+'@sa.example.invalid>'
      const job={envelope:structuredClone(envelope)}
      pending.set(key,job)
      try{
        let state=await submit(job.envelope,signal,reference)
        if(state==='ACCEPTED'){
          const letter=received.get(key)
          if(!letter||signal.aborted)state='UNKNOWN'
          else letters.set(letter.id,letter)
        }
        return {id:job.envelope.id,state}
      }finally{
        pending.delete(key)
        received.delete(key)
        job.late?.(null,'Late acceptance')
      }
    },
    take(id){
      const letter=letters.get(id)
      letters.delete(id)
      return letter
    },
    stats(){return {...stats}},
    async close(){
      await new Promise(resolve=>server.close(resolve))
      pending.clear()
      letters.clear()
      received.clear()
    }
  }
}
