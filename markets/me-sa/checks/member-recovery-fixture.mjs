// Test-only v14 recovery source. The only DB is a newly created Docker Desktop tmpfs.
// HTTP requests stay on loopback. Neither a mail provider nor a model receives any request.
import {generateKeyPairSync,randomBytes,randomUUID,sign} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
import {pathToFileURL} from 'node:url'
import {withMemberCluster} from './isolated-pg.mjs'
import {testCertificate} from './member-cert.mjs'
import {memberHarness} from './member-harness.mjs'
import {installMemberSchema} from '../src/member-schema.mjs'
import {startProductionMemberSite} from '../src/member-site.mjs'
import {memberCohort,provisionMemberRelease} from '../release/member-provision.mjs'
import {sha} from '../release/manifest.mjs'
import {permit} from '../review/release.mjs'
import {hash} from '../review/evidence-key.mjs'
import {lunaReserveNanoUSD} from '../src/luna-runtime.mjs'
import {saApplicationHost as host} from '../src/site-host.mjs'
import {one,transaction} from '../src/data.mjs'
import {cleanup} from '../src/operations.mjs'

const bytes=()=>randomBytes(32)
const emails=Array.from({length:5},(_,index)=>'recovery'+(index+1)+'@example.org')
const check=(ok,phase)=>{if(!ok)throw Error('RECOVERY_FIXTURE_'+phase)}
const origin='https://'+host

// Match the disposable member-production test. Signing keys are never exported.
function syntheticRelease(cohort,realm,cert){
  const report={status:'REQUIRES_MANUAL_REVIEW',required:1110,scored:1110,sendAllowed:false,stopKeys:[],synthetic:true}
  const application={...permit(),bundle:'sa-prod-isolated-49',incident:false,spendPercent:0,invited:0,reportHash:hash(report)}
  const now=Date.now(),stamp=offset=>new Date(now+offset).toISOString().slice(0,19)+'Z'
  for(const item of application.items)Object.assign(item,{bundle:application.bundle,approved:true,withdrawn:false,
    decisionRef:'fixture-only',revocationRef:'fixture-only',owner:'fixture-a',reviewer:'fixture-b',
    effectiveAt:stamp(-60000),expiresAt:stamp(7200000)})
  const installed={sourceRevision:sha('isolated-source'),buildDigest:sha('isolated-installed')}
  const binding={market:'SA',environment:'PRODUCTION',domain:host,issuer:origin,project:'sa-prod-fixture',
    keyDomain:application.bundle,bucket:'BUNDLED',realm,listenPort:17446,dbPort:5432,
    certificate:sha(cert),credentials:sha(bytes())}
  const data=Buffer.from(JSON.stringify({...installed,market:'SA',environment:'PRODUCTION',releaseId:application.bundle,
    schemaVersion:14,providerSet:['resend','gpt-6-luna'],policyVersion:'SA-18-v1',contentPack:sha('synthetic'),
    evalReport:hash(report),decisionDigest:hash(application),bindingDigest:sha(JSON.stringify(binding)),
    cohortDigest:memberCohort({...cohort,realm}).digest,limitNano:lunaReserveNanoUSD*8,
    issuedAt:now-1000,expiresAt:now+3600000}))
  function ephemeral(){
    const pair=generateKeyPairSync('ed25519')
    return {key:pair.publicKey.export({format:'pem',type:'spki'}),signature:sign(null,data,pair.privateKey)}
  }
  return {installed,binding,data,legal:ephemeral(),release:ephemeral(),application,report}
}

async function isolatedStores(admin,open){
  const stores={}
  await transaction(admin,null,async db=>{
    await db.query(`set local password_encryption='scram-sha-256'; set local log_statement='none';
      set local log_min_error_statement='panic'; set local log_min_duration_statement=-1;
      set local log_parameter_max_length=0; set local log_parameter_max_length_on_error=0`)
    for(const role of ['identity','app','worker','ops']){
      const password=bytes().toString('hex')
      await db.query("select set_config('sa_test.pass',$1,true)",[password])
      await db.query("do $$ begin execute format('alter role sa_"+role+
        " login password %L',current_setting('sa_test.pass')); end $$")
      stores[role]=open('sa_'+role,password)
    }
  })
  return stores
}

function client(request,email,inbox,admin){
  const locale='en'
  let csrf,cookie,display
  async function call(label,path,payload,status=200,key=randomUUID()){
    const headers={'sec-fetch-site':'same-origin',...(cookie?{cookie,'x-sa-display':display}:{})}
    const options={method:'GET',headers}
    if(payload!==undefined){
      options.method='POST'
      options.body=Buffer.from(JSON.stringify(payload))
      Object.assign(headers,{origin,'content-type':'application/json','content-length':String(options.body.length),
        'x-csrf-token':csrf,'idempotency-key':key})
    }
    const res=await request('/me/v1'+path,options)
    check(res.status===status&&res.headers['cache-control']==='no-store',label+'_HTTP_'+res.status)
    const data=JSON.parse(res.body)
    if(data.csrf)csrf=data.csrf
    if(data.display){
      const set=res.headers['set-cookie']
      check(set?.length===1&&set[0].startsWith('__Host-me_sa=')&&set[0].includes('HttpOnly'),'SESSION')
      cookie=set[0].split(';')[0]
      display=data.display
    }
    return data
  }
  async function login(reauth=false){
    if(!reauth)await call('BOOT','/bootstrap')
    const {id}=await call('ISSUE','/auth/email-challenges',{email,reauth,locale})
    let ready=false
    for(let n=0;n<150&&!ready;n++){
      const mail=await one(admin,`select c.can_verify and not c.consumed and a.outcome='ACCEPTED'
        and a.delivery_message is not null as ok from sa.challenges c join sa.mail_attempts a using(id)
        where c.id=$1`,[id])
      ready=mail?.ok===true
      if(!ready)await wait(35)
    }
    const code=inbox.get(email)
    inbox.delete(email)
    check(ready&&code,'DELIVERY')
    return call('AUTH',reauth?'/auth/reauth':'/auth/email-sessions',{email,id,shared:false,code},201)
  }
  async function chat(text){
    check((await login()).next==='AGE','LOGIN')
    check((await call('AGE','/age/declarations',{adult:true,locale,version:'SA-18-v1'})).age==='DECLARED','AGE')
    const policy=await call('CONSENT_BOOT','/bootstrap')
    const {version,notice}=policy.notices.SERVICE[locale]
    check(version==='SA-PILOT-1','PILOT_NOTICE')
    await call('CONSENT','/consents',{purpose:'SERVICE',allowed:true,expected:0,locale,version,notice})
    await call('PERSONA','/characters',{template:'leen',selfStyle:'FEMININE'},201)
    const room=await call('ROOM','/conversations',{mode:'NO_MEMORY'},201)
    const id=randomUUID()
    const reply=await call('CHAT','/conversations/'+room.id+'/messages',{id,text,language:'en'},200,id)
    check(reply.id===id&&reply.state==='COMMITTED','TURN')
    return id
  }
  async function close(){
    const {reauth_id:reauth}=await login(true)
    check(reauth,'REAUTH')
    const impact=await call('IMPACT','/account-deletion-challenges',{locale,reauth})
    check(impact.notice==='SA-CLOSE-1'&&impact.locale===locale&&impact.pendingExports===0,'IMPACT')
    const receipt=await call('CLOSE','/account-deletions',{challenge:impact.challenge,epoch:impact.epoch,locale,
      notice:impact.notice,confirmed:true},202)
    check(receipt.stage==='ACCEPTED'&&receipt.downstream==='UNVERIFIED'&&receipt.backup==='UNVERIFIED','ACCEPTED')
    await call('REVOKED','/state',undefined,401)
    return receipt.id
  }
  return {chat,close,state:()=>call('STATE','/state')}
}

export async function withRecoveryFixture(run){
  check(typeof run==='function'&&arguments.length===1,'CALLBACK')
  let result
  await withMemberCluster(async(admin,open)=>{
    const {realm}=await installMemberSchema(admin)
    const stores=await isolatedStores(admin,open)
    const {cert,key}=await testCertificate()
    const settings={port:0,realm,cert,key,identitySecret:bytes(),webSecret:bytes(),feedbackSecret:'whsec_'+bytes().toString('base64'),
      modelKey:'sk-'+bytes().toString('hex'),resendKey:'re_'+bytes().toString('hex')}
    const inbox=new Map()
    let site,models=0,mails=0,used=false
    async function send(url,init){
      const data=JSON.parse(init.body)
      if(url==='https://api.resend.com/emails'){
        const address=data.to?.[0],code=data.text?.match(/\u2066(\d{6})\u2069/)?.[1]
        check(data.to?.length===1&&emails.slice(0,2).includes(address)&&code&&!inbox.has(address)&&
          init.headers.Authorization==='Bearer '+settings.resendKey&&++mails<=3,'MAIL')
        inbox.set(address,code)
        return Response.json({id:randomUUID()})
      }
      check(url==='https://api.openai.com/v1/responses'&&init.headers.Authorization==='Bearer '+settings.modelKey&&
        data.store===false&&data.model==='gpt-6-luna'&&!init.body.includes('@example.org')&&++models<=2,'MODEL')
      return Response.json({id:'resp_'+randomUUID(),model:data.model,status:'completed',
        usage:{input_tokens:110,output_tokens:12,total_tokens:122,input_tokens_details:{cached_tokens:20,cache_write_tokens:10}},
        output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'I am here and listening.'}]}]})
    }
    try{
      const cohort={secret:settings.identitySecret,emails,batch:'SA-49',expires:Date.now()+1800000}
      const auth=syntheticRelease(cohort,realm,cert)
      const releaseDigest=sha(auth.data)
      check((await provisionMemberRelease(admin,auth,cohort)).count===5,'PROVISION')
      site=await startProductionMemberSite({...settings,releaseDigest,stores,send})
      settings.port=site.port
      const {request}=memberHarness({settings})
      const a=client(request,emails[0],inbox,admin),b=client(request,emails[1],inbox,admin)
      const deleted=await a.chat('I had a long day and only want to be heard.')
      const retained=await b.chat('I like looking at the stars.')
      async function verify(count){
        const row=await one(admin,`select (select count(*)=$1 and bool_and(active) from sa.members)
          and (select count(*)=$1 and bool_and(status='OPEN' and age='DECLARED' and consent) from sa.accounts)
          and (select count(*)=$1 and count(distinct owner)=$1 and bool_and(state='COMMITTED' and reply is not null)
            and bool_or(id=$2) and bool_or(id=$3)=($1=2) from sa.turns)
          and (select count(*)=2 and bool_and(receipt_hash is not null) from sa_luna.charges)
          and (select count(*)=2 from sa.usage_journal)
          and (select count(*)=$4 and bool_and(outcome='ACCEPTED') from sa.mail_attempts)
          and (select count(*)=$1+3 and count(*) filter(where claimed)=$1 from sa.invites)
          and (select original_count=5 and remaining_count=$1+3 and remaining_count=m.n and remaining_digest=m.digest
            from sa.member_cohort c cross join sa.cohort_measure(null) m) as ok`,[count,retained,deleted,mails])
        check(row?.ok&&models===2&&mails===4-count&&inbox.size===0,'STATE_'+count)
      }
      await verify(2)
      async function erase(runCleanup){
        check(!used,'ONE_ERASURE')
        used=true
        const id=await a.close()
        if(runCleanup===undefined){
          check(await cleanup(stores.worker,Date.now())===true&&await cleanup(stores.worker,Date.now())===false,'CLEANUP')
        }else{
          check(typeof runCleanup==='function','CALLBACK')
          await runCleanup({worker:stores.worker,id})
        }
        const proof=await one(admin,`select
          (select count(*)=1 and bool_and(id=$1 and stage='LOCAL_ERASED' and verified is not null) from sa.receipts)
          and (select count(*)=5 and count(distinct destination)=5 and bool_and(request_id=$1 and scope='account'
            and state='WAITING' and attempts=0 and proof is null) from sa.erase_outbox) as ok`,[id])
        check(proof?.ok,'OBLIGATIONS')
        await verify(1)
        const state=await b.state()
        check(state.turns?.length===1&&state.turns[0].id===retained,'RETAINED')
      }
      result=await run({admin,realm,releaseDigest,erase})
    }finally{
      try{await site?.close()}finally{
        key.fill(0);settings.identitySecret.fill(0);settings.webSecret.fill(0);inbox.clear()
      }
    }
  })
  return result
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  try{
    await withRecoveryFixture(async({erase})=>{
      await erase()
      const refused=await erase().then(()=>false,error=>error.message==='RECOVERY_FIXTURE_ONE_ERASURE')
      check(refused,'REPLAY')
    })
    console.log('PASS synthetic v14 source: 2 logins and chats, 2 charges, 3 test mails, 1 retained member, 1 local erasure, 5 pending destinations, repeat refused')
  }catch(error){
    const phase=/^RECOVERY_FIXTURE_[A-Z0-9_]+$/.test(error?.message)?error.message:
      (/^[A-Z0-9]{5}$/.test(error?.code)?'SQL_'+error.code:'FAILED')
    console.error('MEMBER_RECOVERY_FIXTURE_REFUSED '+phase)
    process.exitCode=2
  }
}
