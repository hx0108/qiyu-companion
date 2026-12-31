// Disposable PG16 only. All configuration arrives over parent IPC. No CLI secrets,
// listener on a public interface, ambient database settings or outbound provider requests.
import pg from 'pg'
import {randomUUID} from 'node:crypto'
import {startMemberSite} from '../src/member-site.mjs'
import {resendEndpoint} from '../src/resend-mail.mjs'

if(!process.send||!process.connected)throw Error('TEST_PARENT_REQUIRED')
let site,starting=false,ending
const stores={}
async function shutdown(reason){
  if(ending)return ending
  ending=(async()=>{
    let failed=reason
    try{await site?.close()}catch{failed='DRAIN'}
    const closed=await Promise.allSettled(Object.values(stores).map(p=>p.end()))
    if(closed.some(x=>x.status==='rejected'))failed='POOL'
    process.exitCode=failed?1:0
    if(process.connected){
      process.send({type:'end',failed})
      process.disconnect()
    }
  })()
  return ending
}
process.on('disconnect',()=>{if(!ending)void shutdown('PARENT')})
process.once('message',async({database,settings})=>{
  try{
    if(starting||!Number.isSafeInteger(database.port)||database.port<1024||database.port>65535)throw Error()
    starting=true
    for(const role of ['app','identity','worker','ops']){
      const password=database.passwords[role]
      if(typeof password!=='string'||!password)throw Error()
      const pool=stores[role]=new pg.Pool({host:'127.0.0.1',port:database.port,database:'qiyu_sa_lab',
        user:'sa_'+role,password,ssl:false,max:role==='app'?5:2,connectionTimeoutMillis:3000,
        statement_timeout:6000,idle_in_transaction_session_timeout:5000,application_name:'me-sa-member-test'})
      pool.on('error',()=>void shutdown('DATABASE'))
    }
    const send=async(url,init)=>{
      const data=JSON.parse(init.body)
      if(url===resendEndpoint&&init.headers.Authorization==='Bearer '+settings.resendKey&&
        data.to.length===1&&/^member[0-9]@example\.org$/.test(data.to[0])){
        const id=randomUUID()
        process.send({type:'mail',event:{data,id}})
        return Response.json({id})
      }
      if(url!=='https://api.openai.com/v1/responses'||init.headers.Authorization!=='Bearer '+settings.modelKey||
        data.model!=='gpt-6-luna'||data.store!==false||init.body.includes('@example.org'))throw Error()
      // Return only synthetic context metadata, no message text or user identifiers.
      const prior=data.input[0].content
      const context=data.input.length===1?'none':prior==='ودي أسولف شوي.'?'ar':
        prior==='I only want to talk a little.'?'en':'unexpected'
      const match=data.instructions.match(/^Confirmed preferences: ([A-Z_=]+|none)\./m)?.[1]
      const preference=['none','REPLY_LENGTH=SHORT','REPLY_LENGTH=DETAILED'].includes(match)?match:'other'
      process.send({type:'generation',length:data.input.length,context,preference})
      const text=data.input.at(-1).content==='What are my preferences?'?
        (preference==='REPLY_LENGTH=SHORT'?'You prefer short replies.':
          preference==='REPLY_LENGTH=DETAILED'?'You prefer detailed replies.':'There is no confirmed preference for this chat.'):
        data.instructions.includes('Reply in Modern Standard Arabic')?'أنا هنا وأسمعك.':'I am here and listening.'
      return Response.json({id:'resp_'+randomUUID(),model:data.model,status:'completed',
        usage:{input_tokens:110,output_tokens:12,total_tokens:122,input_tokens_details:{cached_tokens:20,cache_write_tokens:10}},
        output:[{type:'message',role:'assistant',content:[{type:'output_text',text}]}]})
    }
    site=await startMemberSite({...settings,stores,send})
    if(!process.connected||ending){await site.close();return}
    process.once('message',message=>void shutdown(message==='stop'?null:'COMMAND'))
    process.send({type:'ready',port:site.port})
  }catch(error){
    const safe=['MEMBER_CONFIG','MEMBER_TLS','MEMBER_PORT_BUSY','MEMBER_START','MEMBER_DRAIN']
    await shutdown(safe.includes(error?.message)?error.message:'STARTUP')
  }
})
