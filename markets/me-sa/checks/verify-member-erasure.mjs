// Invited application + disposable PG16 only. Mail and generation remain synthetic, with no external transports.
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {randomBytes,randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {request} from 'node:http'
import {setTimeout as wait} from 'node:timers/promises'
import {withPG} from './isolated-pg.mjs'
import {saApplicationHost as host} from '../src/site-host.mjs'
import {createSaudiApplication} from '../src/sa-application.mjs'
import {provisionRegisteredIdentity} from '../src/registered-identity.mjs'
import {lunaReserveNanoUSD} from '../src/luna-runtime.mjs'
import {idValid} from '../src/content.mjs'
import {decision} from '../src/consent.mjs'
import {one} from '../src/data.mjs'

const trustedProxy='127.0.0.1',origin='https://'+host,secret=()=>randomBytes(32)
const emails=['erase-1@example.org','erase-2@example.org']
const identitySecret=secret(),proxySecret=secret(),webSecret=secret()
const codes=new Map(),timings=[],generations=[]
const held={started:Promise.withResolvers(),release:Promise.withResolvers(),id:randomUUID()}
const short='I prefer short replies.',keep='I only want to talk a little.',peerText='I like looking at the stars.'
const fewer='I prefer fewer questions.',detailed='I prefer detailed replies.',slow='I had a long day and only want to be heard.'
const mailbox=async({id,message})=>{
  codes.set(id,message.text.match(/\u2066(\d{6})\u2069/)[1])
  return {id,state:'ACCEPTED'}
}
const model={config:{QIYU_ME_SA_OPENAI_API_KEY:'sk-'+secret().toString('hex')},timeoutMs:25000,
  transport:async(_url,{body})=>{
    const data=JSON.parse(body),paused=data.input.at(-1).content===slow
    generations.push({length:data.input.length,noPreferences:/^Confirmed preferences: none\./m.test(data.instructions)})
    if(paused){held.started.resolve();await held.release.promise}
    return Response.json({id:'resp_'+randomUUID(),model:'gpt-6-luna',status:'completed',
      usage:{input_tokens:110,output_tokens:12,total_tokens:122,input_tokens_details:{cached_tokens:20,cache_write_tokens:10}},
      output:[{type:'message',role:'assistant',content:[{type:'output_text',text:paused?'I hear you.':'I am listening.'}]}]})
  }}
const resource=(scope,id)=>(scope==='message'?'/messages/':'/conversations/')+id
const confirmed=preview=>({...preview,confirmed:true})
const jobPath=id=>'/deletion-jobs/'+id

await withPG(async(stores,admin)=>{
  await admin.query(await readFile(new URL('../src/luna-runtime.sql',import.meta.url),'utf8'))
  const {realm}=await provisionRegisteredIdentity({admin,secret:identitySecret,emails,batch:'SA-ERASE',expires:Date.now()+86400000})
  const app=await createSaudiApplication({stores,realm,trustedProxy,host,identitySecret,proxySecret,webSecret,mailbox,model})
  try{
    app.server.listen(0,trustedProxy)
    await once(app.server,'listening')
    const {port}=app.server.address()
    await admin.query('update sa_luna.budget set enabled=true,limit_nano=$1',[lunaReserveNanoUSD*12])
    function client(email){
      const session={}
      async function call(path,body,expected=200,key=randomUUID(),extra={}){
        const data=body===undefined?null:Buffer.from(JSON.stringify(body))
        const method=!data?'GET':/^\/(messages|conversations)\/[^/]+$/.test(path)?'DELETE':'POST'
        const headers={host,'x-sa-proxy':proxySecret.toString('base64url'),'x-forwarded-for':'192.0.2.28','x-forwarded-proto':'https',
          ...(session.cookie?{cookie:session.cookie,'x-sa-display':session.display}:{}),
          ...(data?{origin,'content-type':'application/json','content-length':data.length,'x-csrf-token':session.csrf,
            'idempotency-key':key}:{}),...extra}
        const at=performance.now()
        const req=request({host:trustedProxy,port,path:'/me/v1'+path,method,headers,agent:false,signal:AbortSignal.timeout(30000)})
        const response=once(req,'response')
        req.end(data)
        const [res]=await response,parts=[]
        for await(const part of res)parts.push(part)
        if(key!==held.id||expected!==200)timings.push(performance.now()-at)
        const raw=Buffer.concat(parts).toString(),{request_id,...reply}=JSON.parse(raw)
        assert.equal(res.statusCode,expected,method+' '+path.replace(/[a-f0-9-]{36}/g,'id')+' '+(reply.code??''))
        assert.equal(res.headers['cache-control'],'no-store')
        assert.ok(idValid(request_id)&&emails.every(value=>!raw.includes(value))&&!raw.includes('labCode'))
        if(expected>=400)assert.ok(Object.keys(reply).every(k=>['code','message_key','recovery','retry_after'].includes(k)))
        if(reply.csrf)session.csrf=reply.csrf
        const cookie=res.headers['set-cookie']?.[0]
        if(expected===201&&reply.display){
          assert.ok(cookie?.startsWith('__Host-me_sa=')&&cookie.includes('HttpOnly'))
          session.cookie=cookie.split(';')[0]
          session.display=reply.display
        }else assert.ok(!cookie)
        return reply
      }
      async function login(reauth=false){
        if(!reauth)await call('/bootstrap')
        const {id}=await call('/auth/email-challenges',{email,reauth,locale:'en'})
        for(let i=0;i<100;i++){
          if((await one(admin,'select can_verify from sa.challenges where id=$1',[id]))?.can_verify)break
          await wait(30)
        }
        assert.ok(codes.has(id))
        return call(reauth?'/auth/reauth':'/auth/email-sessions',{email,id,code:codes.get(id)},201)
      }
      async function enroll(){
        assert.equal((await login()).next,'AGE')
        assert.equal((await call('/age/declarations',{adult:true,locale:'en',version:'SA-18-v1'})).age,'DECLARED')
        await call('/consents',decision('SERVICE',true,0,'en'))
        await call('/consents',decision('MEMORY',true,0,'en'))
        await call('/characters',{template:'leen'},201)
        return thread()
      }
      const thread=async()=>(await call('/conversations',{mode:'MANUAL'},201)).id
      const send=(room,text,id=randomUUID(),status=200)=>call('/conversations/'+room+'/messages',{id,text,language:'en'},status,id)
      async function say(room,text){
        const result=await send(room,text)
        assert.equal(result.state,'COMMITTED')
        return result.id
      }
      async function preview(scope,id,count,preferences){
        const item=await call(resource(scope,id)+'/deletion-impact')
        assert.deepEqual(Object.keys(item).sort(),['count','id','preferences','scope','version'])
        assert.ok(item.id===id&&item.scope===scope&&item.count===count&&item.preferences===preferences&&/^[a-f0-9]{64}$/.test(item.version))
        return item
      }
      return {call,login,enroll,thread,send,say,preview}
    }
    const a=client(emails[0]),b=client(emails[1]),anon=client()
    const room=await a.enroll(),other=await b.enroll(),discard=await a.thread()
    const control=await b.say(other,peerText)
    const jobs=async()=>(await one(admin,'select count(*)::int n from sa.deletion_jobs')).n
    async function checkJob(job,scope,target){
      assert.ok(idValid(job))
      const status=await a.call(jobPath(job))
      assert.ok(status.id===job&&status.scope===scope&&status.stage==='LOCAL_ERASED')
      assert.ok(status.backup==='UNVERIFIED'&&status.downstream==='UNVERIFIED')
      await b.call(jobPath(job),undefined,404)
      await anon.call(jobPath(job),undefined,401)
      const rows=await one(admin,`select count(*)::int n,count(distinct destination)::int total
        from sa.erase_outbox where request_id=$1 and subject=$2 and scope=$3`,[job,target,scope])
      assert.deepEqual(rows,{n:5,total:5})
    }
    async function invalid(path,preview){
      await anon.call(path+'/deletion-impact',undefined,401)
      await b.call(path+'/deletion-impact',undefined,404)
      await b.call(path,confirmed(preview),404)
      await a.call(path,preview,422)
      await a.call(path,{...preview,confirmed:false},422)
      await a.call(path,{...confirmed(preview),id:randomUUID()},422)
      await a.call(path,{...confirmed(preview),unexpected:'field'},422)
      await a.call(path,confirmed(preview),403,randomUUID(),{'x-csrf-token':secret().toString('base64url')})
    }
    const source=await a.say(room,short),msg=resource('message',source)
    const stale=await a.preview('message',source,1,0)
    const candidate=await a.call('/preferences/candidate',{source,dimension:'REPLY_LENGTH',value:'SHORT'})
    const asset=await a.call('/preferences/confirm',candidate)
    const survivor=await a.say(room,keep),trace=resource('message',survivor)+'/memory-references'
    assert.ok((await a.call(trace)).references.some(r=>r.value==='SHORT'))
    assert.equal((await a.call(msg,confirmed(stale),409)).code,'DELETION_IMPACT_CHANGED')
    const preview=await a.preview('message',source,1,1)
    assert.notEqual(preview.version,stale.version)
    await invalid(msg,preview)
    assert.equal(await jobs(),0)
    const reauth=(await a.login(true)).reauth_id
    const exportGrant=()=>a.call('/data-exports',{reauth},201)
    const download=(grant,status=200)=>a.call('/data-exports/download',{grant},status)
    const old=(await exportGrant()).grant
    const key=randomUUID(),erase=()=>a.call(msg,confirmed(preview),202,key)
    const [first,retry]=await Promise.all([erase(),erase()])
    assert.deepEqual(first,retry)
    assert.deepEqual(Object.keys(first),['job'])
    assert.equal(await jobs(),1)
    await checkJob(first.job,'message',source)
    await download(old,404)
    await a.call(msg+'/deletion-impact',undefined,404)
    await a.call(msg+'/memory-references',undefined,404)
    await a.call('/relationship-assets/'+asset.id+'/source',undefined,404)
    assert.deepEqual(await a.call(trace),{message_id:survivor,evidence_state:'UNAVAILABLE',references:null})
    assert.equal((await a.send(room,short,source,409)).code,'KEY_CONFLICT')
    const afterOne=await a.call('/state')
    assert.ok(afterOne.turns.length===1&&afterOne.turns[0].id===survivor&&afterOne.threads.length===2)
    assert.equal(afterOne.assets.length+afterOne.candidates.length,0)
    const copy=await download((await exportGrant()).grant)
    assert.ok(copy.turns.length===1&&copy.turns[0].body===keep&&!copy.preferences.length&&!copy.candidates.length)
    console.log('PASS message scope, peer isolation, changed linked preference, required confirmation, idempotent job, revoked export and hidden source')

    const path=resource('thread',discard)
    const empty=await a.preview('thread',discard,0,0)
    const linked=await a.say(discard,fewer)
    const choice=await a.call('/preferences/candidate',{source:linked,dimension:'QUESTION_FREQUENCY',value:'FEWER'})
    await a.call('/preferences/confirm',choice)
    const pending=await a.say(discard,detailed)
    await a.call('/preferences/candidate',{source:pending,dimension:'REPLY_LENGTH',value:'DETAILED'})
    assert.equal((await a.call(path,confirmed(empty),409)).code,'DELETION_IMPACT_CHANGED')
    const before=await a.preview('thread',discard,2,1)
    await invalid(path,before)
    assert.equal((await a.call(path,confirmed(before),409,key)).code,'KEY_CONFLICT')
    assert.equal(await jobs(),1)
    const prior=(await exportGrant()).grant
    const late=a.send(discard,slow,held.id)
    const threadKey=randomUUID()
    let removed,result
    try{
      await Promise.race([held.started.promise,late.then(()=>{throw Error('NO_IN_FLIGHT_TURN')})])
      assert.equal((await a.call('/turns/'+held.id)).state,'DISPATCHED')
      // A new in-flight turn changes the version, not the count of readable committed messages.
      assert.equal((await a.call(path,confirmed(before),409)).code,'DELETION_IMPACT_CHANGED')
      const current=await a.preview('thread',discard,2,1)
      assert.notEqual(current.version,before.version)
      const remove=()=>a.call(path,confirmed(current),202,threadKey)
      removed=await remove()
      const now=await one(admin,`select state,erased,blocked,digest='' as cleared,
        body is null and reply is null and evidence is null and eligible is null as empty
        from sa.turns where id=$1`,[held.id])
      assert.deepEqual(now,{state:'CANCELLED',erased:true,blocked:true,cleared:true,empty:true})
      assert.deepEqual(await remove(),removed)
    }finally{
      held.release.resolve()
      result=await late
    }
    assert.ok(result.id===held.id&&result.state==='CANCELLED')
    assert.equal(await jobs(),2)
    await checkJob(removed.job,'thread',discard)
    await a.call(path+'/deletion-impact',undefined,404)
    await a.call(resource('message',pending)+'/deletion-impact',undefined,404)
    await a.send(discard,slow,held.id,404)
    await a.send(discard,'Can we talk?',randomUUID(),404)
    await download(prior,404)
    const visibility=await one(admin,`select count(*)::int n,bool_and(erased and blocked and digest=''
      and body is null and reply is null and eligible is null and evidence is null) as clean
      from sa.turns where id=$1 or thread=$2`,[source,discard])
    assert.deepEqual(visibility,{n:4,clean:true})
    const usage=await one(admin,`select t.state,t.reported_input::int reported,j.user_input::int billed,
      j.delivery,charge.inputs,charge.receipt_hash is not null as settled from sa.turns t
      join sa.usage_journal j on j.attempt=t.usage_key join sa_luna.charges charge on charge.attempt=j.attempt
      where t.id=$1`,[held.id])
    assert.deepEqual(usage,{state:'CANCELLED',reported:110,billed:0,delivery:'CANCELLED',inputs:110,settled:true})
    console.log('PASS stale empty and in-flight previews rejected, thread deletion cancels before late reply, usage preserved without user debit')
    const saved=await a.call('/state')
    assert.ok(saved.threads.length===1&&saved.threads[0].id===room&&saved.turns.length===1&&saved.turns[0].id===survivor)
    assert.equal(saved.assets.length+saved.candidates.length,0)
    const cleanCopy=await download((await exportGrant()).grant)
    assert.ok(cleanCopy.turns.length===1&&cleanCopy.turns[0].body===keep&&!cleanCopy.preferences.length&&!cleanCopy.candidates.length)
    assert.ok([short,fewer,detailed,slow,'I hear you.'].every(text=>![saved,cleanCopy].some(item=>JSON.stringify(item).includes(text))))
    const peer=await b.call('/state')
    assert.ok(peer.threads.length===1&&peer.threads[0].id===other&&peer.turns.length===1&&peer.turns[0].id===control)
    assert.equal(generations.length,6)
    await a.say(room,'How are you?')
    assert.deepEqual(generations.at(-1),{length:1,noPreferences:true})
    assert.equal(generations.length,7)
    assert.equal((await a.call('/state')).turns.length,2)
    assert.equal((await one(admin,'select count(*)::int n from sa.erase_outbox')).n,10)
    assert.equal((await one(admin,'select count(*)::int n from sa.candidates')).n,0)
    console.log('PASS deleted chat and preferences absent from state, exports and subsequent model context, other account unaffected')
    timings.sort((a,b)=>a-b)
    console.log('MEASURE loopback HTTP excluding one held request',timings.length,'p95_ms',timings[Math.ceil(timings.length*.95)-1].toFixed(1),
      'max_ms',timings.at(-1).toFixed(1),'over_1s',timings.filter(t=>t>1000).length)
  }finally{held.release.resolve();await app.close()}
})
