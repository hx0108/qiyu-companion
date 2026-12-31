// Exercise the unmodified mounted site on the very same disposable cluster
// first opened by the new operator command. No providers or real credentials.
import {readFile} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {request as https} from 'node:https'
import {verifyLinuxMember} from './member-linux-flow.mjs'
import {startProductionMemberSite} from '/opt/qiyu-sa-member/src/member-site.mjs'
import {decodeMemberSecrets} from '/opt/qiyu-sa-member/release/member-start.mjs'
import {sha} from '/opt/qiyu-sa-member/release/manifest.mjs'
import {saApplicationHost as host} from '/opt/qiyu-sa-member/src/site-host.mjs'

const check=ok=>{if(!ok)throw Error('JOURNEY_REFUSED')}
export async function exerciseOpening(pg,restart){
  const options={host:'/run/qiyu-sa-member-pg',port:5432,ssl:false,database:'qiyu_sa_member',
    connectionTimeoutMillis:5000,statement_timeout:10000}
  const admin=new pg.Client({...options,user:'postgres',password:()=>{throw Error('REFUSED')},
    options:'-c search_path=pg_catalog -c default_transaction_read_only=on'})
  const inbox=[],latencies=[]
  let close,models=0
  try{
    await admin.connect()
    const binding=JSON.parse(await readFile('/fixtures/trust/binding.json'))
    check(binding.project==='sa-prod-fixture'&&binding.ingress.addresses.join(',')==='127.0.0.1')
    const releaseDigest=sha(await readFile('/fixtures/trust/manifest.json'))
    const {rows}=await admin.query('select count(*)=1 as ok from sa.member_release where digest=$1 and realm_id=$2',
      [releaseDigest,binding.realm])
    check(rows[0].ok)
    if(restart){
      const result=await admin.query(String.raw`select (select count(*)=1 from sa.members)
        and (select count(*)=1 from sa.accounts where age='DECLARED' and consent)
        and (select count(*)=1 from sa.turns where state='COMMITTED')
        and (select count(*)=1 from sa.ops_audit where event='MEMBER_OPEN')
        and (select count(*)=1 from sa_luna.charges where receipt_hash is not null)
        and (select count(*)=5 and count(*) filter(where claimed)=1 from sa.invites)
        and not exists(select from sa.sessions where not revoked) as ok`)
      check(result.rows[0].ok)
      console.log('MEMBER_JOURNEY_PERSISTED')
      return
    }
    const cert=await readFile('/fixtures/trust/chain.pem')
    const send=async(url,init)=>{
      const data=JSON.parse(init.body)
      if(url==='https://api.resend.com/emails'){
        check(!inbox.length&&data.to?.length===1&&data.to[0]==='member1@example.org')
        const id=randomUUID()
        inbox.push({id,data})
        return Response.json({id})
      }
      check(url==='https://api.openai.com/v1/responses'&&data.model==='gpt-6-luna'&&!init.body.includes('@example.org')&&
        data.store===false&&++models===1)
      return Response.json({id:'resp_'+randomUUID(),model:data.model,status:'completed',
        usage:{input_tokens:110,output_tokens:12,total_tokens:122,input_tokens_details:{cached_tokens:20,cache_write_tokens:10}},
        output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'أنا هنا وأسمعك.'}]}]})
    }
    async function start(allowStub){
      check(!close)
      const raw=await readFile('/fixtures/private/member.json'),key=await readFile('/fixtures/private/tls.key')
      const {passwords,...settings}=decodeMemberSecrets(raw)
      raw.fill(0)
      const stores=Object.fromEntries(Object.entries(passwords).map(([name,password])=>[
        name,new pg.Pool({...options,user:'sa_'+name,password,max:2})]))
      let service
      close=async()=>{
        try{await service?.close()}finally{
          await Promise.all(Object.values(stores).map(p=>p.end()))
          key.fill(0);settings.identitySecret.fill(0);settings.webSecret.fill(0)
        }
      }
      service=await startProductionMemberSite({...settings,stores,realm:binding.realm,cert,key,port:17446,
        releaseDigest,send:allowStub?send:async()=>{throw Error('NO_OUTBOUND')}})
    }
    async function stop(){check(close);await close();close=null}
    const request=async(path,{method,headers,body})=>{
      const start=performance.now()
      const response=await new Promise((resolve,reject)=>{
        const req=https({host:'127.0.0.1',port:17446,path,method,headers:{host,...headers},agent:false,servername:host,
          ca:cert,rejectUnauthorized:true,signal:AbortSignal.timeout(15000)},reply=>{
          const parts=[],valid=reply.socket.authorized
          reply.on('error',reject).on('data',part=>parts.push(part)).on('end',()=>{
            if(valid)resolve({headers:reply.headers,status:reply.statusCode,body:Buffer.concat(parts)})
            else reject(Error('TLS'))
          })
        })
        req.on('error',reject);req.end(body)
      })
      latencies.push(performance.now()-start)
      return response
    }
    const startService=()=>start(false)
    await startService()
    const flow=await verifyLinuxMember({request,admin,inbox,startFixture:()=>start(true),stopFixture:stop,
      startService,stopService:stop})
    check(flow.logout&&flow.oldSessionRejected&&inbox.length===1&&models===1&&latencies.length===18)
    latencies.sort((a,b)=>a-b)
    console.log('MEMBER_JOURNEY_OK '+[latencies.length,Math.round(latencies[Math.ceil(latencies.length*.95)-1]),
      Math.round(latencies.at(-1)),latencies.filter(t=>t>1000).length].join(' '))
  }finally{
    try{await close?.()}finally{await admin.end()}
  }
}
