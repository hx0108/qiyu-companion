// Isolated local member harness. No production DSN, credentials, mail transport or external listeners.
import {createServer,request} from 'node:http'
import {randomBytes,randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {pathToFileURL} from 'node:url'
import {DatabaseSync} from 'node:sqlite'
import {createSaudiIngress} from '../src/sa-ingress.mjs'
import {saApplicationHost as host} from '../src/site-host.mjs'
import {notices} from '../src/consent.mjs'
import {storyAsset,storyRoutes} from '../src/story/routes.mjs'
import {createStories,emptyProfile,entitlements} from '../src/story/service.mjs'

const local='127.0.0.1'
const rand=()=>randomBytes(32).toString('base64url')
const routes=['GET /','GET /member.css','GET /member.mjs','GET /samarna.png','GET /scenes.webp','GET /oasis.webp',
  'GET /welcome-scenes.webp','GET /welcome-oasis.webp',...storyRoutes,
  ...['GET /bootstrap','GET /state','GET /entitlements','POST /auth/email-challenges','POST /auth/email-sessions',
    'POST /auth/logout','POST /auth/refresh','POST /auth/reauth','POST /privacy/lock','POST /privacy/unlock',
    'GET /deletion-jobs/:id','POST /interaction-activity/heartbeat','POST /interaction-activity/reminders/ack',
    'POST /complaints','POST /age/appeals']
    .map(r=>r.replace(' /',' /me/v1/'))]
const permitted=new Map(['story','leen','sama','nada'].map(name=>[name+'@example.test',name==='story'?'nada':name]))
const ok=(body,status=200,session)=>({body,status,session})
const deny=()=>ok({code:'AUTH'},401)
const mockChannel={market:'sa',live:false,async generate(_id,req){return req.example}}
export async function startStoryLocal({channel=mockChannel,port=41866,dbPath=':memory:',now=Date.now}={}){
  const db=new DatabaseSync(dbPath)
  db.exec('pragma secure_delete=ON; create table if not exists sa_b2 (owner text primary key, profile text not null)')
  const sessions=new Map(),challenges=new Map(),csrf=rand()
  const proxySecret=randomBytes(32)
  const read=owner=>JSON.parse(db.prepare('select profile from sa_b2 where owner=?').get(owner)?.profile??'null')??emptyProfile()
  // Each operation is serialized. While a model runs there is no open transaction.
  let queue=Promise.resolve()
  const transact=(token,work)=>{
    const op=queue.then(async()=>{
      const member=sessions.get(token)
      if(!member||member.locked||member.until<=now())throw Error('AUTH')
      db.exec('BEGIN IMMEDIATE')
      try{
        const data=read(member.owner)
        const result=await work(data,{...member,eligible:true,personaVersion:1,privateUsage:{rounds:0,tokens:0},epoch:1})
        db.prepare('insert into sa_b2 values(?,?) on conflict(owner) do update set profile=excluded.profile').run(member.owner,JSON.stringify(data))
        db.exec('COMMIT')
        return result
      }catch(error){db.exec('ROLLBACK');throw error}
    })
    queue=op.then(()=>undefined,()=>undefined)
    return op
  }
  const stories=createStories({channel,transact,now})
  async function handle(input){
    const {path:full,session,csrf:supplied,display,method,body}=input
    if(!full.startsWith('/me/v1/'))return ok(await storyAsset(full==='/'?'member.html':full.slice(1)))
    const path=full.slice(6)
    const m=sessions.get(session)
    const bound=m&&display===m.display&&m.until>now()
    if(path==='/bootstrap')return ok({market:'SA',csrf:m?.csrf??csrf,notices,stories:true,localSession:true})
    if(method!=='GET'&&(m?.csrf??csrf)!==supplied)return deny()
    if(path==='/auth/email-challenges'){
      if(!permitted.has(body.email)||body.reauth&&(!bound||m.owner!==body.email))return deny()
      const id=randomUUID(),expires=now()+600000
      challenges.set(id,{email:body.email,expires,session:body.reauth?session:null})
      return ok({id,expires})
    }
    if(['/auth/email-sessions','/privacy/unlock','/auth/reauth','/auth/refresh'].includes(path)){
      const renewal=path==='/auth/refresh'
      if(path!=='/auth/email-sessions'&&!bound||renewal&&m?.locked)return deny()
      if(!renewal){
        const ch=challenges.get(body.id)
        if(!ch||body.email!==ch.email||ch.expires<=now()||body.code!=='123456'||
          ch.session!==(path==='/auth/email-sessions'?null:session))return deny()
        challenges.delete(body.id)
      }
      const owner=renewal?m.owner:body.email
      const member={display:rand(),csrf:rand(),owner,role:permitted.get(owner),until:now()+3600000}
      const id=rand()
      sessions.delete(session)
      sessions.set(id,member)
      return ok({market:'SA',display:member.display,csrf:member.csrf,next:'CHAT',reauth_id:rand()},201,id)
    }
    if(!bound||m.locked)return deny()
    if(path==='/privacy/lock'){m.locked=true;return ok({locked:true})}
    if(path==='/auth/logout'){
      sessions.delete(session)
      return ok({id:randomUUID(),scope:body.scope,revoked_at:now()},200,null)
    }
    if(path==='/state')return ok({age:'DECLARED',consent:true,persona_version:1,personas:[{template:m.role,version:1}],
      epoch:1,paused:false,threads:[{id:'40000000-0000-4000-8000-000000000001',mode:'NO_MEMORY',paused:false}],
      turns:[],candidates:[],assets:[],tickets:[],choices:{SERVICE:{allowed:true,revision:1}}})
    if(path==='/entitlements')return ok(entitlements(read(m.owner),now()))
    if(path==='/age/appeals'||path==='/complaints'){
      const category=path==='/age/appeals'?'AGE_APPEAL':body.category
      if(!['AGE_APPEAL','PRIVACY','SAFETY_REVIEW'].includes(category))return ok({code:'INVALID'},422)
      const id=randomUUID()
      db.exec('create table if not exists local_feedback (id text primary key, owner text, category text)')
      db.prepare('insert into local_feedback values(?,?,?)').run(id,m.owner,category)
      return ok({id,state:'OPEN'},202)
    }
    if(path.startsWith('/interaction-activity/'))return ok({remind:false,sequence:0})
    return stories({...input,path})
  }
  const app=createSaudiIngress({host,proxySecret,trustedProxy:local,routes,handle})
  app.listen(0,local)
  await once(app,'listening')
  const shutdown=async()=>{await new Promise(done=>app.close(done));await queue;db.close()}
  return localStoryProxy({port,app,proxySecret,shutdown})
}

export async function localStoryProxy({port,app,proxySecret,shutdown,exchange}){
  const proxy=createServer(async(req,res)=>{
    const authority=local+':'+proxy.address().port
    const h=req.headers
    if(req.socket.remoteAddress!==local||h.host!==authority||!req.url.startsWith('/')||
      req.method!=='GET'&&h.origin!=='http://'+authority||h.origin&&h.origin!=='http://'+authority||
      h['sec-fetch-site']&&!['none','same-origin'].includes(h['sec-fetch-site'])||
      h['transfer-encoding']||Number(h['content-length']||0)>65536){
      res.writeHead(403);res.end();return
    }
    const headers={host,'X-Forwarded-Proto':'https','X-Forwarded-For':'192.0.2.1','X-SA-Proxy':proxySecret.toString('base64url')}
    if(h.origin)headers.origin='https://'+host
    for(const k of ['x-sa-display','x-csrf-token','content-type','content-length','idempotency-key','x-sa-locale'])
      if(h[k])headers[k]=h[k]
    const cookieName='sa_b2_'+proxy.address().port
    const item=h.cookie?.split(/; */).find(x=>x.startsWith(cookieName+'='))
    if(item)headers.cookie='__Host-me_sa='+item.slice(cookieName.length+1)
    let replacement
    if(exchange&&req.method==='POST'&&['/me/v1/auth/email-challenges','/me/v1/auth/email-sessions',
      '/me/v1/auth/reauth','/me/v1/privacy/unlock'].includes(req.url)){
      try{
        const chunks=[]
        for await(const chunk of req)chunks.push(chunk)
        const body=JSON.parse(Buffer.concat(chunks).toString())
        replacement=Buffer.from(JSON.stringify(await exchange(body,req.url)))
        headers['content-length']=replacement.length
      }catch{
        res.writeHead(422,{'Content-Type':'application/json','Cache-Control':'no-store'})
        res.end(JSON.stringify({code:'INVALID'}))
        return
      }
    }
    const call=request({host:local,port:app.address().port,method:req.method,path:req.url,headers},reply=>{
      const set=reply.headers['set-cookie']
      if(set)reply.headers['set-cookie']=set.map(x=>x.replace('__Host-me_sa',cookieName).replace('; Secure',''))
      res.writeHead(reply.statusCode,reply.headers)
      reply.pipe(res)
    })
    call.on('error',()=>{if(!res.headersSent)res.writeHead(503);res.end()})
    if(replacement)call.end(replacement)
    else req.pipe(call)
  })
  try{proxy.listen(port,local);await once(proxy,'listening')}
  catch(error){await shutdown();throw error}
  return {url:'http://'+local+':'+proxy.address().port+'/',async close(){
    await new Promise(done=>proxy.close(done));await shutdown()
  }}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const app=await startStoryLocal()
  console.log('SA B2 · offline fixture',app.url)
  process.once('SIGINT',()=>app.close())
}
