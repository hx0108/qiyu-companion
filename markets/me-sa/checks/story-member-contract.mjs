// Exercise the product composition, including invitation, display, CSRF and role selection,
// on the one throwaway PostgreSQL instance provided by story-pg.mjs.
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {request} from 'node:http'
import {once} from 'node:events'
import {readFile} from 'node:fs/promises'
import {setTimeout as wait} from 'node:timers/promises'
import {decision} from '../src/consent.mjs'
import {one} from '../src/data.mjs'
import {createSaudiApplication} from '../src/sa-application.mjs'
import {saApplicationHost as host} from '../src/site-host.mjs'
import {localRealm} from '../src/isolation.mjs'
import {provisionRegisteredIdentity} from '../src/registered-identity.mjs'
import {attachLoginSite} from '../src/login-site.mjs'

export function storyMemberPools(pg){
  // PGlite supports one session. Pin a real PG role for the full transaction.
  let tail=Promise.resolve()
  const pool=role=>{
    async function connect(){
      const done=Promise.withResolvers(),previous=tail
      tail=done.promise
      await previous
      try{
        await pg.exec('set session authorization '+role+'; reset role')
        const query=async(sql,args=[])=>{
          if(!args.length&&sql.startsWith('-- Executed inside provisionRegisteredIdentity'))return pg.exec(sql)
          const result=await pg.query(sql,args)
          return {...result,rowCount:result.affectedRows||result.rows.length}
        }
        return {query,release:()=>done.resolve()}
      }catch(error){done.resolve();throw error}
    }
    return {connect,async query(...args){
      const c=await connect()
      try{return await c.query(...args)}finally{c.release()}
    }}
  }
  const admin=pool('postgres')
  const stores=Object.fromEntries(['app','ops','identity','worker'].map(r=>[r,pool('sa_'+r)]))
  return {admin,stores}
}

export async function verifyMemberStories(pg){
  const {admin,stores}=storyMemberPools(pg)
  const secret=()=>randomBytes(32)
  const realm=(await one(admin,'select realm_id from sa.realm')).realm_id
  const {proof,cohortProof}=attachLoginSite(stores,{...localRealm,realm},secret())
  await admin.query('insert into sa.login_site(realm_id,proof,cohort_proof) values($1,$2,$3)',[realm,proof,cohortProof])
  await pg.exec(await readFile(new URL('../src/luna-runtime.sql',import.meta.url),'utf8'))
  const email='local-story@example.org',identitySecret=secret(),proxySecret=secret()
  await provisionRegisteredIdentity({admin,secret:identitySecret,emails:[email],batch:'SA-STORY-TEST',expires:Date.now()+86400000})
  const inbox=new Map()
  let outbound=0,storyCalls=0
  const options={host,realm,stores,trustedProxy:'127.0.0.1',identitySecret,webSecret:secret(),proxySecret,
    model:{config:{QIYU_ME_SA_OPENAI_API_KEY:'sk-'+secret().toString('hex')},transport:async()=>{outbound++;throw Error('UNEXPECTED_EXTERNAL')}},
    mailbox:async({id,message})=>{inbox.set(id,message.text.match(/\u2066(\d{6})\u2069/)[1]);return {id,state:'ACCEPTED'}}}
  async function start(storyChannel){
    const app=await createSaudiApplication({...options,storyChannel})
    app.server.listen(0,options.trustedProxy)
    await once(app.server,'listening')
    const port=app.server.address().port
    let csrf,cookie,display
    async function call(path,body,expected=200){
      const data=body&&Buffer.from(JSON.stringify(body))
      const headers={host,'x-sa-proxy':proxySecret.toString('base64url'),'x-forwarded-for':'192.0.2.10','x-forwarded-proto':'https',
        ...(cookie?{cookie,'x-sa-display':display}:{}),
        ...(path.startsWith('/stor')&&!path.endsWith('.mjs')?{'x-sa-locale':'en'}:{}),
        ...(data?{origin:'https://'+host,'content-type':'application/json','content-length':data.length,
          'x-csrf-token':csrf,'idempotency-key':body?.id&&body?.kind?body.id:randomUUID()}:{})}
      const req=request({host:options.trustedProxy,port,path:path.endsWith('.mjs')?path:'/me/v1'+path,
        method:body?'POST':'GET',headers,agent:false,signal:AbortSignal.timeout(15000)})
      const reply=once(req,'response')
      req.end(data)
      const [res]=await reply,chunks=[]
      for await(const chunk of res)chunks.push(chunk)
      assert.equal(res.statusCode,expected,path.split('/')[1]+' expected '+expected+' got '+res.statusCode)
      if(path.endsWith('.mjs'))return
      const payload=JSON.parse(Buffer.concat(chunks).toString())
      if(payload.csrf)csrf=payload.csrf
      if(payload.display){display=payload.display;cookie=res.headers['set-cookie'][0].split(';')[0]}
      return payload
    }
    return {call,close:app.close}
  }
  const b1=await start()
  try{
    assert.equal((await b1.call('/bootstrap')).stories,undefined)
    await b1.call('/stories',undefined,404)
    await b1.call('/story.mjs',undefined,404)
  }finally{await b1.close()}
  const begun=Promise.withResolvers(),release=Promise.withResolvers()
  let delayed=false,lateCalls=0
  const app=await start({market:'sa',live:false,generate:async(id,req,signal)=>{
    if(delayed){
      lateCalls++
      begun.resolve(signal)
      await release.promise
    }else storyCalls++
    return req.example
  }})
  try{
    const {call}=app
    assert.ok((await call('/bootstrap')).stories)
    await call('/stories',undefined,401)
    await call('/story.mjs')
    const {id}=await call('/auth/email-challenges',{email,locale:'en'})
    for(let n=0;n<60;n++){
      if((await one(admin,'select can_verify from sa.challenges where id=$1',[id]))?.can_verify)break
      await wait(10)
    }
    assert.ok(inbox.has(id))
    await call('/auth/email-sessions',{id,email,code:inbox.get(id)},201)
    await call('/story-roots',{storyKey:'shop',revision:1,storyConsentRevision:1,personaVersion:1},403)
    await call('/age/declarations',{adult:true,version:'SA-18-v1',locale:'en'})
    await call('/consents',decision('SERVICE',true,0,'en'))
    await call('/characters',{template:'leen'},201)
    const {role,consent:{version,notice}}=await call('/stories')
    assert.equal(role,'leen')
    await call('/story-consents',{allowed:true,expected:0,version,notice,locale:'en'})
    const {lineId}=await call('/story-roots',{storyKey:'shop',revision:1,storyConsentRevision:1,personaVersion:1},201)
    const path='/story-lines/'+lineId
    const turn=await call(path+'/turns',{kind:'TEXT',id:randomUUID(),expectedVersion:1,settingsRevision:1,uiLocale:'en',text:'What catches your eye?'})
    assert.equal(turn.chargedRounds,1)
    assert.equal((await call('/entitlements')).remainingRounds,99)
    const state=await call('/state')
    assert.equal(state.turns.length,0)
    assert.equal(state.candidates.length,0)
    await call('/companion-access',{paused:true})
    const paused=await call(path)
    assert.equal(paused.status,'paused')
    await call('/companion-access',{paused:false})
    assert.equal((await call(path)).status,'paused')
    const resumed=await call(path+'/resume',{expectedVersion:paused.version})
    delayed=true
    const body={kind:'TEXT',id:randomUUID(),expectedVersion:resumed.version,settingsRevision:1,uiLocale:'en',text:'A quiet afternoon.'}
    const pending=call(path+'/turns',body)
    try{
      const signal=await Promise.race([begun.promise,pending.then(()=>{throw Error('EXPECTED_PENDING_TURN')})])
      assert.equal((await call('/entitlements')).remainingRounds,98)
      await call('/consents',decision('SERVICE',false,1,'en'))
      assert.equal(signal.aborted,true)
      assert.equal((await call(path)).remaining,99)
    }finally{release.resolve()}
    assert.equal((await pending).state,'CANCELLED')
    assert.equal((await call(path+'/turns',body)).state,'CANCELLED')
    assert.equal(lateCalls,1)
    await call(path+'/turns',{kind:'TEXT',id:randomUUID(),expectedVersion:2,settingsRevision:1,uiLocale:'en',text:'What about now?'},403)
    const stopped=await call(path)
    assert.equal(stopped.status,'paused')
    assert.deepEqual(stopped.lines.map(l=>l.text),paused.lines.map(l=>l.text))
    assert.equal(stopped.editable,null)
    assert.equal(stopped.remaining,99)
    assert.equal(storyCalls,1)
    assert.equal(outbound,0)
  }finally{await app.close()}
  await pg.exec('set session authorization postgres; reset role')
  console.log('B1 closure, B2 member login, story, global pause, in-flight withdrawal, late reply and replay passed')
}
