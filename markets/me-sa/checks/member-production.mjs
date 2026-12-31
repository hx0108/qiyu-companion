// Local disposable PG16 only. Production schema, no production identity, signer, data, DNS or transport.
import assert from 'node:assert/strict'
import {randomBytes,randomUUID,generateKeyPairSync,sign} from 'node:crypto'
import {chromium} from 'playwright-core'
import {withMemberCluster,withPG} from './isolated-pg.mjs'
import {enrollMember,memberHarness} from './member-harness.mjs'
import {testCertificate} from './member-cert.mjs'
import {installMemberSchema} from '../src/member-schema.mjs'
import {readFile} from 'node:fs/promises'
import {setTimeout as wait} from 'node:timers/promises'
import {startMemberSite} from '../src/member-site.mjs'
import {installedMember} from '../release/member-start.mjs'
import {fileURLToPath} from 'node:url'
import {memberCohort,provisionMemberRelease} from '../release/member-provision.mjs'
import {sha} from '../release/manifest.mjs'
import {permit} from '../review/release.mjs'
import {hash} from '../review/evidence-key.mjs'
import {one,verifyStores} from '../src/data.mjs'
import {registeredEmailIndex,provisionRegisteredIdentity} from '../src/registered-identity.mjs'
import {lunaReserveNanoUSD} from '../src/luna-runtime.mjs'
import {saApplicationHost as host} from '../src/site-host.mjs'
const emails=Array.from({length:5},(_,i)=>'member'+(i+1)+'@example.org')
const packaged=process.argv[2]==='--runtime'
assert.ok(process.argv.length===(packaged?3:2))
const bundle=new URL('../../runtime/member/',import.meta.url)
if(packaged){
  const {buildDigest,sourceRevision,entries}=JSON.parse(await readFile(new URL('../inventory.json',bundle),'utf8'))
  assert.deepEqual(await installedMember(fileURLToPath(bundle)),{buildDigest,sourceRevision})
  for(const [name,digest] of entries)if(/^(src|release|web)\//.test(name)){
    assert.equal(sha(await readFile(new URL('../'+name,import.meta.url))),digest)
  }
  await import(new URL('src/member-https.mjs',bundle))
  console.log('PASS independent runtime inventory, project file parity and HTTPS adapter import')
}
const {startProductionMemberSite}=await import(packaged?new URL('src/member-site.mjs',bundle):'../src/member-site.mjs')
const bytes=()=>randomBytes(32)
const {cert,key,pin}=await testCertificate()
const sent=[],calls=[],requests=[]
const settings={port:0,cert,key,identitySecret:bytes(),webSecret:bytes(),feedbackSecret:'whsec_'+bytes().toString('base64'),
  modelKey:'sk-'+bytes().toString('hex'),resendKey:'re_'+bytes().toString('hex')}
const {request}=memberHarness({settings,requests})
async function send(url,init){
  const data=JSON.parse(init.body)
  if(url==='https://api.resend.com/emails'&&emails.includes(data.to[0])&&init.headers.Authorization==='Bearer '+settings.resendKey){
    sent.push({data})
    return Response.json({id:randomUUID()})
  }
  if(url!=='https://api.openai.com/v1/responses'||init.headers.Authorization!=='Bearer '+settings.modelKey||
    data.store!==false||data.model!=='gpt-6-luna'||init.body.includes('@example.org'))throw Error('UNEXPECTED')
  calls.push(data.input.length)
  const text=data.instructions.includes('Reply in Modern Standard Arabic')?'أنا هنا وأسمعك.':'I am here and listening.'
  return Response.json({id:'resp_'+randomUUID(),model:data.model,status:'completed',
    usage:{input_tokens:110,output_tokens:12,total_tokens:122,input_tokens_details:{cached_tokens:20,cache_write_tokens:10}},
    output:[{type:'message',role:'assistant',content:[{type:'output_text',text}]}]})
}
function syntheticAuthorization(cohort){
  // Ephemeral fixtures for the isolated container only. Never serialized to a review record.
  const report={status:'REQUIRES_MANUAL_REVIEW',required:1110,scored:1110,sendAllowed:false,stopKeys:[],synthetic:true}
  const application={...permit(),bundle:'sa-prod-transient',incident:false,spendPercent:0,invited:0,reportHash:hash(report)}
  const stamp=offset=>new Date(Date.now()+offset).toISOString().slice(0,19)+'Z'
  for(const item of application.items)Object.assign(item,{bundle:application.bundle,approved:true,withdrawn:false,
    decisionRef:'fixture-only',revocationRef:'fixture-only',owner:'fixture-a',reviewer:'fixture-b',
    effectiveAt:stamp(-60000),expiresAt:stamp(7200000)})
  const installed={sourceRevision:sha('isolated-source'),buildDigest:sha('isolated-installed')}
  const binding={market:'SA',environment:'PRODUCTION',domain:host,issuer:'https://'+host,project:'sa-prod-fixture',
    keyDomain:'sa-prod-transient',bucket:'BUNDLED',realm:settings.realm,listenPort:17446,dbPort:5432,
    certificate:sha(cert),credentials:sha(bytes())}
  const data=Buffer.from(JSON.stringify({...installed,market:'SA',environment:'PRODUCTION',releaseId:'sa-prod-transient',
    schemaVersion:14,providerSet:['resend','gpt-6-luna'],policyVersion:'SA-18-v1',contentPack:sha('synthetic'),
    evalReport:hash(report),decisionDigest:hash(application),bindingDigest:sha(JSON.stringify(binding)),
    cohortDigest:memberCohort({...cohort,realm:settings.realm}).digest,limitNano:lunaReserveNanoUSD*8,
    issuedAt:Date.now()-1000,expiresAt:Date.now()+3600000}))
  function ephemeral(){
    const pair=generateKeyPairSync('ed25519')
    return {key:pair.publicKey.export({format:'pem',type:'spki'}),signature:sign(null,data,pair.privateKey)}
  }
  return {installed,binding,data,legal:ephemeral(),release:ephemeral(),application,report}
}
const flags=async admin=>one(admin,`select service,invitations,(select count(*)::int from sa.invites) as invites,
  (select count(*)::int from sa.member_release) as releases,(select count(*)::int from sa.registered_site) as sites,
  (select limit_nano::int from sa_luna.budget) as budget from sa.switches`)
const initial={service:false,invitations:false,invites:0,releases:0,sites:0,budget:0}
await withMemberCluster(async(admin,open)=>{
  await admin.query('create table public.occupied (id integer)')
  await assert.rejects(installMemberSchema(admin))
  assert.ok((await one(admin,"select to_regclass('public.occupied') is not null and to_regnamespace('sa') is null as ok")).ok)
  await admin.query('drop table public.occupied')
  // Fault after DDL has started must leave no roles or partial schema behind.
  let faultReached=false
  const fault={connect:async()=>{
    const client=await admin.connect()
    return {query:async(sql,...args)=>{
      const reply=await client.query(sql,...args)
      if(/create schema sa;/i.test(sql)){faultReached=true;throw Error('TEST_ROLLBACK')}
      return reply
    },release:()=>client.release()}
  }}
  await assert.rejects(installMemberSchema(fault),/MEMBER_SCHEMA_DDL_01$/)
  assert.equal(faultReached,true)
  assert.ok((await one(admin,"select to_regnamespace('sa') is null and to_regrole('sa_app') is null as ok")).ok)
  const begin=performance.now()
  const {realm}=await installMemberSchema(admin)
  settings.realm=realm
  const installMs=Math.round(performance.now()-begin)
  await assert.rejects(installMemberSchema(admin))
  assert.deepEqual(await flags(admin),initial)
  assert.ok((await one(admin,`select count(*)=6 and bool_and(not rolcanlogin and not rolbypassrls and not rolsuper)
    as ok from pg_roles where rolname like 'sa_%'`)).ok)
  console.log('PASS occupied database rejected, fault rolled back, empty PG16 installed once, six roles NOLOGIN, disabled and zero budget. install_ms',installMs)
  const stores={}
  for(const role of ['identity','app','worker','ops']){
    const pass=bytes().toString('hex')
    await admin.query("alter role sa_"+role+" login password '"+pass+"'")
    stores[role]=open('sa_'+role,pass)
  }
  const cohort={secret:settings.identitySecret,emails,batch:'SA-01',expires:Date.now()+1800000}
  const auth=syntheticAuthorization(cohort)
  const releaseDigest=sha(auth.data)
  const start=extra=>startProductionMemberSite({...settings,releaseDigest,stores,send,...extra})
  await assert.rejects(verifyStores(stores),/STORE_MISMATCH/)
  await assert.rejects(startMemberSite({...settings,stores,send}),/MEMBER_START/)
  await assert.rejects(provisionRegisteredIdentity({admin,...cohort}),/REGISTRATION_BINDING/)
  await assert.rejects(start(),/MEMBER_START/)
  await assert.rejects(stores.ops.query('update sa.switches set invitations=true,service=true where id'))
  await assert.rejects(stores.ops.query("select sa.activate_login('x','SAMPLES','{}')"))
  await assert.rejects(stores.ops.query("select sa.activate_registered('x')"))
  await assert.rejects(provisionMemberRelease(admin,{...auth,legal:auth.release},cohort))
  await assert.rejects(provisionMemberRelease(admin,{...auth,application:permit()},cohort),/MEMBER_PREFLIGHT/)
  await assert.rejects(provisionMemberRelease(admin,{...auth,report:{...auth.report,scored:1109}},cohort),/MEMBER_PREFLIGHT/)
  await assert.rejects(provisionMemberRelease(admin,auth,{...cohort,emails:emails.slice(0,2)}))
  await assert.rejects(provisionMemberRelease(stores.ops,auth,cohort))
  assert.deepEqual(await flags(admin),initial)
  console.log('PASS lab paths, unapproved launch, direct opening, one signer, changed cohort and runtime admin all refused')
  await admin.query('update sa_luna.budget set limit_nano=1')
  await assert.rejects(provisionMemberRelease(admin,auth,cohort),/MEMBER_BUDGET/)
  assert.deepEqual(await flags(admin),{...initial,budget:1})
  assert.ok((await one(admin,"select to_regclass('sa.member_cohort') is null as ok")).ok)
  await admin.query('update sa_luna.budget set limit_nano=0')
  assert.deepEqual(await provisionMemberRelease(admin,auth,cohort),{count:5})
  const original=async()=>assert.ok((await one(admin,`select original_count=5 and remaining_count=5
    and cohort_digest=remaining_digest and remaining_digest=m.digest and m.n=5 as ok
    from sa.member_cohort cross join sa.cohort_measure(null) m`)).ok)
  await original()
  for(const pool of Object.values(stores)){
    await assert.rejects(pool.query('select count(*) from sa.member_cohort'),{code:'42501'})
    await assert.rejects(pool.query('select n from sa.cohort_measure(null)'),{code:'42501'})
  }
  await assert.rejects(admin.query('update sa.invites set expires=expires+1'),/COHORT_LOCKED/)
  await assert.rejects(admin.query('delete from sa.invites where not claimed'),/COHORT_LOCKED/)
  await assert.rejects(admin.query("insert into sa.invites(email_key,batch,expires) select repeat('0',64),batch,expires from sa.invites limit 1"),/COHORT_LOCKED/)
  await assert.rejects(stores.worker.query('delete from sa.invites where not claimed'),/COHORT_ERASURE/)
  await original()
  console.log('PASS original cohort sealed on first opening, fault rollback, four roles denied, no adding, removal or extension')
  await assert.rejects(provisionMemberRelease(admin,auth,cohort))
  await assert.rejects(start({releaseDigest:sha('other')}),/MEMBER_START/)
  await assert.rejects(start({identitySecret:bytes()}),/MEMBER_START/)
  await assert.rejects(start({realm:randomUUID()}),/MEMBER_START/)
  await assert.rejects(start({stores:{...stores,worker:stores.app}}))
  assert.equal(sent.length+calls.length,0)
  console.log('PASS partial approval rolled back. Only isolated ephemeral signatures and a matching site, realm and roles may start')
  const cold=[]
  async function boot(){
    const t=performance.now()
    const site=await start()
    cold.push(Math.round(performance.now()-t))
    settings.port=site.port
    return site
  }
  let server,browser
  try{
    server=await boot()
    assert.equal((await request('/')).status,200)
    assert.equal((await request('/.env')).status,404)
    const pages=[]
    browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--no-proxy-server',
      '--ignore-certificate-errors-spki-list='+pin,'--host-resolver-rules=MAP '+host+':443 127.0.0.1:'+server.port+', MAP * ~NOTFOUND']})
    for(const [i,width] of [390,320].entries()){
      const ar=i===0,email=emails[i]
      const flow=await enrollMember({browser,admin,settings,sent,width,email,ar})
      pages.push(flow)
      const {page,click}=flow
      const reply=ar?'أنا هنا وأسمعك.':'I am here and listening.'
      await page.locator('textarea[name=text]').fill(ar?'ودي أسولف شوي.':'I only want to talk a little.')
      const ack=page.waitForResponse(r=>r.url().endsWith('/messages')&&r.request().method()==='POST')
      const before=performance.now()
      await click('send')
      const receipt=await ack
      assert.equal(receipt.status(),200)
      assert.notEqual((await receipt.json()).state,'BLOCKED')
      const h=await receipt.request().allHeaders()
      flow.proof={'x-sa-display':h['x-sa-display'],'x-csrf-token':h['x-csrf-token']}
      await page.getByText(reply,{exact:true}).waitFor()
      console.log('PASS simulated OTP, explicit declaration, consent, character and chat over loopback HTTPS',ar?'ar':'en',
        width,'automation_ms',Math.round(performance.now()-before))
    }
    assert.deepEqual(calls,[1,1])
    assert.equal(sent.length,2)
    assert.ok((await one(admin,`select count(*)=2 and bool_and(age='DECLARED') as ok from sa.accounts`)).ok)
    const stateBefore=await flags(admin)
    await original()
    await server.close()
    server=await boot()
    assert.deepEqual(await flags(admin),stateBefore)
    assert.ok((await one(admin,`select count(*)=1 as ok from sa.ops_audit where event='MEMBER_OPEN'`)).ok)
    assert.equal((await request('/me/v1/bootstrap')).status,200)
    const third=registeredEmailIndex(cohort.secret,emails[2],realm)
    const rejectChat=async flow=>{
      const {page,click}=flow
      await page.locator('textarea[name=text]').fill('I want to talk again.')
      const result=page.waitForResponse(r=>r.url().endsWith('/messages')&&r.request().method()==='POST')
      await click('send')
      assert.equal((await result).status(),503)
    }
    await stores.ops.query('update sa.switches set invitations=false, service=false where id')
    await assert.rejects(stores.identity.query('update sa.invites set claimed=true where email_key=$1',[third]))
    await rejectChat(pages[1])
    assert.ok((await one(stores.ops,'select sa.member_release_valid($1) as ok',[releaseDigest])).ok)
    const challenge=async(flow,email,reauth)=>flow.page.evaluate(async({proof,email,reauth})=>{
      const res=await fetch('/me/v1/auth/email-challenges',{method:'POST',
        headers:{...proof,'content-type':'application/json','idempotency-key':crypto.randomUUID()},
        body:JSON.stringify({email,locale:'en',reauth})})
      return res.status
    },{proof:flow.proof,email,reauth})
    assert.equal(await challenge(pages[1],emails[2],false),200)
    assert.equal(await challenge(pages[1],emails[1],true),200)
    for(let i=0;i<100;i++){
      if(sent.length===3&&(await one(admin,"select count(*)::int n from sa.challenges where purpose='REAUTH' and can_verify")).n===1)break
      await wait(40)
    }
    assert.ok(sent.length===3&&sent.at(-1).data.to[0]===emails[1])
    assert.ok((await one(admin,'select not exists(select from sa.challenges where email_key=$1) as ok',[third])).ok)
    await admin.query("update sa.member_release set expires_at=clock_timestamp()-interval '1 second'")
    assert.equal((await one(stores.ops,'select sa.member_release_valid($1) as ok',[releaseDigest])).ok,false)
    assert.equal(await challenge(pages[0],emails[0],true),503)
    console.log('PASS halt rejects new signups but permits existing member reauthentication. Expiry also stops reauthentication mail.')
    await rejectChat(pages[0])
    for(const {page,click,context,errors} of pages){
      if(!await page.locator('[data-do="exit"]').count())await click('settings')
      const out=page.waitForResponse(r=>r.url().endsWith('/auth/logout'))
      await click('exit')
      assert.equal((await out).status(),200)
      assert.equal((await context.cookies()).length,0)
      assert.deepEqual(errors,[])
    }
    assert.deepEqual(calls,[1,1])
    assert.equal(sent.length,3)
    await server.close()
    server=null
    await assert.rejects(start(),/MEMBER_START/)
    await assert.rejects(provisionMemberRelease(admin,auth,cohort))
    const closed=await flags(admin)
    assert.ok(!closed.service&&!closed.invitations&&closed.invites===5)
    console.log('PASS two simulated accounts. Restart did not reseed. Halt blocked new claims and chats. Expiry, logout, restart refusal. startup_ms',cold.join(','))
  }finally{
    try{await browser?.close()}finally{await server?.close()}
  }
})
await withPG(async(stores,admin)=>{
  await assert.rejects(installMemberSchema(admin))
  await assert.rejects(startProductionMemberSite({...settings,stores,send,releaseDigest:sha('other')}),/MEMBER_START/)
  await verifyStores(stores)
  console.log('PASS existing synthetic DB rejected by both member installer and production runtime. Original verification still passes.')
})
