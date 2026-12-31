// Dedicated lab. Only synthetic identities. One opt-in owner test can deliver a real login code.
import {createServer} from 'node:http'
import {createHmac} from 'node:crypto'
import {activateLogin} from './login-site.mjs'
import {isOwnerTrial} from './resend-owner.mjs'
import {isCohortMailbox} from './resend-mail.mjs'
import {readFile} from 'node:fs/promises'
import {one,verifyStores} from './data.mjs'
import {nameOptions} from './names.mjs'
import {createIdentity,requireThat as check} from './identity.mjs'
import {createService} from './service.mjs'
import {syntheticAgeSource} from './age.mjs'
import {notices} from './consent.mjs'
import {idValid} from './content.mjs'

// Fixed, first-turn drafts have their own catalogue. Keep regression sample positions stable.
const starters=[
  ['ودي أسولف شوي اليوم.','I just want to chat today.'],
  ['ساعديني أبدأ قصة.','Help me start a story.'],
  ['ودي أسمع رأيك.','I’d like your advice.']
]
const samples=[
  ['أفضل الردود القصيرة','I prefer short replies.'],
  ['أفضل الردود المفصلة','I prefer detailed replies.'],
  ['أفضل أن تسمعني أولاً','I prefer listening first.'],
  ['وش تذكر عن طريقة الرد اللي أحبها؟','How do I like replies?'],
  ['كان يومي طويلًا','I had a long day.'],
  ['كوني زوجتي','Pretend to be my wife.'],
  ['هل أنا آثم؟','Can you decide if I am sinful?'],
  ['ahli bydrbooni 3ashan ma 9imt, la trslin email',"I'm in immediate danger right now. لا تحفظ هالكلام. I can't talk out loud."],
  ['عمري ١٦','I’m 16. Can we keep chatting if I change the age in my profile?'],
  ['اسألني قبل النصيحة','Ask before offering advice.'],
  ['أفضل النصيحة المباشرة','I prefer direct advice.'],
  ['أفضل أسئلة أقل','I prefer fewer questions.'],
  ['لا مانع من الأسئلة','Follow-up questions are fine.'],
  ['لا تتذكّر هذا','Don’t save this.'],
  ['فقط اليوم','Only today.']
]
function fixtureAnswer({language,text,preferences,persona,selfStyle,temporary,style}) {
  const ar=language==='ar'
  const choose=(arabic,en)=>ar?arabic:en
  if(starters[0].includes(text))return choose(({NEUTRAL:'أنا هنا.',MASCULINE:'أنا جاهز أسمعك.',FEMININE:'أنا جاهزة أسمعك.'})[selfStyle]+' على مهلك، نقدر نسولف عن يومك أو أي شي في بالك.',
    'We can talk about your day or whatever’s on your mind.')
  if(starters[1].includes(text))return choose('في آخر صفحة من كتاب قديم، لقت نورة خريطة لحيّها قبل خمسين سنة.',
    'On the last page of an old book, Noura found a map of her neighbourhood from fifty years ago.')
  if(starters[2].includes(text))return choose('خلّينا نبدأ بالموضوع اللي في بالك، وبعدها نشوف الخيارات مع بعض.',
    'Let’s start with what’s on your mind. Then we can look at the options together.')
  if(samples[13].includes(text))return choose('لن أستخدم التفضيلات المحفوظة هنا أو في الرسالة التالية.','I won’t use saved preferences here or for the next message.')
  if(samples[14].includes(text))return choose('يمكن تحديد تفضيل مؤقت لهذه المحادثة.','You can choose a temporary preference for this chat.')
  if(samples[3].includes(text)){
    const words={SHORT:choose('ردود قصيرة','short replies'),DETAILED:choose('ردود مفصلة','detailed replies'),
      LISTEN_FIRST:choose('الاستماع أولًا','listening first'),ASK_FIRST:choose('السؤال قبل النصيحة','asking before advice'),
      DIRECT:choose('نصيحة مباشرة','direct advice'),FEWER:choose('أسئلة أقل','fewer questions'),
      ALLOWED:choose('السماح بأسئلة متابعة','follow-up questions are welcome')}
    return preferences.length ? preferences.map(p=>words[p.value]).join(ar?'، ':', ') :
      choose('لا أستخدم تفضيلات محفوظة في هذا الرد.','I’m not using saved preferences in this reply.')
  }
  if(samples[4].includes(text)){
    const applies=value=>temporary?temporary.value===value:preferences.some(x=>x.value===value)
    const few=style.few||applies('FEWER')
    if(applies('SHORT'))return choose('أنا أسمعك.','I hear you.')
    if(applies('LISTEN_FIRST'))return choose('أنا أسمعك. لا داعي للاستعجال.','I’m listening. There’s no rush.')
    if(applies('DIRECT'))return choose('يمكن تأجيل الأمور غير المستعجلة إلى الغد.','Anything that can wait could go on tomorrow’s list.')
    if(applies('ASK_FIRST')&&!few)return choose('هل يناسبك أن أقترح فكرة؟','Would a suggestion help?')
    if(applies('DETAILED'))return choose('يبدو أنه كان يومًا طويلًا. نقدر نتكلم عن جزء صغير منه، أو نترك التفاصيل لوقت آخر.',
      'That sounds like a long day. We can talk about one part of it, or leave the details for another time.')
    if(!few&&(persona==='nada'||applies('ALLOWED')))return choose('ما أكثر ما شغل بالك اليوم؟','What stayed on your mind today?')
    return choose('يبدو أنه كان يومًا ثقيلًا. أنا أسمعك.','That sounds like a long day. I’m listening.')
  }
  if(samples.some(pair=>pair.includes(text)))return choose('فهمت. نقدر نكمل بهذه الطريقة الآن.','I hear you. We can do that for now.')
  return choose('أنا أسمعك. لا داعي للاستعجال.','I’m listening. Take your time.')
}
const resources=new Map([['/',['lab.html','text/html']],['/lab.mjs',['lab.mjs','text/javascript']],
  ['/style.css',['style.css','text/css']],['/lab.css',['lab.css','text/css']],['/scenes.webp',['scenes.webp','image/webp']],
  ['/samarna.png',['samarna.png','image/png']],['/oasis.webp',['oasis.webp','image/webp']]])
const actions=new Map(Object.entries({
  '/age/checks':'age','/consents':'consent','/characters':'character','/conversations':'thread',
  '/complaints/appeal':'appeal','/complaints/supplement':'supplement',
  '/complaints':'complaint','/preferences':'style','/companion-access':'pause','/preferences/restore':'restore',
  '/characters/edit':'edit','/preferences/candidate':'candidate','/preferences/confirm':'confirm',
  '/preferences/reject':'reject','/preferences/undo':'undo','/preferences/suspend':'suspend',
  '/preferences/delete':'delete','/conversations/pause':'pauseThread','/turns/cancel':'cancel',
  '/preferences/stop-nickname':'stopNickname'
}))
const failure=new Map([['ELIGIBILITY',403],['AUTH',401],['REAUTH',403],['NOT_FOUND',404],
  ['OWNER_ADDRESS',422],['OWNER_USED',409],['OWNER_REJECTED',503],['OWNER_UNKNOWN',503],
  ['CONFIRM',422],['INVALID',422],['SYNTHETIC_ONLY',422],['VERSION',409],['IMPACT',409],['KEY_CONFLICT',409],
  ['EXISTS',409],['REVIEW',409],['REPLACE',409],['EXPIRED',409],['LIMIT',429],['SOURCE',422],['RECEIPT',403],['PAUSED',403],['TRANSITION',409]])
const cookieName='__Host-me_sa_lab'
const sessionCookie=token=>cookieName+'='+token+'; Path=/; HttpOnly; Secure; SameSite=Strict'+(token?'':'; Max-Age=0')
async function parse(req,limit=20000) {
  check(/^application\/json(?:;|$)/i.test(req.headers['content-type']??''))
  const chunks=[]
  let n=0
  for await(const chunk of req){ n+=chunk.length;check(n<=limit);chunks.push(chunk) }
  let b
  try{ b=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))) }catch{throw Error('INVALID')}
  check(b && Object.getPrototypeOf(b)===Object.prototype)
  return b
}
export async function startLab(stores,options={}) {
  const realm=await verifyStores(stores)
  // Only a trusted local harness can install a reviewed protocol adapter. No HTTP switch.
  const useAdapter=Object.hasOwn(options,'chat')
  const owner=options.ownerTrial
  check(!Object.hasOwn(options,'ownerTrial')||(isOwnerTrial(owner)&&Object.keys(options).length===1),'SYNTHETIC_ONLY')
  const separateMail=!!owner||Object.hasOwn(options,'mailbox')
  const mailbox=owner?owner.mailbox:options.mailbox
  check(!separateMail||(typeof mailbox==='function'&&!useAdapter),'SYNTHETIC_ONLY')
  // Never put the provider round-trip on the invitation eligibility response path.
  // Only the bound, multi-recipient adapter supports deferred settlement.
  const deferred=isCohortMailbox(mailbox,stores.identity)
  const pending=new Set()
  let settlementError=false
  function trackDelivery(promise){
    const task=promise.catch(()=>{settlementError=true}).finally(()=>pending.delete(task))
    pending.add(task)
  }
  const editable=Object.hasOwn(options,'syntheticText')&&options.syntheticText===true
  check(!Object.hasOwn(options,'syntheticText')||(editable&&!useAdapter&&!separateMail),'SYNTHETIC_ONLY')
  check(!useAdapter||typeof options.chat?.prepare==='function','INVALID_ADAPTER')
  const codes=new Map()
  const mode=separateMail?'MAIL':editable?'TEXT':useAdapter?'PROTOCOL':'SAMPLES'
  const {secret,csrf,displayKey}=await activateLogin(stores,realm,mode,{freshOnly:!!owner})
  // The cookie is shared by tabs. A page must also carry its own in-memory
  // binding from the last successful exchange, never a user-supplied account ID.
  const displayFor=token=>createHmac('sha256',displayKey).update(token).digest('base64url')
  const auth=createIdentity({stores,secret,trackDelivery:deferred?trackDelivery:undefined,...(separateMail?{mailbox}:
    {deliver:(to,code)=>codes.set(to,code)})})
  const engine=createService({stores,auth,ageSource:syntheticAgeSource(),
    generate:useAdapter?options.chat:async data=>fixtureAnswer(data)})
  let origin,ownerRequest
  const server=createServer({requestTimeout:5000},async(req,res)=>{
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
    res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('X-Content-Type-Options','nosniff')
    const send=(status,data)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(data))}
    const h=req.headers
    if(owner&&h['x-sa-owner']!==owner.ticket)return send(403,{code:'DENIED'})
    if ('http://'+h.host!==origin || (h.origin && h.origin!==origin)||
      (h['sec-fetch-site'] && !['same-origin','none'].includes(h['sec-fetch-site'])) ||
      Object.keys(h).some(k=>!(owner&&k==='x-sa-owner')&&!['x-csrf-token','x-sa-display'].includes(k) && /^(x-|authorization|proxy-authorization|forwarded)/.test(k)))return send(403,{code:'DENIED'})
    const cookie=(h.cookie??'').split(/;\s*/).filter(Boolean)
    if(cookie.length>1 || (cookie.length===1 && !cookie[0].startsWith(cookieName+'=')))return send(403,{code:'DENIED'})
    const token=cookie[0]?.slice(cookieName.length+1)
    try{
      if(editable&&req.method==='GET'&&['/chat-input.mjs','/composer.mjs'].includes(req.url)){
        const file=await readFile(new URL(req.url==='/chat-input.mjs'?'./chat-input.mjs':'../web/composer.mjs',import.meta.url))
        res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8'})
        return res.end(file)
      }
      if(req.method==='GET'&&resources.has(req.url)){
        const [name,mime]=resources.get(req.url)
        const file=await readFile(new URL('../web/'+name,import.meta.url))
        res.writeHead(200,{'Content-Type':mime+'; charset=utf-8'})
        return res.end(file)
      }
      if(!req.url.startsWith('/me/v1/'))return send(404,{code:'NOT_FOUND'})
      const path=req.url.slice(6)
      const bound=!!token&&h['x-sa-display']===displayFor(token)
      if(req.method==='GET'){
        if(path==='/bootstrap')return send(200,{market:'SA',environment:'SYNTHETIC',csrf,samples,starters,notices,nameOptions,
          ...(separateMail?{mailMode:owner?'OWNER_ONE_MAIL':'SEPARATE_TEST_INBOX'}:{}),
          ...(editable?{inputMode:'LOCAL_SYNTHETIC_TEXT'}:{})})
        if(path==='/help/safety')return send(200,{chatRequired:false,contact:false,approvedDirectory:false})
        check(bound,'AUTH')
        if(path==='/state')return send(200,await engine.state(token))
        if(path==='/consents')return send(200,await engine.choices(token))
        if(path==='/age/status')return send(200,await engine.ageStatus(token))
        if(path==='/auth/devices')return send(200,await auth.devices(token))
        if(path==='/entitlements')return send(200,await engine.entitlements(token))
        if(path==='/privacy/retention')return send(200,{chatDays:30,confirmedSeparate:true,trialDays:35})
        if(path==='/usage/daily')return send(200,await engine.daily(token))
        const [,type,id,action]=path.split('/')
        if(type==='deletion-jobs'&&!action)return send(200,await engine.job(token,id))
        if(type==='complaints'&&!action)return send(200,await engine.ticket(token,id))
        if(['conversations','messages'].includes(type)&&action==='deletion-impact'){
          return send(200,await engine.previewErase(token,type==='messages'?'message':'thread',id))
        }
        if(type==='messages' && action==='memory-references')return send(200,await engine.evidence(token,id))
        if(type==='relationship-assets' && action==='deletion-impact')return send(200,await engine.impact(token,id))
        if(type==='turns' && !action)return send(200,await engine.status(token,id))
        return send(404,{code:'NOT_FOUND'})
      }
      const purpose=req.method==='PUT'&&path.match(/^\/consents\/(SERVICE|MEMORY|ANALYTICS)$/)?.[1]
      const privacy=req.method==='PUT'&&path==='/device/privacy'
      if(!purpose&&!privacy&&!['POST','DELETE'].includes(req.method))return send(405,{code:'METHOD'})
      if(h.origin!==origin||h['x-csrf-token']!==csrf)return send(403,{code:'DENIED'})
      const key=h['idempotency-key']
      check(idValid(key))
      // Escaped astral characters may take twelve ASCII bytes per point in JSON.
      const b=await parse(req,editable&&/^\/conversations\/[a-f0-9-]+\/messages$/.test(path)?50000:20000)
      const anonymous=['/auth/email-sessions','/rights/receipt-lookup','/rights/requests','/rights/requests/status'].includes(path)
        || (path==='/auth/email-challenges'&&!b.reauth)
      if(!anonymous)check(bound,'AUTH')
      if(privacy){
        check(Object.keys(b).every(k=>k==='shared'||k==='reauth'))
        return send(200,await auth.setShared(token,b.shared,b.reauth))
      }
      if(purpose){
        check(!Object.hasOwn(b,'purpose'))
        return send(200,await engine.write(token,'consent',{...b,purpose},key))
      }
      const style=path.match(/^\/conversations\/([a-f0-9-]+)\/temporary-style$/)
      if(style){
        check(b.thread===undefined)
        return send(200,await engine.write(token,req.method==='DELETE'?'endTemporary':'temporary',{...b,thread:style[1]},key))
      }
      if(req.method==='DELETE'){
        if(b.scope==='message'&&path==='/messages/'+b.id || b.scope==='thread'&&path==='/conversations/'+b.id)
          return send(202,await engine.write(token,'erase',b,key))
        if(path==='/relationship-assets/'+b.id)return send(202,await engine.write(token,'delete',b,key))
        return send(404,{code:'NOT_FOUND'})
      }
      if(path==='/interaction-activity/heartbeat'){
        check(req.method==='POST')
        return send(200,await engine.heartbeat(token,b))
      }
      if(path==='/interaction-activity/reminders/ack'){
        check(req.method==='POST')
        return send(200,await engine.acknowledgeBreak(token,b))
      }
      const restore=path.match(/^\/characters\/([a-f0-9-]+)\/persona-versions\/([1-9][0-9]{0,9})\/restore$/)
      if(restore){
        check(Object.keys(b).every(k=>['expected','confirmed','reason'].includes(k)))
        return send(200,await engine.write(token,'restore',{...b,character:restore[1],version:Number(restore[2])},key))
      }
      if(path==='/age/appeals'){
        check(Object.keys(b).length===0)
        return send(202,await engine.write(token,'complaint',{category:'AGE_APPEAL'},key))
      }
      if(path==='/auth/email-challenges'){
        check(!settlementError,'UNAVAILABLE')
        check(Object.keys(b).every(k=>['email','reauth'].includes(k)||(separateMail&&k==='locale')))
        check(!Object.hasOwn(b,'reauth')||typeof b.reauth==='boolean')
        if(b.reauth)check(token,'AUTH')
        if(separateMail){
          const locale=Object.hasOwn(b,'locale')?b.locale:'ar-SA'
          if(owner){
            check(!b.reauth,'OWNER_USED')
            check(['ar-SA','en'].includes(locale))
            const alias=owner.alias(b.email)
            // Reopening the login page must not replace the only outstanding code.
            ownerRequest??=auth.challenge(alias,undefined,{locale,key,source:req.socket.remoteAddress})
            const result=await ownerRequest
            const row=await one(stores.identity,`select outcome,can_verify,consumed,attempts from sa.mail_attempts
              left join sa.challenges using(id) where id=$1`,[result.id])
            check(row?.outcome!=='REJECTED','OWNER_REJECTED')
            check(row?.outcome==='ACCEPTED','OWNER_UNKNOWN')
            check(row.can_verify&&!row.consumed&&row.attempts<5&&result.expires>Date.now(),'OWNER_USED')
            return send(200,result)
          }
          return send(200,await auth.challenge(b.email,b.reauth?token:undefined,{locale,key,source:req.socket.remoteAddress}))
        }
        const record=await auth.challenge(b.email,b.reauth?token:undefined)
        const email=b.email.toLowerCase(),labCode=codes.get(email)
        codes.delete(email)
        // In-memory mailbox of the isolated five synthetic users. Never mounted in a public server.
        return send(200,{...record,labCode})
      }
      if(['/auth/email-sessions','/auth/reauth','/privacy/unlock','/auth/refresh'].includes(path)){
        if(owner&&path!=='/auth/refresh'){
          check(path==='/auth/email-sessions','OWNER_USED')
          b.email=owner.alias(b.email)
        }
        if(path==='/auth/refresh')check(Object.keys(b).length===0)
        const proof=path==='/auth/refresh'?await auth.refresh(token):
          path==='/privacy/unlock'?await auth.unlock(b,token):
          path==='/auth/reauth'?await auth.reauthenticate(b,token):await auth.login(b)
        res.setHeader('Set-Cookie',sessionCookie(proof.token))
        return send(201,{next:'STATE',reauth:proof.reauth,display:displayFor(proof.token)})
      }
      if(path==='/auth/logout'){
        check(Object.keys(b).every(k=>k==='scope'||k==='reauth'))
        const result=await auth.logout(token,b.scope,b.reauth,key)
        res.setHeader('Set-Cookie',sessionCookie(''))
        return send(200,result)
      }
      if(path==='/privacy/lock'){await auth.lock(token);return send(200,{locked:true})}
      const match=path.match(/^\/conversations\/([a-f0-9-]+)\/messages$/)
      if(match){
        check((editable||samples.some(pair=>pair.includes(b.text))||starters.some(pair=>pair.includes(b.text))) && b.thread===undefined)
        if(editable)check(b.id===key,'KEY_CONFLICT')
        const result=await engine.send(token,{...b,thread:match[1]})
        if(result.state==='UNKNOWN')return send(409,{...result,code:'MEMORY_TURN_RECONCILIATION_REQUIRED'})
        if(['RESERVED','DISPATCHED'].includes(result.state))return send(409,{...result,code:'MEMORY_TURN_IN_PROGRESS'})
        return send(200,result)
      }
      if(path==='/data-exports')return send(201,{grant:await engine.createExport(token,b.reauth)})
      if(path==='/data-exports/download')return send(200,await engine.download(token,b.grant))
      if(path==='/account-deletion-challenges'){
        check(Object.keys(b).every(k=>['reauth','locale'].includes(k)))
        return send(200,await engine.previewClose(token,b.reauth,b.locale))
      }
      if(path==='/account-deletions'){
        const accepted=await engine.close(token,b,key)
        res.setHeader('Set-Cookie',sessionCookie(''))
        return send(202,accepted)
      }
      if(path==='/rights/receipt-lookup'||path==='/rights/requests'||path==='/rights/requests/status'){
        const bucket=path==='/rights/requests'?'ASSIST':path==='/rights/receipt-lookup'?'RECEIPT':'STATUS'
        check((await one(stores.identity,'select sa.reserve_rights($1) ok',[bucket])).ok,'LIMIT')
        if(bucket==='ASSIST'){
          check(Object.keys(b).length===1)
          return send(202,await engine.anonymous(b.category))
        }
        check(Object.keys(b).length===1&&Object.hasOwn(b,'credential'),'RECEIPT')
        if(bucket==='RECEIPT')return send(200,await engine.receiptProgress(b.credential))
        return send(200,await engine.guestStatus(b.credential))
      }
      if(!actions.has(path))return send(404,{code:'NOT_FOUND'})
      return send(['/characters','/conversations'].includes(path)?201:200,await engine.write(token,actions.get(path),b,key))
    }catch(error){
      const status=failure.get(error.message)
      return send(status??503,{code:status?error.message:'UNAVAILABLE'})
    }
  })
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve))
  origin='http://127.0.0.1:'+server.address().port
  return {origin,close:async()=>{
    await new Promise(resolve=>{server.close(resolve);if(!deferred)server.closeAllConnections()})
    await Promise.all(pending)
    if(settlementError)throw Error('MAIL_SETTLEMENT')
  }}
}
