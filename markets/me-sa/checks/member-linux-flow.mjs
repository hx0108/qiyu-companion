// Disposable, network-isolated Linux acceptance only. Request verifies loopback TLS.
// The installed process never receives an outbound operation. Only the fixture sends.
import {randomUUID} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'

const origin='https://me.qualisense.top',email='member1@example.org',locale='ar-SA'
const binding=value=>typeof value==='string'&&/^[a-zA-Z0-9_-]{32,128}$/.test(value)
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value)
const requireResult=(ok,code)=>{if(!ok)throw Error('MEMBER_LINUX_'+code)}
const different=value=>(value[0]==='a'?'b':'a')+value.slice(1)

export async function verifyLinuxMember({request,startFixture,stopFixture,startService,stopService,admin,inbox}){
  const offset=inbox.length,linux=[],fixture=[]
  let active=linux,phase='INITIAL',csrf,display,cookie
  // Never emit request bodies, credentials, response values or database exceptions.
  const read=async(sql,args=[])=>{
    const {rows}=await admin.query(sql,args)
    return rows.length===1&&rows[0].ok===true
  }
  async function api(label,path,status=200,value,override={},key=randomUUID()){
    phase=label
    const headers={'sec-fetch-site':'same-origin',...(cookie?{cookie,'x-sa-display':display}:{})}
    const options={method:'GET',headers}
    if(value!==undefined){
      options.method='POST'
      options.body=Buffer.from(JSON.stringify(value))
      Object.assign(headers,{origin,'content-type':'application/json','content-length':String(options.body.length),
        'x-csrf-token':csrf,'idempotency-key':key})
    }
    Object.assign(headers,override)
    const t=performance.now()
    const result=await request('/me/v1'+path,options)
    active.push(Math.round(performance.now()-t))
    requireResult(result.status===status,label+'_HTTP_'+(Number.isInteger(result.status)?result.status:'INVALID'))
    requireResult(result.headers['cache-control']==='no-store'&&!result.headers['access-control-allow-origin']&&
      Buffer.isBuffer(result.body),label+'_HEADERS')
    const set=result.headers['set-cookie']
    if(label==='LOGIN'){
      requireResult(set?.length===1&&/^__Host-me_sa=[\w-]{43}; Path=\/; Secure; HttpOnly; SameSite=Strict$/.test(set[0]),'COOKIE')
      cookie=set[0].split(';')[0]
    }else if(label==='LOGOUT'){
      requireResult(set?.length===1&&set[0]==='__Host-me_sa=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0','CLEAR')
    }else requireResult(!set,label+'_COOKIE')
    const raw=result.body.toString('utf8')
    requireResult(!raw.includes(email)&&!raw.includes('labCode')&&(!cookie||!raw.includes(cookie.split('=')[1])),label+'_PRIVATE')
    const resultBody=JSON.parse(raw)
    requireResult(uuid(resultBody.request_id),label+'_REQUEST')
    return resultBody
  }
  async function withFixture(work){
    phase='STOP_SERVICE'
    await stopService()
    try{
      phase='START_FIXTURE'
      await startFixture()
      active=fixture
      try{return await work()}
      finally{await stopFixture()}
    }finally{
      active=linux
      await startService()
    }
  }
  try{
    requireResult(await read("select current_database()='qiyu_sa_member' and market='SA' and stage='PRODUCTION' and revision=2 as ok from sa.realm"),'SITE')
    const login=await withFixture(async()=>{
      const boot=await api('BOOT_MAIL','/bootstrap')
      requireResult(boot.market==='SA'&&binding(boot.csrf),'BOOT_MAIL')
      csrf=boot.csrf
      const registration=process.argv[2]==='--socket-public'?{registration:'SA-PUBLIC-1'}:{}
      if(registration.registration){
        await api('NO_DECLARATION','/auth/email-challenges',422,{email,locale})
        await api('OLD_NOTICE','/auth/email-challenges',422,{email,locale,registration:'SA-PILOT-1'})
        requireResult(await read('select not exists(select from sa.invites) and not exists(select from sa.mail_attempts) as ok'),'NO_SIGNUP')
      }
      const key=randomUUID(),issue=label=>api(label,'/auth/email-challenges',200,{email,locale,...registration},{},key)
      const {id}=await issue('ISSUE')
      requireResult(uuid(id),'CHALLENGE')
      phase='RECEIPT'
      let ready=false
      for(let n=0;n<120&&!ready;n++){
        ready=await read("select c.can_verify and not c.consumed and c.purpose='LOGIN' and c.invite_batch is not null "+
          "and a.outcome='ACCEPTED' and a.delivery_tag is not null and a.delivery_message is not null as ok "+
          "from sa.challenges c join sa.mail_attempts a using(id) where c.id=$1",[id])
        if(!ready)await wait(35)
      }
      requireResult(ready,'RECEIPT')
      requireResult((await issue('REPLAY_MAIL')).id===id&&inbox.length===offset+1,'DUPLICATE_MAIL')
      const event=inbox[offset],mail=event?.data,ascii=mail?.text?.match(/\u2066(\d{6})\u2069/)?.[1]
      requireResult(uuid(event?.id)&&ascii&&mail.to?.length===1&&mail.to[0]===email&&
        mail.from==='Qiyu <verify@auth.me.qualisense.top>'&&mail.html?.includes('lang="ar-SA" dir="rtl"')&&
        /\p{Script=Arabic}/u.test(mail.subject),'ARABIC_MAIL')
      return {email,id,shared:false,code:ascii.replace(/\d/g,d=>'٠١٢٣٤٥٦٧٨٩'[Number(d)])}
    })
    // The installed Linux executable must verify the challenge from the other process.
    const policy=await api('BOOT_SITE','/bootstrap')
    if(process.argv[2]==='--socket-public'){
      requireResult(policy.disclosure?.version==='SA-PUBLIC-1'&&
        ['ar-SA','en'].every(k=>policy.notices.SERVICE[k].version==='SA-PUBLIC-1')&&
        !/invited/i.test(policy.disclosure.en)&&!/المدعوين/.test(policy.disclosure.ar),'PUBLIC_DISCLOSURE')
      await api('WRONG_CODE','/auth/email-sessions',422,{...login,code:'12345'})
      requireResult(await read('select not exists(select from sa.members) as ok'),'UNVERIFIED_USER')
    }
    if(process.argv[2]==='--socket-solo'){
      requireResult(policy.disclosure?.version==='SA-PILOT-1'&&
        ['ar-SA','en'].every(k=>policy.notices.SERVICE[k].version==='SA-PILOT-1')&&
        policy.disclosure.en.includes('Resend')&&policy.disclosure.ar.includes('OpenAI'),'DISCLOSURE')
      console.log('PASS synthetic owner pilot, explicit public notices in Arabic and English')
    }
    requireResult(policy.market==='SA'&&policy.ageDeclaration?.version==='SA-18-v1'&&
      policy.ageDeclaration.minimum===18&&!policy.ageVerification,'BOOT_SITE')
    const proof=await api('LOGIN','/auth/email-sessions',201,login)
    requireResult(proof.market==='SA'&&proof.next==='AGE'&&proof.account?.age==='PENDING'&&
      !proof.account.consent&&binding(proof.display)&&binding(proof.csrf)&&proof.csrf!==csrf,'LOGIN')
    const old=csrf
    csrf=proof.csrf
    display=proof.display
    await api('BAD_DISPLAY','/state',401,undefined,{'x-sa-display':different(display)})
    const declaration={adult:true,version:policy.ageDeclaration.version,locale}
    await api('STALE_CSRF','/age/declarations',403,declaration,{'x-csrf-token':old})
    requireResult((await api('AGE','/age/declarations',200,declaration)).age==='DECLARED','DECLARATION')
    const {notice,version}=policy.notices.SERVICE[locale]
    await api('CONSENT','/consents',200,{purpose:'SERVICE',allowed:true,locale,notice,version,expected:0})
    const persona=await api('CHARACTER','/characters',201,{template:'leen',selfStyle:'FEMININE'})
    requireResult(persona.template==='leen'&&persona.version===1,'PERSONA')
    const room=await api('ROOM','/conversations',201,{mode:'NO_MEMORY'})
    requireResult(uuid(room.id)&&room.mode==='NO_MEMORY','ROOM')
    const id=randomUUID(),text='ودي أسولف شوي عن يومي.'
    const restored=state=>state.age==='DECLARED'&&state.consent===true&&state.memory===false&&
      state.personas?.[0]?.template==='leen'&&state.threads?.some(t=>t.id===room.id&&t.mode==='NO_MEMORY')
    await withFixture(async()=>{
      const state=await api('SESSION_FIXTURE','/state')
      requireResult(restored(state)&&state.turns?.length===0,'SESSION_FIXTURE')
      const send=label=>api(label,'/conversations/'+room.id+'/messages',200,{id,text,language:'ar'},{},id)
      for(const label of ['CHAT','REPLAY_CHAT']){
        const result=await send(label)
        requireResult(result.id===id&&result.state==='COMMITTED',label)
      }
      phase='CHAT_USAGE'
      requireResult(await read("select state='COMMITTED' and reported_input>0 as ok from sa.turns where id=$1 and thread=$2",
        [id,room.id]),'CHAT_USAGE')
    })
    const state=await api('SESSION_LINUX','/state'),turn=state.turns?.[0]
    requireResult(restored(state)&&state.turns.length===1&&turn.id===id&&turn.thread===room.id&&
      turn.body===text&&typeof turn.reply==='string'&&/\p{Script=Arabic}/u.test(turn.reply),'SESSION_LINUX')
    const exit=await api('LOGOUT','/auth/logout',200,{scope:'DEVICE'})
    requireResult(exit.scope==='DEVICE'&&uuid(exit.id)&&Number.isSafeInteger(exit.revoked_at),'LOGOUT')
    // Deliberately retain the old cookie, display binding and CSRF for the rejection checks.
    await api('REVOKED_STATE','/state',401)
    await api('REVOKED_REFRESH','/auth/refresh',401,{})
    requireResult(inbox.length===offset+1,'MAIL_COUNT')
    return {linuxRequests:linux.length,fixtureRequests:fixture.length,linuxMaxMs:Math.max(...linux),
      fixtureMaxMs:Math.max(...fixture),mail:1,turns:1,logout:true,oldSessionRejected:true}
  }catch(error){
    if(/^MEMBER_LINUX_[A-Z0-9_]+$/.test(error?.message))throw error
    throw Error('MEMBER_LINUX_'+phase)
  }
}
