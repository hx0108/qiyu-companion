// Local receiver for an explicitly bound site. No environment lookups or outbound requests.
import {createHash,randomBytes} from 'node:crypto'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {isUtf8} from 'node:buffer'
import {Webhook} from 'svix'
import {one,transaction} from './data.mjs'
import {invalidateMail} from './mail-attempts.mjs'
import {cohortMailbox} from './resend-mail.mjs'
import {productionMemberBinding} from './member-site.mjs'

const limit=65536
const fields=['svix-id','svix-timestamp','svix-signature']
const states=new Map(['BOUNCED','FAILED','COMPLAINED','SUPPRESSED','DELIVERED'].map(s=>['email.'+s.toLowerCase(),s]))
const digest=(kind,id)=>createHash('sha256').update('me-sa:resend:'+kind+':'+id).digest('hex')
function messageKey(id){
  if(typeof id!=='string'||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id))throw Error('EVENT')
  return digest('message',id.toLowerCase())
}
function verifier(secret){
  if(typeof secret!=='string'||!/^whsec_[a-zA-Z0-9+/]{32,128}={0,2}$/.test(secret))throw Error('CONFIG')
  return new Webhook(secret)
}
export function verifyResendEvent(secret,raw,headers){
  const webhook=verifier(secret)
  if(!Buffer.isBuffer(raw)||!raw.length||raw.length>limit||!isUtf8(raw))throw Error('BODY')
  if(fields.some(name=>typeof headers?.[name]!=='string'||!headers[name])||
    !/^\d{10}$/.test(headers['svix-timestamp'])||!/^msg_[a-zA-Z0-9_-]{1,128}$/.test(headers['svix-id']))throw Error('SIGNATURE')
  // Only these three canonical headers participate. Never trust aliases from an HTTP client.
  const text=raw.toString('utf8')
  try{webhook.verify(text,Object.fromEntries(fields.map(k=>[k,headers[k]])))}
  catch{throw Error('SIGNATURE')}
  // svix 2.11 verifies the original bytes and returns void. Parse only after it succeeds.
  let payload
  try{payload=JSON.parse(text)}catch{throw Error('EVENT')}
  const state=states.get(payload?.type),data=payload?.data,tag=data?.tags?.sa_delivery
  if(!state||!['Qiyu <verify@auth.me.qualisense.top>','verify@auth.me.qualisense.top'].includes(data?.from)||
    typeof tag!=='string'||!/^[a-f0-9]{48}$/.test(tag))return null
  return {state,tagKey:digest('tag',tag),messageKey:messageKey(data.email_id)}
}

// Reserve an opaque tag before the provider call, so failures racing its HTTP receipt also win.
// Both the receipt and the event must agree on the same provider id. No stored recipient or payload.
function correlation(db){
  return Object.freeze({
    async prepare(id){
      const value=randomBytes(24).toString('hex')
      const result=await db.query("update sa.mail_attempts set delivery_tag=$2 where id=$1 and outcome='PENDING' and delivery_tag is null",[id,digest('tag',value)])
      if(result.rowCount!==1)throw Error('DELIVERY_BINDING')
      return [{name:'sa_delivery',value}]
    },
    async bind(id,receipt){
      const result=await db.query("update sa.mail_attempts set delivery_message=$2 where id=$1 and outcome='PENDING' and delivery_tag is not null and (delivery_message is null or delivery_message=$2)",[id,messageKey(receipt)])
      return result.rowCount===1
    }
  })
}

async function settle(db,event){
  return transaction(db,null,async c=>{
    const row=await one(c,"select id,delivery_state,delivery_message from sa.mail_attempts where delivery_tag=$1 and outcome in ('PENDING','ACCEPTED') for update",[event.tagKey])
    if(!row||row.delivery_state===event.state||row.delivery_message&&row.delivery_message!==event.messageKey)return
    await c.query('update sa.mail_attempts set delivery_state=$2,delivery_message=$3 where id=$1',[row.id,event.state,event.messageKey])
    if(event.state!=='DELIVERED')await invalidateMail(c,row.id)
  })
}

// Not mounted on the user-facing server. The login browser cannot subscribe, read events or send mail here.
export async function startResendFeedback(db,secret){
  verifier(secret)
  const site=productionMemberBinding(db)
  const ready=site?await one(db,`select current_database()='qiyu_sa_member' and current_user='sa_identity'
    and current_user=session_user and market='SA' and stage='PRODUCTION' and revision=2 and realm_id=$1
    and has_column_privilege(current_user,'sa.mail_attempts','delivery_tag','UPDATE')
    and has_column_privilege(current_user,'sa.mail_attempts','delivery_message','UPDATE')
    and has_column_privilege(current_user,'sa.mail_attempts','delivery_state','UPDATE')
    and exists(select from pg_constraint where conrelid='sa.mail_attempts'::regclass and conname='delivery_bound'
      and convalidated) as ok from sa.realm`,[site.realm]):
    await one(db,"select current_database()='qiyu_sa_lab' and current_user='sa_identity' and market='SA' and stage='SYNTHETIC' and has_column_privilege(current_user,'sa.mail_attempts','delivery_tag','UPDATE') as ok from sa.realm")
  if(ready?.ok!==true)throw Error('FEEDBACK_SITE')
  let host
  const server=createServer({maxHeaderSize:8192,requestTimeout:5000,headersTimeout:5000},async(req,res)=>{
    const end=status=>{res.writeHead(status,{'Cache-Control':'no-store',Connection:'close'});res.end()}
    const h=req.headers
    if(h.host!==host||req.url!=='/resend/events'||req.method!=='POST')return end(404)
    if(h.origin||h.cookie||h.authorization||h['sec-fetch-site'])return end(403)
    if(h['content-encoding']||!/^application\/json(?:;\s*charset=utf-8)?$/i.test(h['content-type']??''))return end(415)
    if(Number(h['content-length'])>limit)return end(413)
    if(fields.some(name=>req.headersDistinct[name]?.length!==1))return end(403)
    let event
    try{
      const chunks=[]
      let size=0
      for await(const chunk of req){
        size+=chunk.length
        if(size>limit)return end(413)
        chunks.push(chunk)
      }
      event=verifyResendEvent(secret,Buffer.concat(chunks),h)
    }catch(error){return end(error.message==='SIGNATURE'?403:400)}
    try{
      if(event)await settle(db,event)
      end(204)
    }catch{
      // Acknowledge only committed results. Keep provider diagnostics out of responses and logs.
      end(503)
    }
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  host='127.0.0.1:'+server.address().port
  const feedback=correlation(db)
  return {url:'http://'+host+'/resend/events',feedback,...(site?{}:{mailbox:post=>cohortMailbox(db,feedback,post)}),
    close:()=>new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()))}
}
