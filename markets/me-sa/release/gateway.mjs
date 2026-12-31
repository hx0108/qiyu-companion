// Isolated pre-release bootstrap. No business routes, proxying, user sessions or external model traffic.
import {createServer} from 'node:http'
import {get,Agent} from 'node:https'
import {randomUUID} from 'node:crypto'
import {insist,verifyPeriod,readRegular} from './manifest.mjs'

const probeSql=String.raw`
select b.market, b.environment,b.realm_id,b.revision,b.manifest_hash,b.enabled,
  floor(extract(epoch from clock_timestamp())*1000)::bigint as clock,
  current_user='sa_stage_probe' and current_user=session_user and
  current_database()='qiyu_sa_stage' and current_setting('transaction_read_only')='on' and
  current_setting('server_version_num')::int between 160000 and 169999 and
  not (r.rolsuper or r.rolcreatedb or r.rolcreaterole or r.rolreplication or r.rolbypassrls or r.rolinherit) and
  not exists (select from pg_auth_members where member=r.oid) and
  not has_table_privilege(current_user,'sa_release.boundary','UPDATE,DELETE,INSERT,TRUNCATE,TRIGGER,REFERENCES') and
  not has_any_column_privilege(current_user,'sa_release.boundary','UPDATE,INSERT,REFERENCES') and
  not has_database_privilege(current_user,current_database(),'CREATE,TEMP') and
  not has_schema_privilege(current_user,'sa_release','CREATE') and
  not exists(select from pg_database where not datistemplate and datname not in (current_database(),'postgres')) and
  shobj_description(d.oid,'pg_database')='qiyu:SA:STAGING:'||b.realm_id::text and
  exists(select from pg_stat_ssl where pid=pg_backend_pid() and ssl) as isolated
from sa_release.boundary b join pg_roles r on r.rolname=current_user
join pg_database d on d.datname=current_database()`

export const marker=(b,stamp)=>JSON.stringify({market:'SA',environment:'STAGING',realm:b.realm,
  project:b.project,bucket:b.bucket,manifestHash:stamp})+'\n'
function checkAsset(b,agent,stamp){
  const expected=Buffer.from(marker(b,stamp)),host='assets.'+b.domain
  return new Promise((resolve,reject)=>{
    const fail=()=>reject(Error('ASSET'))
    const req=get({host:'127.0.0.1',port:b.assetPort,servername:host,headers:{host,'cache-control':'no-cache'},
      path:'/.well-known/qiyu-sa/'+stamp+'.json',agent,signal:AbortSignal.timeout(2500)},res=>{
      const parts=[]
      let size=0
      if(res.statusCode!==200){res.destroy();return fail()}
      res.on('error',fail)
      res.on('data',chunk=>{
        size+=chunk.length
        if(size>expected.length){res.destroy();return fail()}
        parts.push(chunk)
      })
      res.on('end',()=>res.complete&&expected.equals(Buffer.concat(parts))?resolve():fail())
    })
    req.on('error',fail)
  })
}
export async function openGateway({binding:b,manifest:m,stamp,assetCA,dbCA,password}){
  verifyPeriod(m,Date.now())
  const preview=new Map()
  for(const [file,mime] of [['index.html','text/html; charset=utf-8'],['app.mjs','text/javascript; charset=utf-8'],
    ['style.css','text/css; charset=utf-8'],['samarna.png','image/png'],['oasis.webp','image/webp'],['scenes.webp','image/webp']]){
    preview.set(file==='index.html'?'/':'/'+file,{mime,body:await readRegular(new URL('./preview/'+file,import.meta.url),1024*1024)})
  }
  const {default:pg}=await import('pg')
  const pool=new pg.Pool({database:'qiyu_sa_stage',user:'sa_stage_probe',password,
    host:'127.0.0.1',port:b.dbPort,ssl:{ca:dbCA,servername:'db.'+b.domain,rejectUnauthorized:true,minVersion:'TLSv1.2'},
    application_name:'sa_stage_boundary',connectionTimeoutMillis:2500,max:2,idleTimeoutMillis:10000,
    query_timeout:2500,statement_timeout:2000,options:'-c search_path=pg_catalog -c default_transaction_read_only=on'})
  pool.on('error',()=>console.error('STAGE_DB_UNAVAILABLE'))
  const agent=new Agent({keepAlive:true,maxSockets:2,ca:assetCA,rejectUnauthorized:true,minVersion:'TLSv1.2'})
  let checking,closed=false
  async function probe(){
    verifyPeriod(m,Date.now())
    if(!checking)checking=(async()=>{
      await checkAsset(b,agent,stamp)
      const {rows}=await pool.query(probeSql)
      const row=rows[0]
      insist(rows.length===1&&row.isolated===true&&row.enabled===true&&row.market==='SA'&&
        row.environment==='STAGING'&&row.realm_id===b.realm&&row.revision===m.schemaVersion&&
        row.manifest_hash===stamp,'DATABASE')
      verifyPeriod(m,Number(row.clock))
    })().finally(()=>{checking=undefined})
    await checking
    verifyPeriod(m,Date.now())
    insist(!closed,'STOPPED')
  }
  const server=createServer({requestTimeout:5000,headersTimeout:4000,keepAliveTimeout:2000,maxHeaderSize:8192},async(req,res)=>{
    const id=randomUUID()
    const send=(status,value)=>{
      if(res.destroyed)return
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',
        'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
        'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin',
        'Permissions-Policy':'camera=(), microphone=(), geolocation=()'})
      res.end(JSON.stringify({request_id:id,...value}))
    }
    const error=(status,code,recovery='NONE')=>send(status,{code,recovery,message_key:'gateway.'+code.toLowerCase()})
    const h=req.headers
    if(req.headersDistinct.host?.length!==1||h.host!==b.domain||
        (h.origin!==undefined&&(req.headersDistinct.origin.length!==1||h.origin!==b.issuer))||
        (h['sec-fetch-site']&&!['same-origin','none'].includes(h['sec-fetch-site']))||
        Object.keys(h).some(k=>/^(?:x-|authorization$|proxy-authorization$|cookie$|forwarded$|transfer-encoding$|upgrade$)/.test(k))||
        (h['content-length']!==undefined&&h['content-length']!=='0'))return error(403,'DENIED')
    if(req.method!=='GET')return error(405,'METHOD')
    if(req.url==='/health/live')return send(200,{status:'LIVE'})
    const item=preview.get(req.url)
    if(!item&&!['/health/ready','/me/v1/bootstrap'].includes(req.url))return error(404,'NOT_FOUND')
    try{await probe()}catch{return error(503,'UNAVAILABLE','RETRY_LATER')}
    if(item){
      res.writeHead(200,{'Content-Type':item.mime,'Cache-Control':'no-store',
        'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
        'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Cross-Origin-Resource-Policy':'same-origin',
        'Permissions-Policy':'camera=(), microphone=(), geolocation=()'})
      return res.end(item.body)
    }
    if(req.url==='/health/ready')return send(200,{status:'STAGING_RESTRICTED',external:false})
    return send(200,{market:'SA',environment:'STAGING',locales:['ar-SA','en'],timeZone:'Asia/Riyadh',
      policy_version:m.policyVersion,service_time:new Date().toISOString(),rights:null,
      capabilities:{preview:true,registration:false,chat:false,memory:false,voice:false,payment:false}})
  })
  async function close(){
    closed=true
    if(server.listening)await new Promise(resolve=>{
      server.close(resolve)
      server.closeAllConnections()
    })
    agent.destroy()
    await pool.end()
  }
  try{
    await probe()
    await new Promise((resolve,reject)=>server.once('error',reject).listen(b.listenPort,'127.0.0.1',resolve))
    return {close}
  }catch(error){await close();throw error}
}
