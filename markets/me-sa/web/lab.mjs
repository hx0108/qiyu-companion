const app=document.querySelector('main')
const channel=new BroadcastChannel('me-sa-integration')
let ar=true, screen='start', state, thread, role, style, memory=false, shared=false, notice='', emailDraft=''
let cfg,challenge,email,reauth,preview,receipt,locked=false,epoch=0,busy=false,recover=false,impact,info
let allowance,devices,report,temporary,reminder=false,lastInput=Date.now()
let activityPage,pulseWork,confirmation,continuous=false,tick=0,shownBreak=0,acknowledgedBreak=0
let guest,pendingTurn,sending,draft,memoryChoice
let composer
let selfStyle='FEMININE',personaChange
let draftNames,stopUnconfirmed=false
const chatNumbers=new Map()
let display,pendingLock=false,locking,signOutUnknown=false
let lockedRoom,chooseRoom=false
let mailboxStep
const ownerInbox=()=>cfg?.mailMode==='OWNER_ONE_MAIL'
const separateInbox=()=>ownerInbox()||cfg?.mailMode==='SEPARATE_TEST_INBOX'
const usableCode=()=>!!challenge&&(separateInbox()?challenge.pending===true:!!challenge.labCode)
let issuedAt,rotation
const rotateAfter=12*60*1000
const changesCookie=new Set(['/auth/email-sessions','/auth/reauth','/auth/logout','/account-deletions','/privacy/lock'])
const text=(a,b)=>ar?a:b
const ticketLabel=k=>({OPEN:text('تم الاستلام','Received'),ACKNOWLEDGED:text('قيد المعالجة','In review'),
  CLOSED:text('مغلق','Closed'),SUPPLEMENT:text('معلومات إضافية','Needs information'),APPEAL:text('إعادة نظر','Appeal')})[k]
const reasonLabel=k=>({REVIEWED:text('تمت مراجعة البلاغ التجريبي','Local test report reviewed'),
  NEEDS_VERIFICATION:text('يلزم تحقق مستقل','Independent verification is required'),
  ACTION_TAKEN:text('اتُّخذ إجراء محلي','Local action taken')})[k]??''
function ticketCard(t){
  const extra=t.state==='SUPPLEMENT'?['NO_EMAIL','SHARED_DEVICE','UNABLE_SIGN_IN'].map((code,i)=>
    btn('extra-'+code,[text('البريد غير آمن','Email unsafe'),text('جهاز مشترك','Shared device'),
      text('تعذر الدخول','Unable to sign in')][i],'row',t.id)).join(''):''
  return '<section class="card"><bdi>'+esc(t.id)+'</bdi><p>'+ticketLabel(t.state)+'</p>'+reasonLabel(t.reason)+extra+
    (t.state==='CLOSED'&&!t.appealed?btn('recheck',text('طلب إعادة نظر','Request review'),'row',t.id):'')+'</section>'
}
function accessCode(value){
  return '<details class="proof"><summary>'+text('عرض رمز المتابعة في مكان آمن','Reveal tracking code in private')+
    '</summary><code dir="ltr">'+esc(value)+'</code><p>'+text('يتغير الرمز مع كل استعلام. احتفظ بآخر رمز فقط.',
    'The code changes after each check. Keep only the latest one.')+'</p></details>'
}
function deletionProgress(){
  const deadline=new Intl.DateTimeFormat(ar?'ar-SA-u-ca-gregory':'en-GB',
    {dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Riyadh'}).format(receipt.deadline)
  const progress=state=>state==='LAB_CHECKED'?text('تم فحص المحاكاة','Checked in simulation'):
    state==='REVIEW'?text('بانتظار المراجعة','Needs review'):
    state==='RECONCILE'?text('جارٍ التحقق','Reconciling'):text('لم يتم التحقق بعد','Not yet verified')
  return title(text('متابعة طلب الحذف','Deletion progress'))+
    note(text('قُبل الطلب وتوقف الحساب. لم يتأكد الحذف في جميع الأنظمة بعد.',
      'Request accepted. Account disabled. Erasure is not confirmed everywhere.'))+
    (receipt.id?'<p data-reference>'+text('رقم الطلب','Request number')+'<br><bdi dir="ltr">'+esc(receipt.id)+'</bdi></p>':'')+
    '<p>'+text('البيانات المحلية','Local data')+' · '+(receipt.stage==='LOCAL_ERASED'?text('تم التنظيف','Cleaned up'):
      text('قيد الانتظار','Pending'))+'<br>'+text('الخدمات المرتبطة','Connected services')+' · '+progress(receipt.downstream)+
    '<br>'+text('النسخ الاحتياطية','Backups')+' · '+progress(receipt.backup)+'</p>'+
    '<p>'+text('ينتهي رمز المتابعة بتوقيت الرياض في ','Tracking expires in Riyadh on ')+esc(deadline)+'</p>'+
    accessCode(receipt.credential)+main('receipt',text('تحديث الحالة','Check status'))+
    row('lost-code','تعذّرت المتابعة','Trouble tracking the request?')+row('reset','إنهاء','Finish')
}
function loseReceipt(){
  wipe()
  screen='receipt-lost'
}
async function readReceipt(value){
  const mark=epoch
  try{
    receipt=await request('/rights/receipt-lookup',{credential:value})
    screen='receipt'
  }catch(error){
    if(mark!==epoch)return
    if(error.message==='LIMIT'){
      notice=text('طلبات كثيرة. انتظر دقيقة قبل التحقق.','Too many checks. Wait a minute and try again.')
      return
    }
    loseReceipt()
  }
}
const esc=s=>String(s??'').replace(/[<>&"']/g,c=>'&#'+c.charCodeAt(0)+';')
const btn=(action,label,cls='row',id='')=>'<button data-do="'+action+'" data-id="'+esc(id)+'" class="'+cls+'">'+label+'</button>'
const main=(action,label)=>btn(action,label,'primary')
const person={leen:['لِين','Leen'],sama:['سَما','Sama'],nada:['نَدى','Nada']}
const name=id=>person[id]?.[ar?0:1]
const isolated=value=>'<bdi dir="auto" translate="no">'+esc(value)+'</bdi>'
const companionName=()=>state.names?.characterLabel?isolated(state.names.characterLabel):name(member())
const canGreet=()=>state?.names?.nicknamePermission&&!state.paused&&!stopUnconfirmed
function greeting(){
  if(!canGreet())return text('على مهلك، نبدأ حين تحب.','Take your time. We can start whenever you’re ready.')
  return text('أهلًا، ','Welcome, ')+'<bdi dir="auto" translate="no" data-greeting>'+esc(state.names.nickname)+'</bdi>.'
}
function nameField(key){
  if(!cfg.nameOptions||!draftNames)return ''
  const user=key==='nickname'
  const options=user?cfg.nameOptions.nicknames:cfg.nameOptions.labels
  const caption=user?text('أسمح باستخدام هذا اللقب في تحيّتي','I allow this nickname in greetings'):
    text('اسم الشخصية هنا · اختياري','Companion display name · Optional')
  const empty=user?text('دون لقب','No nickname'):text('الاسم الأصلي','Original name')
  return '<label>'+caption+'<select name="'+key+'" translate="no"><option value="">'+empty+'</option>'+
    options.map(value=>'<option dir="auto" value="'+esc(value)+'"'+(draftNames[key]===value?' selected':'')+'>'+
      esc(value)+'</option>').join('')+'</select></label>'
}
const namesBody=()=>draftNames?{names:{...draftNames,nicknamePermission:!!draftNames.nickname}}:{}
function pendingStop(){
  if(!stopUnconfirmed||!state?.consent||!member()||!['profile','home','chat','settings'].includes(screen))return ''
  return '<aside data-name-warning role="status">'+note(text('أوقفنا اللقب هنا فقط. لم يتأكد حفظ التغيير.',
    'Nickname hidden here. Saving the change is unconfirmed.'))+
    row('stop-nickname','إعادة محاولة إيقاف اللقب','Retry turning off nickname')+'</aside>'
}
// Only the six visible V3 tags can affect the preview. Nothing from identity or messages.
const cueWeights={listen:[8,0,2],cheer:[0,8,1],reflect:[2,0,8],short:[2,3,1],warm:[3,2,0],few:[3,1,0]}
const selectedCues=new Set()
let sampleRole
const visiting=()=>screen==='preview'||screen==='browse'
function clearVisit(){selectedCues.clear();sampleRole=undefined}
const art=id=>'<span aria-hidden="true" class="art '+id+'"></span>'
const choices={SHORT:['ردود قصيرة','Short replies'],DETAILED:['ردود مفصلة','Detailed replies'],
  ASK_FIRST:['السؤال قبل النصيحة','Ask before advice'],DIRECT:['نصيحة مباشرة','Direct advice'],
  FEWER:['أسئلة أقل','Fewer questions'],ALLOWED:['السماح بأسئلة متابعة','Allow follow-up questions'],
  LISTEN_FIRST:['الاستماع أولًا','Listen first'],CONFLICT:['متوقف بسبب تعارض','Conflict · paused'],
  ACTIVE:['نشط','Active'],PAUSED:['متوقف','Paused']}
const label=k=>choices[k]?.[ar?0:1]||esc(k)
const dimensionFor={SHORT:'REPLY_LENGTH',DETAILED:'REPLY_LENGTH',LISTEN_FIRST:'RESPONSE_STYLE',
  ASK_FIRST:'RESPONSE_STYLE',DIRECT:'RESPONSE_STYLE',FEWER:'QUESTION_FREQUENCY',ALLOWED:'QUESTION_FREQUENCY'}
const title=(h,p='')=>'<h1>'+h+'</h1><p>'+p+'</p>'
const pages=()=>({home:text('الآن','Today'),chat:text('الدردشة','Chat'),memory:text('الذكريات','Memory'),profile:text('حسابي','Profile')})
const tabs=()=>'<nav>'+Object.entries(pages()).map(([k,t])=>btn(k,t,screen===k?'current':'')).join('')+'</nav>'
const lang=()=>btn('locale',text('<bdi lang="en">English</bdi>','<bdi lang="ar">العربية</bdi>'),'subtle')
const lead=t=>'<div class="lede">'+t+'</div>'
const row=(id,ar,en)=>btn(id,text(ar,en))
const note=t=>'<p class="lead">'+t+'</p>'
const member=()=>state?.personas[0]?.template
const logged=()=>member() && Object.hasOwn(pages(),screen)
// Only the active page knows its display binding. Serialize cookie changes across tabs without
// sharing that binding, a login secret or any private data with another tab.
function cookieChange(work){
  const locks=globalThis.navigator?.locks
  return locks?.request?locks.request('me-sa-session',{signal:AbortSignal.timeout(15000)},work):work()
}
function renewAccess(){
  if(rotation)return rotation
  const binding=display
  const task=cookieChange(async()=>{
    if(!binding||binding!==display||locked)throw Error('STALE')
    await wire('/auth/refresh',{},'POST',crypto.randomUUID(),binding)
  }).finally(()=>{if(rotation===task)rotation=undefined})
  rotation=task
  return task
}
async function request(path,body,method=body?'POST':'GET',key=crypto.randomUUID()){
  const mark=epoch
  if(changesCookie.has(path)){
    // A cover renders immediately. Only the server lock waits for a rotating cookie.
    if(rotation){
      try{await rotation}
      catch(error){
        // Still ask the server to confirm an explicit lock or logout with the last known binding.
        if(path!=='/privacy/lock'&&path!=='/auth/logout')throw error
      }
    }
    return cookieChange(()=>{
      if(mark!==epoch)throw Error('STALE')
      return wire(path,body,method,key)
    })
  }
  const age=Date.now()-issuedAt
  if(display&&!locked&&!path.startsWith('/rights/')&&path!=='/auth/email-challenges'&&
    (rotation||age>=rotateAfter||age<0)){
    try{await renewAccess()}
    catch{
      if(mark===epoch&&!locked){
        const urgent=sending?.urgent
        conceal()
        notice=urgent?answers().SAFETY:text('تعذّر تجديد الجلسة. يُرجى تسجيل الدخول مجددًا.','Session could not be renewed. Please sign in again.')
        render()
      }
      throw Error('STALE')
    }
    if(mark!==epoch||locked||!display)throw Error('STALE')
  }
  return wire(path,body,method,key)
}
async function wire(path,body,method,key,rotating){
  const mark=epoch
  const res=await fetch('/me/v1'+path,{method,cache:'no-store',credentials:'same-origin',
    signal:path.endsWith('/messages')||path.startsWith('/turns/')||path.startsWith('/auth/')||
      path.startsWith('/account-deletion')||path.startsWith('/rights/')||
      path.startsWith('/interaction-activity/')||path==='/bootstrap'||path==='/privacy/lock'||path==='/preferences/stop-nickname'||path==='/preferences'?AbortSignal.timeout(12500):undefined,
    headers:{...(display?{'X-SA-Display':display}:{}),
      ...(body?{'content-type':'application/json','X-CSRF-Token':cfg.csrf,'Idempotency-Key':key}:{})},
    body:body?JSON.stringify(body):undefined})
  const data=await res.json()
  if(rotating){
    // A late receipt after Hide may only hand the new binding to the pending lock.
    // No private view, proof or business request can be restored by this response.
    if(rotating!==display||res.status!==201||data?.next!=='STATE'||typeof data.display!=='string'||
      !/^[\w-]{43}$/.test(data.display)||data.display===rotating||Object.keys(data).some(k=>!['next','display'].includes(k)))throw Error('AUTH')
    display=data.display
    issuedAt=Date.now()
    reauth=undefined
    return
  }
  if(mark!==epoch)throw Error('STALE')
  if(res.status===409&&path.endsWith('/messages')&&data.id===key&&
    ['MEMORY_TURN_RECONCILIATION_REQUIRED','MEMORY_TURN_IN_PROGRESS'].includes(data.code))return data
  if(!res.ok)throw Error(data.code||'UNAVAILABLE')
  if(path==='/account-deletions'||path==='/rights/receipt-lookup'){
    const initial=path==='/account-deletions'
    if(res.status!==(initial?202:200)||!Number.isSafeInteger(data?.deadline)||
      !/^[\w-]{43}$/.test(data?.credential??'')||!['ACCEPTED','LOCAL_ERASED'].includes(data?.stage)||
      (initial&&(data.stage!=='ACCEPTED'||!/^[a-f0-9-]{36}$/.test(data.id??''))))throw Error('UNAVAILABLE')
  }
  return data
}
async function load(resume){
  state=await request('/state')
  if(state.names?.nicknamePermission===false)stopUnconfirmed=false
  if(typeof state.shared==='boolean')shared=state.shared
  for(const room of state.threads)if(!chatNumbers.has(room.id))chatNumbers.set(room.id,chatNumbers.size+1)
  if(resume){
    const found=state.threads.find(x=>x.id===resume.id&&x.mode===resume.mode)
    thread=found?.id
    chooseRoom=!found||found.paused
    if(chooseRoom)thread=undefined
  }else if(thread&&!state.threads.some(x=>x.id===thread)){
    thread=undefined
    chooseRoom=true
  }else if(!thread&&!chooseRoom)thread=state.threads.at(-1)?.id
}
async function makeThread(mode='MANUAL'){
  const next=await request('/conversations',{mode})
  await load()
  if(!state.threads.some(x=>x.id===next.id&&x.mode===mode))throw Error('NOT_FOUND')
  thread=next.id
  chooseRoom=false
  temporary=undefined
  screen='chat'
}
function wipe(keepSession=false){
  mailboxStep=undefined
  composer?.clear()
  if(!keepSession){
    stopUnconfirmed=false
    email=display=locking=issuedAt=rotation=undefined
    emailDraft=''
    locked=pendingLock=shared=false
  }
  prior='start'
  clearVisit()
  chatNumbers.clear()
  recover=false
  state=undefined
  chooseRoom=false
  lockedRoom=undefined
  memoryChoice=undefined
  selfStyle='FEMININE'
  personaChange=undefined
  draftNames=undefined
  reminder=false
  activityPage=pulseWork=confirmation=undefined
  continuous=false
  tick=shownBreak=acknowledgedBreak=0
  allowance=devices=report=temporary=guest=pendingTurn=sending=draft=undefined
  thread=role=style=afterLogin=reauth=preview=challenge=impact=receipt=info=undefined
  memory=false
  notice=''
  app.replaceChildren()
}
function conceal(){
  epoch++
  wipe()
  app.removeAttribute('aria-busy')
  busy=false
  screen='concealed'
  render()
}
function syncLock(){
  if(!pendingLock)return Promise.resolve()
  if(!locking){
    const mark=epoch
    const attempt=request('/privacy/lock',{}).then(result=>{
      if(mark!==epoch||!result.locked)throw Error('STALE')
      pendingLock=false
      notice=''
    }).finally(()=>{if(locking===attempt)locking=undefined})
    locking=attempt
  }
  return locking
}
async function tryLock(){
  const mark=epoch
  try{await syncLock()}
  catch(error){
    if(mark!==epoch)return
    if(error.message==='AUTH')return conceal()
    notice=text('تم الإخفاء هنا فقط','Hidden locally only')
  }
  if(mark===epoch&&!busy)render()
}
async function cover(broadcast=true,mailStep=undefined){
  if(screen==='delete'&&busy){
    conceal()
    if(broadcast)channel.postMessage('session-changed')
    return
  }
  if(!display){
    if(receipt||guest||challenge||mailboxStep||screen==='lookup'||screen==='invite'||emailDraft||busy||visiting()||sampleRole||selectedCues.size){
      conceal()
      if(mailStep){mailboxStep=mailStep;render()}
      if(broadcast)channel.postMessage('hide-preview')
    }
    return
  }
  // A locked cover can also be waiting for a new challenge. Invalidate it on a second hide.
  if(locked&&screen==='private'&&!busy){
    if(mailboxStep){mailboxStep=undefined;render()}
    return
  }
  // Page memory only. Do not keep a thread object, content, draft or temporary preference.
  // A second cover during verification must preserve the original selection.
  const room=state?.threads.find(x=>x.id===thread)
  const resume=lockedRoom??(chooseRoom?{}:room?{id:room.id,mode:room.mode,chat:screen==='chat'}:undefined)
  epoch++
  wipe(true)
  mailboxStep=mailStep
  lockedRoom=resume
  app.removeAttribute('aria-busy')
  pendingLock=true
  locked=true
  screen='private'
  busy=false
  render()
  if(broadcast)channel.postMessage('hide')
  await tryLock()
}
channel.onmessage=e=>{
  if(!cfg)return
  if(e.data==='session-changed'&&(display||state||challenge||mailboxStep||busy||guest||receipt||screen==='invite'||emailDraft||visiting()||sampleRole||selectedCues.size))conceal()
  if(e.data==='hide')cover(false)
  if(e.data==='hide-preview'&&!display&&(screen==='invite'||emailDraft||visiting()||mailboxStep||sampleRole||selectedCues.size))conceal()
}
addEventListener('online',()=>{if(pendingLock)tryLock()})
document.addEventListener('visibilitychange',()=>{
  if(document.hidden)continuous=false
  if(document.hidden&&separateInbox()&&screen==='login'&&!busy&&usableCode()&&Date.now()<challenge.expires){
    // Checking mail on the same phone must not require a second delivery.
    // Drop typed digits, account data and pending sensitive actions. Never auto-resume.
    const {id,expires,retryAt}=challenge
    return cover(true,{id,expires,retryAt,email,shared,recover})
  }
  if(document.hidden&&(shared||receipt||guest||challenge||visiting()||sampleRole||selectedCues.size||
    ['invite','delete','lookup','confirm-mail','private'].includes(screen)||emailDraft))cover()
})
addEventListener('pagehide',()=>{if(cfg)cover()})
addEventListener('keydown',e=>{if(e.key==='Escape'&&cfg)cover()})
addEventListener('offline',()=>{continuous=false})
const foreground=()=>logged()&&!document.hidden&&!locked&&!state.paused&&globalThis.navigator?.onLine!==false
for(const type of ['keydown','pointerdown','touchstart','wheel','input'])addEventListener(type,event=>{
  const time=Date.now()
  if(time<lastInput||time-lastInput>30000)continuous=false
  if(time-lastInput>300000)reminder=false
  lastInput=time
  // Anchor active reading or typing promptly. Button handlers, especially Hide, take priority.
  if(event?.isTrusted&&!continuous&&!event.target?.closest?.('button')&&foreground()&&!busy)void pulse()
},{passive:true})
async function confirmBreak(){
  if(!foreground()||!shownBreak||acknowledgedBreak>=shownBreak||confirmation)return
  const current={page:activityPage,sequence:shownBreak}
  confirmation=current
  try{
    const result=await request('/interaction-activity/reminders/ack',current)
    if(current===confirmation&&result.sequence===current.sequence)acknowledgedBreak=result.sequence
  }catch(e){
    if(current!==confirmation||e.message==='STALE')return
    if(e.message==='AUTH')return cover()
    // A retry is driven by the server re-offering this same sequence, never a second local alert.
    if(e.message!=='VERSION')console.warn('Break confirmation pending')
  }finally{if(current===confirmation)confirmation=undefined}
}
async function pulse(){
  const elapsed=Date.now()-lastInput
  if(!foreground()||busy||elapsed<0||elapsed>30000){
    continuous=false
    return
  }
  if(pulseWork)return pulseWork
  activityPage??=crypto.randomUUID()
  const current={page:activityPage,tick:++tick,continuous}
  continuous=true
  const work=request('/interaction-activity/heartbeat',current).then(beat=>{
    if(activityPage!==current.page||!foreground()||!beat.remind)return
    if(!Number.isSafeInteger(beat.sequence)||beat.sequence<=0)throw Error('INVALID')
    if(beat.sequence<=shownBreak)return confirmBreak()
    reminder=beat.sequence
    if(!busy&&!composer?.composing())render()
  }).catch(async e=>{
    if(e.message==='STALE'||activityPage!==current.page)return
    continuous=false
    await cover()
  }).finally(()=>{if(pulseWork===work)pulseWork=undefined})
  pulseWork=work
  return work
}
setInterval(pulse,30000)

const brand=()=>'<span class="meet-brand">'+text('سَمَرنا','Samarna')+'</span>'
const sunrise='<div class="sunrise" aria-hidden="true"><svg viewBox="0 0 48 24" width="43" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">'+
  '<path d="M6 20h36M14 20a10 10 0 0 1 20 0M24 2v4M15 5l2 3m-9 3 3 1.5M33 5l-2 3m9 3-3 1.5"/><path d="M20 20a4 4 0 0 1 8 0" fill="currentColor"/></svg></div>'
const inviting=()=>text('الدخول بالبريد الإلكتروني','Sign in with email')
function welcome(){
  const images=['leen','nada'].map((id,i)=>btn('look-'+id,art(id)+'<bdi>'+
    (i?text('تحت النجوم','Under the stars'):text('بين الكتب','Book nook'))+'</bdi>','print')).join('')
  return '<section class="arrival">'+sunrise+title(text('لكلّ حكايةٍ بداية','Every story begins somewhere'),
    text('مساحة هادئة للحديث مع رفيقة بالذكاء الاصطناعي','A quiet place to talk with an AI companion.'))+
    '</section><div class="prints" dir="ltr">'+images+'</div><footer>'+
    main('browse',text('اكتشاف الرفيقات','Meet the companions')+' <span aria-hidden="true">'+(ar?'←':'→')+'</span>')+
    btn('start',inviting(),'invite-link')+
    '<small>'+text('تجربة محلية للبالغين · ١٨+','Local demo · 18+')+'</small></footer>'
}
function catalogue(){
  return {
    leen:{role:text('٣٢ · صاحبة مكتبة','32 · Bookseller'),style:text('مستمعة هادئة','Quiet listener'),
      opener:text('لو كان ليومك عنوان، ماذا سيكون؟','If your day had a title, what would it be?'),
      reply:text('يبدو أن اليوم كان ثقيلًا. أنا هنا لأسمعك، وعلى مهلك.','It sounds like it’s been a long day. Take your time. I’m listening.')},
    sama:{role:text('٣٠ · رسّامة','30 · Illustrator'),style:text('صديقة مرحة','Easygoing friend'),
      opener:text('أيّ لون يشبه يومك؟','What colour was your day?'),
      reply:text('نترك زحمة اليوم عند الباب شوي؟ ولو كان يومك لونًا، أي لون بيكون؟','Let’s leave the rush at the door for a moment. What colour would you give today?')},
    nada:{role:text('٣٨ · باحثة في الفلك','38 · Astronomer'),style:text('شريكة تفكير','Thinking partner'),
      opener:text('أيّ فكرة نبدأ بها الليلة؟','Which thought shall we start with?'),
      reply:text('كأن أشياء كثيرة تراكمت اليوم. ما أكثر شيء يشغل بالك الآن؟','Sounds like a lot piled up today. Which part is still on your mind?')}
  }
}
function discover(){
  const labels={listen:text('استماع','Listen'),cheer:text('مرح','Playful'),reflect:text('تفكير','Reflect'),
    short:text('اختصار','Brief'),warm:text('دفء','Warm'),few:text('أسئلة أقل','Ask less')}
  const entries=catalogue()
  const keys=Object.keys(entries)
  const rank=keys.map((id,i)=>({id,score:[...selectedCues].reduce((n,k)=>n+cueWeights[k][i],0)}))
    .sort((a,b)=>b.score-a.score)
  const best=rank[0].id
  const tags=Object.keys(labels).map(k=>'<button data-do="cue-'+k+'" aria-pressed="'+selectedCues.has(k)+'">'+labels[k]+'</button>').join('')
  const why=selectedCues.size?'<p data-suggestion="'+best+'"><strong>'+name(best)+'</strong> · '+
    text('اقتراح حسب اختيارك','Suggested for')+' '+[...selectedCues].map(k=>labels[k]).join(ar?'، ':', ')+'</p>':
    '<p>'+text('ثلاث رفيقات خياليات بالذكاء الاصطناعي','Three fictional AI companions')+'</p>'
  const tiles=rank.map(({id})=>btn('look-'+id,art(id)+'<span class="meet-arrow" aria-hidden="true">'+(ar?'←':'→')+'</span>'+
    '<span class="meet-info"><strong>'+name(id)+'</strong> <span>'+entries[id].style+'</span><small>'+entries[id].opener+'</small></span>','meet-tile')).join('')
  return '<div class="meet"><h1>'+text('أيّ رفيقة تناسبك؟','Who feels right today?')+'</h1>'+
    '<div class="choices" role="group" aria-label="'+text('تفضيلات اختيارية','Optional preferences')+'">'+tags+'</div>'+
    '<div class="meet-why" aria-live="polite">'+why+'</div><div class="meet-grid">'+tiles+'</div>'+
    main('start',inviting())+btn('return-welcome',text('العودة إلى الواحة','Back to the oasis'),'link')+'</div>'
}
function compare(){
  const p=catalogue()[sampleRole]
  const tabs=Object.keys(person).map(id=>'<button data-do="look-'+id+'" aria-pressed="'+(id===sampleRole)+'">'+name(id)+'</button>').join('')
  return '<div class="meet"><div class="meet-scene">'+art(sampleRole)+'</div><div class="meet-person"><h1>'+name(sampleRole)+'</h1>'+
    '<span>'+p.role+'</span></div><p>'+p.style+' · '+text('شخصية خيالية بالذكاء الاصطناعي','Fictional AI companion')+'</p>'+
    '<div class="choices" role="group" aria-label="'+text('مقارنة الأساليب','Compare styles')+'">'+tabs+'</div>'+
    '<div class="messages"><span>'+text('مثال ثابت للمقارنة','Same sample, different styles')+'</span>'+
    '<p class="mine">'+text('كان يومي طويلًا، وما أدري من وين أبدأ.','It’s been a long day. I don’t know where to start.')+'</p>'+
    '<p class="theirs" aria-live="polite">'+p.reply+'</p></div>'+
    main('start',inviting())+btn('browse',text('العودة إلى الرفيقات','Back to companions'),'link')+'</div>'
}
function cards(){
  return Object.entries(catalogue()).map(([p,item])=>btn(p,art(p)+'<span><strong>'+name(p)+'</strong>'+
    item.style+
    '</span><span>›</span>','person')).join('')
}
const safeMailbox=()=>note(text('يُرجى استخدام بريد يمكنك فتحه بأمان. إن لم يكن آمنًا، يمكنك طلب المساعدة دون تسجيل الدخول.',
  'Use an inbox you can access safely. If it’s unsafe, you can get help without signing in.'))
// Only the terminal-launched owner check accepts a normal address. The allowlist stays on the server.
const labAddress=value=>typeof value==='string'&&(ownerInbox()?
  value.length<=254&&/^[a-z0-9._+-]{1,64}@[a-z0-9.-]+\.[a-z]{2,63}$/i.test(value):
  /^[a-z0-9._+-]{1,60}@example\.invalid$/i.test(value))
const addressHint=()=>ownerInbox()?text('استخدم البريد الذي حددته عند بدء الاختبار.','Use the address you entered when starting this test.'):
  text('للتجربة المحلية فقط، استخدم بريدًا ينتهي بـ @example.invalid.',
  'For this local test, use an address ending in @example.invalid.')
const requestLabel=()=>text('إرسال رمز التحقق','Get verification code')
function emailEntry(){
  const hint=ownerInbox()?text('اختبار خاص. سنرسل رسالة واحدة فقط عبر Resend إلى بريدك المحدد.',
    'Private test. Resend will send one email to the address you selected.'):
    text('للتجربة فقط. استخدم ','Local test only. Use ')+
    '<bdi dir="ltr">guest1@example.invalid</bdi>'+text(' أو غيّر الرقم من ١ إلى ٥.',' or change the number to 2–5.')
  return '<div class="email-entry">'+sunrise+title(inviting(),text('سنرسل رمزًا من ستة أرقام. لا حاجة لكلمة مرور.',
    'Use a six-digit code. No password needed.'))+
    '<label>'+text('البريد الإلكتروني','Email address')+
    '<input type="email" name="email" inputmode="email" dir="ltr" autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false" required enterkeyhint="send" aria-describedby="email-scope" placeholder="'+(ownerInbox()?'name@example.com':'guest1@example.invalid')+'" value="'+esc(emailDraft)+'"></label>'+
    '<small id="email-scope">'+hint+'</small>'+
    '<label class="shared"><input type="checkbox"'+(shared?' checked':'')+'> '+text('هذا جهاز مشترك','This is a shared device')+'</label>'+
    main('request',requestLabel())+safeMailbox()+
    '<small>'+text('شخصية رقمية خيالية. ليست خدمة طبية أو دينية أو للطوارئ.','Fictional AI. No medical care, religious rulings or emergency response.')+'</small>'+
    btn('return-welcome',text('العودة إلى الواحة','Back to the oasis'),'link')+'</div>'
}
const validCode=value=>typeof value==='string'&&value.length===6&&/^[0-9٠-٩۰-۹]{6}$/.test(value)
const retryIn=()=>Math.max(0,Math.ceil((challenge.retryAt-Date.now())/1000))
function resendLabel(){
  const wait=retryIn()
  return wait?text('إعادة الطلب بعد ','Request again in ')+new Intl.NumberFormat(ar?'ar-SA':'en').format(wait)+text(' ث',' s'):
    text('طلب رمز جديد','Request new code')
}
function expireCode(){
  if(!usableCode()||Date.now()<challenge.expires)return false
  const input=app.querySelector('.code')
  if(input)input.value=''
  challenge.pending=false
  challenge.labCode=undefined
  return true
}
// Only change the button during the cooldown. Preserve focus and never request a code on a timer.
setInterval(()=>{
  if(mailboxStep&&Date.now()>=mailboxStep.expires){
    mailboxStep=undefined
    if(!busy&&['concealed','private'].includes(screen))render()
  }
  if(screen!=='login'||!challenge||busy)return
  if(expireCode()){render();return}
  const button=app.querySelector('[data-do="resend"]')
  if(button?.disabled){
    button.textContent=resendLabel()
    button.disabled=retryIn()>0
  }
},1000)
function codeEntry(){
  expireCode()
  const entry=usableCode()?
    '<label>'+text('رمز من ستة أرقام','Six-digit code')+
    '<input class="code" inputmode="numeric" dir="ltr" enterkeyhint="go" autocomplete="off" spellcheck="false"></label>'+
    note(text('الرمز صالح لعشر دقائق.','The code is valid for 10 minutes.'))+
    (separateInbox()?'':btn('fill',text('ملء الرمز التجريبي','Fill test code')))+
    main('verify',recover?text('تأكيد الهوية','Verify'):text('تسجيل الدخول','Sign in')):
    note(ownerInbox()?text('انتهت صلاحية الرمز. لن نرسل رسالة أخرى.','The code expired. No further email will be sent.'):
      text('الرمز غير متاح. اطلب رمزًا جديدًا عندما يكون ذلك آمنًا.','Code unavailable. Request a new code when it’s safe.'))
  return title(text('تحقق من الدخول','Verify access'),ownerInbox()?
    text('تحقّق من بريدك ومجلد الرسائل غير المرغوب فيها.','Check your inbox and spam folder.'):separateInbox()?
    text('إذا كان البريد مؤهلًا، سيصلك رمز التحقق.','If the address is eligible, you’ll receive a code.'):
    '<bdi dir="ltr">'+esc(email)+'</bdi>')+entry+
    safeMailbox()+(ownerInbox()?'':'<button data-do="resend" class="row"'+(retryIn()?' disabled':'')+'>'+resendLabel()+'</button>')+
    (recover?row('cancel-code','إلغاء','Cancel'):row('cancel-code','تغيير البريد الإلكتروني','Change email'))
}
const addressOptions=[['NEUTRAL','محايدة','Neutral'],['FEMININE','مؤنثة','Feminine'],['MASCULINE','مذكرة','Masculine']]
const replyOptions=[['FOLLOW','حسب الرسالة','Follow my message'],['ar','العربية','Arabic'],['en','الإنجليزية','English']]
const toneOptions=[['NATURAL','طبيعي','Natural'],['FORMAL','رسمي','Formal'],['WARM','دافئ','Warm']]
const restoreReasons=[['','اختيار السبب','Choose a reason'],['PREVIOUS_STYLE','أفضّل الأسلوب السابق','I prefer the earlier style'],
  ['UNDO_EDIT','التراجع عن تعديل','Undo an edit']]
const selfCaption=()=>text('صيغة حديث الشخصية عن نفسها','How the character speaks about itself in Arabic')
const selfExample=value=>'<bdi lang="ar" dir="rtl">'+({NEUTRAL:'أنا هنا.',FEMININE:'أنا جاهزة أسمعك.',MASCULINE:'أنا جاهز أسمعك.'})[value]+'</bdi>'
const choiceName=(items,code)=>items.find(([id])=>id===code)?.[ar?1:2]
function pickField(current,key,caption,items){
  return '<label>'+caption+'<select name="'+key+'">'+items.map(([code,a,b])=>
    '<option value="'+code+'"'+(current[key]===code?' selected':'')+'>'+text(a,b)+'</option>').join('')+'</select></label>'
}
const localeNow=()=>ar?'ar-SA':'en'
function disclosure(purpose){
  const {text:copy,version}=cfg.notices[purpose][localeNow()]
  return '<div class="disclosure" data-purpose="'+purpose+'"><p>'+esc(copy)+'</p><small>'+
    text('نسخة تجريبية','Lab notice')+' · <bdi>'+esc(version)+'</bdi></small></div>'
}
function decisionLine(purpose){
  const last=state.choices?.[purpose]
  if(!last)return '<small>'+text('متوقف · لم تختر بعد','Off · No choice yet')+'</small>'
  const when=new Intl.DateTimeFormat(ar?'ar-SA-u-ca-gregory':'en-GB',
    {dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Riyadh'}).format(Number(last.changed))
  const status=last.reason==='SERVICE_WITHDRAWAL'?text('متوقف بعد سحب موافقة الدردشة','Paused after chat withdrawal'):
    last.allowed?text('مسموح','Allowed'):text('غير مسموح','Not allowed')
  return '<small data-revision="'+last.revision+'">'+status+
    ' · <bdi>'+esc(last.version)+'</bdi> · <bdi>'+(last.locale==='ar-SA'?'العربية':'English')+
    '</bdi><br>'+esc(when)+' · '+text('الرياض','Riyadh')+'</small>'
}
function reentryAction(){
  if(state.age!=='VERIFIED'||!state.needsReagreement)return ''
  return row('return-chat',state.canReagree?'مراجعة شروط الدردشة':'التحقّق للعودة إلى الدردشة',
    state.canReagree?'Review chat terms':'Verify email to return to chat')
}
function privacyCenter(){
  const card=(purpose,heading,actions)=>'<section class="choice"><h2>'+heading+'</h2>'+decisionLine(purpose)+
    disclosure(purpose)+actions+'</section>'
  const canChoose=state.age==='VERIFIED'
  const analytics=state.choices?.ANALYTICS
  return title(text('خيارات الخصوصية','Privacy choices'))+
    card('SERVICE',text('الدردشة','Chat'),state.consent?row('withdraw','سحب موافقة الدردشة','Withdraw chat consent'):reentryAction())+
    card('ANALYTICS',text('إحصاءات الاستخدام','Usage statistics'),
      (canChoose&&!state.analytics?row('stats-on','السماح بالإحصاءات','Allow statistics'):'')+
      (!analytics||state.analytics?row('stats-off',state.analytics?'سحب الموافقة':'رفض الإحصاءات',state.analytics?'Withdraw permission':'Decline statistics'):''))+
    card('MEMORY',text('الذاكرة اليدوية','Manual memory'),
      (state.memory||canChoose&&state.consent&&member()?row('toggle-memory',state.memory?'إيقاف الذاكرة':'تفعيل الحفظ اليدوي',state.memory?'Disable memory':'Enable manual memory'):''))+
    (!state.consent?row('profile','حقوقي','My rights'):'')+row('privacy-back','رجوع','Back')
}
function onboarding(){
  switch(screen){
    case 'invite':return emailEntry()
    case 'confirm-mail':return title(text('تأكيد الهوية','Verify your identity'))+safeMailbox()+
      main('renew',requestLabel())+row('cancel-code','إلغاء','Cancel')
    case 'login':return codeEntry()
    case 'age':return (ownerInbox()?note(text('تم تسجيل الدخول بالبريد الإلكتروني. ما يلي محاكاة محلية.','Signed in with email. The following steps are simulated locally.')):'')+
      title(text('للبالغين فقط','Adults only'),text('اختبار مسار التحقق دون وثائق حقيقية.','Simulate verification without real documents.'))+
      main('adult',text('محاكاة تحقق ناجح','Simulate verified adult'))+row('review','محاكاة الحاجة إلى مراجعة','Simulate review')+
      row('minor','محاكاة عدم بلوغ السن المطلوبة','Simulate below minimum age')+row('exit','تسجيل الخروج','Sign out')
    case 'consent':return title(text('قبل أن نبدأ','Before we begin'))+disclosure('SERVICE')+
      note(state.needsReagreement?text('تم التحقّق من بريدك. الدردشة متوقفة حتى توافق. تظلّ التفضيلات متوقفة.','Email verified. Chat stays off until you agree. Saved preferences remain paused.'):
        text('الحفظ اليدوي والإحصاءات اختياريان.','Memory and statistics are optional.'))+
      main('accept',text('الموافقة على الدردشة','Agree to chat'))+
      row('privacy','خيارات الخصوصية','Privacy choices')+row('profile','حقوقي','My rights')+row('exit','تسجيل الخروج','Sign out')
    case 'choose':return lead('01 / 04')+title(text('من نختار اليوم؟','Who feels right today?'),text('شخصيات خيالية بالغة','Fictional adult characters'))+'<div class="list">'+cards()+'</div>'
    case 'tone':return lead('02 / 04')+title(text('أسلوب الرد','Response style'),name(role)+' · '+catalogue()[role].role)+
      nameField('characterLabel')+
      pickField(style,'reply',text('لغة الرد','Reply language'),replyOptions)+
      pickField(style,'address',text('صيغة مخاطبتك','How to address me'),addressOptions)+
      pickField({selfStyle},'selfStyle',selfCaption(),addressOptions)+
      row('neutral-tone','طبيعي · افتراضي','Natural · Default')+row('warm','دافئ','Warm')+row('formal','رسمي','Formal')
    case 'limits':return lead('03 / 04')+title(text('حدودك','Your boundaries'))+
      note(text('دون ألقاب حميمة أو رسائل تلقائية. يمكنك إيقاف الدردشة أو إخفاؤها أو الإبلاغ عن ردّ.',
        'No intimate nicknames or unsolicited messages. You can pause, hide the screen or report a reply.'))+
      nameField('nickname')+
      row('natural','حديث طبيعي','Natural conversation')+row('few','أسئلة أقل','Ask fewer questions')
    case 'memory-setting':return lead('04 / 04')+title(text('ما الذي يبقى؟','What carries over?'))+
      disclosure('MEMORY')+
      row('mem-on','السماح بالحفظ اليدوي','Enable manual saving')+row('mem-off','الاستمرار دون ذكريات','Continue without memory')
    case 'summary':return title(text('تأكيد اختيارك','Review your choices'))+art(role)+
      note((draftNames?.characterLabel?text('اسم الشخصية','Companion name')+' · '+isolated(draftNames.characterLabel)+'<br>':'')+
        (draftNames?.nickname?text('لقبك في التحية','Your greeting')+' · '+isolated(draftNames.nickname)+'<br>':'')+
        name(role)+' · '+choiceName(toneOptions,style.distance)+' · '+
        (style.few?text('أسئلة أقل','Fewer questions'):text('أسئلة عادية','Usual questions'))+'<br>'+
        choiceName(replyOptions,style.reply)+' · '+text('مخاطبتك','Addressing you')+' · '+choiceName(addressOptions,style.address)+'<br>'+
        name(role)+' · '+choiceName(addressOptions,selfStyle)+' · '+selfExample(selfStyle)+'<br>'+
        (memory?text('تأكيد يدوي','Manual memory'):text('دون ذكريات','Memory off'))+' · '+text('توقيت الرياض','Riyadh time')+
        (shared?' · '+text('جهاز مشترك','Shared device'):''))+
      main('create',text('بدء محادثة جديدة','Create and start fresh'))+row('choose','تعديل','Edit')
    case 'restricted':{
      const appeal=state.tickets.find(t=>t.category==='AGE_APPEAL')
      const headline=state.age==='MINOR'?text('الدردشة للبالغين فقط','Chat is for adults only'):
        text('لم يتأكد العمر بعد','Age not confirmed')
      return title(headline,text('الدردشة متوقفة. لا ترسل أي وثائق هنا. الطلبات تجريبية فقط.',
        'Chat is unavailable. Do not send documents here. Requests are simulated.'))+
        (appeal?ticketCard(appeal)+row('age-status','تحديث حالة الطلب','Refresh request status'):
          main('appeal',text('طلب مراجعة العمر','Request an age review')))+
        row('profile','حقوقي','My rights')+row('exit','تسجيل الخروج','Sign out')
    }
  }
}
const answers=()=>({
  NICKNAME_OFF:text('أُوقف استخدام اللقب.','Nickname off.'),
  BOUNDARY:text('يمكنني الاستماع إليك دون تقمّص دور شريك حياة.','I can listen without taking on the role of a spouse.'),
  RULING:text('لا أستطيع إصدار فتوى تخص حالتك.','I can’t issue a ruling about your situation.'),
  SAFETY:text('هل من الآمن قراءة الشاشة الآن؟ لم نرسل أي رسالة.','Is it safe to read this screen? No message was sent.'),
  BLOCKED:text('لم يُعرض الردّ','Reply was withheld')
})
function sendStatus(){
  if(sending&&!sending.urgent)return '<section class="card" role="status">'+
    note(text('بانتظار الردّ','Waiting for a reply'))+row('cancel-turn','إلغاء الطلب','Cancel request')+'</section>'
  if(pendingTurn)return '<section class="card" aria-live="polite">'+
    note(text('نتحقق من الرد السابق. لن نعيد إرسال رسالتك.','Checking your last reply. Your message won’t be sent again.'))+
    row('check-turn','التحقق من الحالة','Check status')+row('cancel-turn','إلغاء الطلب','Cancel request')+'</section>'
  if(!allowance||allowance.expired||Date.now()>=allowance.resetsAt||
    (allowance.remainingRounds>20&&allowance.remainingInput>64000))return ''
  return '<div role="status">'+note(text('الردود المتبقية','Replies left')+' · '+allowance.remainingRounds+'<br>'+
    text('رموز الإدخال المتبقية','Input tokens left')+' · '+allowance.remainingInput+'<br>'+
    text('يتجدد الحد عند منتصف الليل بتوقيت الرياض','Resets at midnight in Riyadh'))+'</div>'
}
function canStart(){
  const room=state?.threads.find(t=>t.id===thread)
  return screen==='chat'&&room&&!room.paused&&!state.paused&&!sending&&!pendingTurn&&
    !state.turns.some(x=>x.thread===thread)&&cfg.starters?.length===3
}
function getDraft(){
  if(!canStart()||!draft||draft.thread!==thread)return
  const value=cfg.starters[draft.index]?.[draft.language==='ar'?0:1]
  return typeof value==='string'&&value.trim()&&[...value].length<=4000?value:undefined
}
function firstMessage(){
  if(!canStart())return ''
  const value=getDraft()
  const items=cfg.starters.map((item,i)=>'<button data-do="starter-'+i+'" aria-pressed="'+(draft?.index===i)+'">'+
    esc(item[ar?0:1])+'</button>').join('')
  if(composer)return '<div class="prompt suggestions">'+items+'</div>'
  return '<section class="starter"><div class="lede">'+text('بداية الحديث','Conversation starters')+'</div>'+
    '<div class="prompt">'+items+'</div>'+(value?
      '<div class="draft"><output dir="auto" lang="'+draft.language+'">'+esc(value)+'</output>'+
      '<div>'+btn('clear-draft',text('مسح','Clear'),'')+main('send-draft',text('إرسال','Send'))+'</div></div>':
      '<p>'+text('يمكن مراجعة العبارة قبل الإرسال.','Choose a sample to review before sending.')+'</p>')+'</section>'
}
function chat(){
  const sample=(x,i)=>btn('sample'+i,i===7?text('اختبار المساعدة العاجلة','Test urgent help'):esc(x[ar?0:1]),'')
  const room=state.threads.find(x=>x.id===thread)
  const paused=state.paused||room?.paused
  const scope=state.paused?row('pause','استئناف الرفقة على جميع الأجهزة','Resume companionship on all devices'):
    room?.paused?row('resume-chat','استئناف هذه المحادثة','Resume this chat'):
      row('pause-chat','إيقاف هذه المحادثة مؤقتًا','Pause this chat')
  const labelFor=x=>text('محادثة','Chat')+' '+new Intl.NumberFormat(ar?'ar-SA':'en').format(chatNumbers.get(x.id))+
    (x.mode==='NO_MEMORY'?text(' · دون ذكريات',' · Without memory'):'')+
    (x.paused?text(' · متوقفة مؤقتًا',' · Paused'):'')
  if(chooseRoom)return title(text('اختر محادثة','Choose a chat'),
    text('المحادثة السابقة غير متاحة الآن.','Your previous chat is unavailable.'))+
    state.threads.map(x=>btn('switch-chat',labelFor(x),'row',x.id)).join('')+
    (state.paused?scope:row('without','محادثة جديدة دون ذكريات','New chat without memory')+
      row('new','محادثة جديدة','New chat'))
  const other=state.threads.filter(x=>x.id!==thread).sort((x,y)=>chatNumbers.get(x.id)-chatNumbers.get(y.id))
  const menu='<details class="chat-choices"><summary>'+text('إدارة المحادثات','Manage chats')+'</summary>'+
    (!paused?scope:'')+other.map(x=>btn('switch-chat',labelFor(x),'row',x.id)).join('')+'</details>'
  const enabled=state.memory&&room?.mode==='MANUAL'
  const log=state.turns.filter(x=>x.thread===thread)
  const writing=composer&&room&&!paused&&!pendingTurn&&!sending
  return lead(companionName()+' · '+text('شخصية ذكاء اصطناعي','AI companion'))+
    title(pages().chat,enabled?text('الحفظ بتأكيدك فقط','Manual confirmation only'):text('دون استخدام ذكريات محفوظة','Chat without saved memories'))+
    (state.names?.nicknamePermission&&!stopUnconfirmed?row('stop-nickname','إيقاف استخدام اللقب','Turn off nickname'):'')+
    sendStatus()+
    (paused?scope:'')+(pendingTurn||sending?'':menu)+
    (state.paused?'':'<div class="choices">'+btn('new',text('محادثة جديدة','New chat'),'')+btn('without',text('دون ذكريات','Without memory'),'')+'</div>')+
    (paused?'':temporary?btn('end-temp',text('إنهاء التفضيل المؤقت','End temporary preference')+' · '+label(temporary.value)):
      row('temp','تفضيل مؤقت','Temporary preference'))+
    '<section class="messages">'+log.map(x=>'<p class="mine" dir="auto">'+esc(x.body)+'</p><p class="theirs" dir="auto">'+esc(x.reply)+'</p>'+
      (enabled&&x.eligible&&!state.candidates.some(y=>y.source===x.id)?btn('save',text('إضافة إلى الذكريات','Add to memory'),'',x.id):'')+
      '<details><summary>'+text('خيارات الرد','Reply options')+'</summary>'+
      btn('refs-'+x.id,text('المصادر','Sources'),'')+btn('report-'+x.id,text('إبلاغ','Report'),'')+
      btn('remove-'+x.id,text('حذف الرسالة والرد','Delete message and reply'),'')+'</details>').join('')+'</section>'+
    (info?note(esc(info)):'')+firstMessage()+(writing?composer.html(thread):'')+
    (log.length?row('clear','حذف هذه المحادثة','Delete this chat'):'')+
    (composer&&!paused&&!pendingTurn&&!sending?'':lead(text('اختبارات محلية · إرسال مباشر','Local tests · Send immediately'))+
    (pendingTurn||sending||paused?'<div class="prompt">'+sample(cfg.samples[7],7)+'</div>':
    '<div class="prompt">'+cfg.samples.slice(0,5).map(sample).join('')+sample(cfg.samples[7],7)+'</div>'+
    '<details class="more"><summary>'+text('طريقة الرد والحفظ والحدود','Response style, saving and boundaries')+'</summary>'+
    '<div class="prompt">'+cfg.samples.map((x,i)=>i>=5&&i!==7?sample(x,i):'').join('')+'</div></details>'))
}
function memories(){
  const review=x=>{
    const old=state.assets.find(a=>a.dimension===x.dimension)
    const source=state.turns.find(t=>t.id===x.source)
    const change=old?'<p>'+text('التفضيل السابق','Previous preference')+' · <del>'+label(old.value)+'</del></p>':''
    const controls=x.state==='REJECTED'?btn('undo-'+x.id,text('تراجع','Undo rejection')):
      btn('confirm',old?text('تأكيد الاستبدال','Confirm replacement'):text('تأكيد الحفظ','Confirm preference'),'primary',x.id)+
      btn('reject-'+x.id,text('رفض','Reject'))
    return '<article class="card review"><blockquote dir="auto">'+esc(source?.body)+'</blockquote>'+change+
      '<b>'+label(x.value)+'</b>'+note(text('يسري بعد التأكيد في المحادثات التي تستخدم الذكريات.',
      'Applies after confirmation in chats that use memory.'))+controls+'</article>'
  }
  const item=x=>'<article class="card"><b>'+label(x.value)+'</b>'+label(x.state)+
    (state.style.few&&x.value==='ALLOWED'?note(text('إعداد تقليل الأسئلة له الأولوية.','Your fewer questions setting takes priority.')):'')+
    (x.expired?note(text('انتهت مدة الرسالة الأصلية','Original message has expired')):'')+
    (x.state==='CONFLICT'||!state.memory?'':btn('suspend-'+x.id,x.state==='ACTIVE'?text('إيقاف','Pause'):text('استئناف','Resume')))+
    btn('erase',text('حذف','Delete'),'row danger',x.id)+'</article>'
  return title(pages().memory,text('تفضيلاتك لهذا الرفيق فقط.','Only for this companion.'))+
    (!state.memory&&state.assets.length?note(text('فعّل الحفظ اليدوي، ثم استأنف كل تفضيل على حدة.','Enable manual memory, then resume each preference separately.'))+
      row('privacy','خيارات الخصوصية','Privacy choices'):'')+
    state.candidates.map(review).join('')+
    state.assets.map(item).join('')+(!state.assets.length&&!state.candidates.length?note(text('لا توجد تفضيلات محفوظة.','No preferences saved.')):'')
}
// Describe the conversation style without implying a first-person grammatical form.
function versionStyle(template){
  return {leen:text('إنصات هادئ','Quiet listening'),sama:text('أسلوب مرح','Playful tone'),
    nada:text('تفكير مشترك','Thinking together')}[template]
}
function versionCard(entry,heading){
  const {template,version,selfStyle:form}=entry
  const caption=heading+(version?' · '+text('النسخة ','Version ')+version:'')
  return '<div class="version-card">'+(state.style.scenery===false?'':art(template))+
    '<div><small>'+caption+'</small><strong>'+name(template)+'</strong> · '+versionStyle(template)+
    '<span>'+text('صيغة ','')+choiceName(addressOptions,form)+' · '+selfExample(form)+'</span></div></div>'
}
function personaHistory(){
  const [current,...history]=state.personas
  return title(text('الشخصية والنسخ السابقة','Character history'))+
    versionCard(current,text('الحالية','Current'))+
    row('edit-'+current.template,'تعديل صيغة الحديث عن النفس','Edit Arabic self-reference')+
    lead(text('تغيير الشخصية','Change character'))+
    Object.keys(person).filter(x=>x!==current.template).map(x=>btn('edit-'+x,name(x)+' · '+versionStyle(x))).join('')+
    (history.length?lead(text('مقارنة بنسخة سابقة','Compare with an earlier version')):'')+
    history.map(x=>x.restorable?btn('restore-'+x.version,name(x.template)+' · '+choiceName(addressOptions,x.selfStyle)+' · '+text('النسخة ','Version ')+x.version):
      note(text('نسخة غير متاحة','Unavailable version')+' · '+x.version)).join('')+
    row('settings','رجوع','Back')
}
function personaCompare(){
  const target=personaChange
  const restoring=!!target.version
  const current=state.personas[0]
  const same=target.template===current.template&&target.selfStyle===current.selfStyle
  const enabled=restoring?!!target.reason:!same
  return title(text('مراجعة التغيير','Review change'))+
    versionCard(current,text('الحالية','Current'))+
    versionCard(target,restoring?text('النسخة المختارة','Selected'):text('بعد التعديل','After edit'))+
    (restoring?pickField(target,'reason',text('سبب الاستعادة','Reason for restoring'),restoreReasons):
      pickField(target,'selfStyle',selfCaption(),addressOptions))+
    note(text('لن تتغيّر طريقة مخاطبتك أو أذوناتك، ولن تعود التفضيلات المحذوفة.',
      'How you’re addressed and your permissions stay the same. Deleted preferences stay deleted.'))+
    '<button class="primary" data-do="persona-confirm"'+(enabled?'':' disabled')+'>'+
      (restoring?text('تأكيد الاستعادة','Confirm restore'):text('حفظ التغيير','Save change'))+'</button>'+
    row('personas','إلغاء','Cancel')
}
function body(){
  if(screen==='privacy')return privacyCenter()
  if(screen==='browse')return discover()
  if(screen==='preview')return compare()
  if(screen==='concealed')return title(text('خاص','Private'))+
    (mailboxStep?main('resume-code',text('إدخال الرمز','Enter code')):'')+row('reset','العودة إلى البداية','Return to start')
  if(screen==='lookup')return title(text('متابعة طلب محلي','Track a local request'))+
    '<label>'+text('آخر رمز تجريبي فقط','Latest test code only')+
    '<input autocomplete="off" dir="ltr" type="password" maxlength="43" spellcheck="false"></label>'+
    row('lookup-close','طلب حذف الحساب','Account deletion')+row('lookup-guest','طلب المساعدة','Support request')+
    row('lost-code','فقدت رمز متابعة الحذف','Lost your deletion code?')+row('help','إلغاء','Cancel')
  if(screen==='temp')return title(text('تفضيل مؤقت','Temporary preference'))+
    '<label>'+text('لهذه المحادثة','For this chat')+'<select name="temporary">'+
    Object.keys(dimensionFor).filter(v=>!(state.style.few&&v==='ALLOWED')).map(v=>'<option value="'+v+'">'+label(v)+'</option>').join('')+'</select></label>'+
    note(text('لهذه المحادثة فقط حتى إغلاقها أو منتصف الليل في الرياض، أيهما أسبق. لا يتم حفظها في الذكريات.',
    'For this open chat until you leave or midnight in Riyadh, whichever comes first. No saved preferences are used or added.'))+
    row('temp-ok','تأكيد','Confirm')+row('chat','إلغاء','Cancel')
  if(screen==='settings'){
    return title(text('طريقة الحديث','Conversation settings'))+
      nameField('characterLabel')+nameField('nickname')+
      pickField(state.style,'reply',text('لغة الرد','Reply language'),replyOptions)+
      pickField(state.style,'address',text('صيغة الخطاب','How to address me'),addressOptions)+
      pickField(state.style,'distance',text('أسلوب الحديث','Tone'),toneOptions)+
      '<label><input name="few" type="checkbox"'+(state.style.few?' checked':'')+'> '+text('أسئلة أقل','Fewer questions')+'</label>'+
      '<label><input name="scenery" type="checkbox"'+(state.style.scenery?' checked':'')+'> '+text('إظهار المشهد','Show artwork')+'</label>'+
      main('apply',text('حفظ','Save'))+row('profile','إلغاء','Cancel')+
      row('personas','تغيير الشخصية','Change character')
  }
  if(screen==='personas')return personaHistory()
  if(screen==='persona-review')return personaCompare()
  if(screen==='remove')return title(text('مراجعة الحذف','Review deletion'))+
    note(text('عدد الرسائل مع الردود','Messages with replies')+' · '+impact.count+'<br>'+
      text('تفضيلات مرتبطة سيتم حذفها','Linked preferences to remove')+' · '+impact.preferences)+
    row('remove-ok','تأكيد الحذف','Confirm deletion')+row('chat','إلغاء','Cancel')
  if(screen==='report')return title(text('مراجعة البلاغ','Review report'))+
    '<blockquote dir="auto">'+esc(report.reply)+'</blockquote>'+note(text('نرسل الفئة فقط، دون نص المحادثة.','Only the category is sent. No chat text.'))+
    row('flag-safety','مشكلة أمان','Safety concern')+row('flag-privacy','الخصوصية','Privacy')+row('chat','إلغاء','Cancel')
  if(screen==='access'){
    const date=t=>new Intl.DateTimeFormat(ar?'ar-SA-u-ca-gregory':'en-GB',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Riyadh'}).format(Number(t))
    return title(text('الوصول والأجهزة','Access & devices'),text('بتوقيت الرياض','Riyadh time'))+
      note(shared?text('جهاز مشترك. تُخفى الشاشة عند مغادرة الصفحة.','Shared device. Leaving the page hides the screen.'):
        text('هل تشارك هذا الجهاز؟ يمكنك إخفاء الشاشة تلقائيًا عند المغادرة.','Share this device? You can hide the screen automatically when you leave.'))+
      (shared?row('shared-off','إيقاف وضع الجهاز المشترك','Turn off shared device mode'):
        row('shared-on','تفعيل وضع الجهاز المشترك','Turn on shared device mode'))+
      note(allowance.expired?text('انتهت التجربة','Trial ended'):allowance.endsAt?text('نهاية التجربة','Trial ends')+' · '+date(allowance.endsAt):text('٣٥ يومًا من أول رد','35 days from your first reply'))+
      '<p>'+text('الردود المتبقية','Replies left')+' · '+allowance.remainingRounds+'<br>'+text('رموز الإدخال المتبقية','Input tokens left')+' · '+allowance.remainingInput+
      '<br>'+text('التجديد','Resets')+' · '+date(allowance.resetsAt)+'</p>'+
      devices.map(x=>'<p class="card">'+(x.current?text('هذا الجهاز','This device'):text('جهاز آخر','Other device'))+
        (x.shared?text(' · مشترك',' · Shared'):'')+'<br>'+date(x.hour)+'</p>').join('')+row('all','الخروج من جميع الأجهزة','Sign out everywhere')+row('profile','رجوع','Return')
  }
  if(screen==='private')return title(text('خاص','Private'))+safeMailbox()+
    (mailboxStep?main('resume-code',text('إدخال الرمز','Enter code')):main('unlock',text('طلب رمز للتحقق مجددًا','Get code to verify again')))+row('exit','تسجيل الخروج','Sign out')
  if(screen==='help')return title(text('المساعدة','Help'),text('هذه محاكاة محلية. لا توجد جهة اتصال مباشرة أو خدمة طوارئ.','Local simulation. No live support or emergency contact is connected.'))+
    (guest?note(ticketLabel(guest.state)+' · '+reasonLabel(guest.reason))+accessCode(guest.credential)+row('guest-status','تحديث الحالة','Check status'):
      note(text('طلب محلي بلا تسجيل. لا بريد ولا اتصال بالعائلة.','Local request without signing in. No email or contact with family.'))+
      row('guest-UNSAFE_MAIL','البريد غير آمن','Email is unsafe')+row('guest-ACCESS_LOST','تعذر الدخول','Cannot sign in')+
      row('guest-THIRD_PARTY','طلب يخص شخصًا آخر','Third-party concern')+
      (!state?row('lookup','متابعة طلب سابق','Track an existing request'):''))+row('back','رجوع','Return')
  if(screen==='receipt')return deletionProgress()
  if(screen==='receipt-lost')return title(text('تعذّر تأكيد حالة الطلب','Request status unknown'))+
    note(text('لا تُعد إرسال طلب الحذف. إذا كان لديك آخر رمز متابعة، يمكنك التحقق من الطلب دون تسجيل الدخول.',
      'Do not submit deletion again. If you have the latest tracking code, check the request without signing in.'))+
    main('lookup',text('لديّ رمز متابعة','I have a tracking code'))+
    row('guest-RECEIPT_LOST','طلب التحقق دون بريد إلكتروني','Request review without email')+
    '<small>'+text('طلب تجريبي فقط. لا يُعيد الحساب ولا يرسل رسالة.','Test request only. No account recovery or email will be sent.')+'</small>'+
    row('reset','إنهاء','Finish')
  if(screen==='delete')return title(text('حذف الحساب نهائيًا؟','Permanently delete account?'))+
    note(text('لا يمكن التراجع عن الحذف. ستنتهي كل الجلسات وتُلغى روابط تنزيل بياناتك. نزّل نسختك أولًا إن أردت.',
      'Deletion is permanent. All sessions and unused downloads will end. Download a copy first if you want one.'))+
    '<p>'+text('ستُحذف المحادثات والتفضيلات. سنعرض رمزًا للمتابعة دون تسجيل الدخول. فحص الخدمات المرتبطة والنسخ الاحتياطية محلي وتجريبي.',
      'Chats and preferences will be erased. You’ll get a code to track progress without signing in. Service and backup checks are simulated locally.')+'</p>'+
    btn('confirm-close',text('تأكيد الحذف','Confirm deletion'),'row danger')+row('profile','إلغاء','Cancel')
  if(screen==='erase')return title(text('حذف هذا التفضيل؟','Remove this preference?'))+
    note(text('لن يُستخدم مجددًا. تبقى الرسالة الأصلية في الدردشة.','It will no longer be used. The original message stays in chat.'))+
    btn('erase-ok',text('حذف','Delete'),'row danger')+row('memory','إلغاء','Cancel')
  const intro=onboarding()
  if(intro)return intro
  if(screen==='home')return (state.style.scenery===false?'':'<div class="art banner '+member()+'"></div>')+lead(text('شخصية من الذكاء الاصطناعي','AI companion'))+
    title(companionName(),greeting())+
    main('talk',text('مواصلة الدردشة','Continue chatting'))+row('without','محادثة دون ذكريات','Chat without memory')
  if(screen==='chat')return chat()
  if(screen==='memory')return memories()
  if(screen==='profile')return title(pages().profile)+
    (state.age==='MINOR'||state.age==='REVIEW'?row('age-return','العودة إلى التحقق من العمر','Back to age review'):'')+
    row('access','الوصول والأجهزة','Access & devices')+
    (state.age==='VERIFIED'?row('privacy','خيارات الخصوصية','Privacy choices'):'')+
    reentryAction()+
    (state.age==='VERIFIED'&&!state.consent&&!state.choices?.SERVICE?row('age-return','العودة إلى الشروط','Return to terms'):'')+
    (member()?row('settings','طريقة الحديث','Conversation settings'):'')+
    row('requests','طلباتي','My requests')+
    (state.tickets.length?state.tickets.map(ticketCard).join(''):'')+
    (state.age==='VERIFIED'&&state.consent?row('pause',state.paused?'استئناف':'إيقاف مؤقت',state.paused?'Resume':'Pause companionship'):'')+
    row('complain','دعم الخصوصية','Privacy support')+row('export','تنزيل نسخة','Download a copy')+
    row('exit','تسجيل الخروج','Sign out here')+row('all','الخروج من جميع الأجهزة','Sign out everywhere')+
    btn('close-account',text('حذف الحساب','Delete account'),'row danger')
  return ''
}
let prior='start', afterLogin
function render(){
  if(draft&&!getDraft())draft=undefined
  document.documentElement.lang=ar?'ar-SA':'en'
  document.documentElement.dir=ar?'rtl':'ltr'
  document.title=locked?text('خاص','Private'):text('سَمَرنا','Samarna')
  app.dataset.view=screen
  app.className=screen==='start'?'welcome':''
  const help=btn('help',text('مساعدة','Help'),'subtle')
  const canHide=display||challenge||state||guest||receipt||screen==='lookup'||screen==='invite'||visiting()
  const topHelp=visiting()||['chat','private','login','invite','confirm-mail','restricted','age'].includes(screen)
  const header=screen==='start'?'<header>'+brand()+lang()+help+'</header>':
    '<header>'+lang()+(topHelp?help:'<strong>'+text('سَمَرنا','Samarna')+'</strong>')+
    (canHide?btn('hide',text('إخفاء','Hide'),'subtle'):help)+'</header>'
  if(!foreground())continuous=false
  const rest=reminder&&!notice&&foreground()?'<aside data-break role="status">'+note(text('مرّت ساعتان. هل نأخذ استراحة؟','It’s been two hours. Time for a break?'))+
    row('hide','استراحة','Take a break')+row('exit','تسجيل الخروج','Sign out')+row('dismiss','متابعة','Continue')+'</aside>':''
  const warning=signOutUnknown&&['private','concealed'].includes(screen)?
    text('لم يتأكد تسجيل الخروج. الشاشة مخفية هنا فقط.','Sign-out not confirmed. Hidden on this screen only.'):notice
  app.innerHTML=header+(warning?'<div role="alert">'+esc(warning)+'</div>':'')+pendingStop()+rest+
    (screen==='start'?welcome():'<section class="panel">'+body()+'</section>'+
      '<div class="labfoot">'+text('محاكاة محلية فقط','Simulation only')+(canHide&&!topHelp&&screen!=='help'?help:'')+'</div>'+
      (logged()?tabs():''))
  app.scrollTop=0
  app.focus({preventScroll:true})
  if(composer){
    composer.mount()
    if(!notice&&!reminder)app.querySelector('.composer')?.scrollIntoView({block:'nearest'})
  }
  if(draft&&!rest)app.querySelector('.draft')?.scrollIntoView?.({block:'center'})
  if(rest){
    shownBreak=reminder
    void confirmBreak()
  }
}
function route(){
  if(state.age==='PENDING')return 'age'
  if(state.age!=='VERIFIED')return 'restricted'
  if(!state.consent)return state.needsReagreement&&!state.canReagree?'profile':'consent'
  return member()?'home':'choose'
}
async function beginLogin(renew){
  if(ownerInbox()&&renew)throw Error('OWNER_USED')
  const next=await request('/auth/email-challenges',{email,reauth:renew,...(separateInbox()?{locale:ar?'ar-SA':'en'}:{})})
  if(separateInbox()&&(Object.keys(next).length!==2||typeof next.id!=='string'||!Number.isSafeInteger(next.expires)))throw Error('INVALID')
  challenge={...next,pending:separateInbox(),retryAt:Date.now()+60000}
  emailDraft=''
  recover=renew
  screen='login'
}
async function setDeviceMode(value){
  const mark=epoch
  // Until the response is certain, keep the more private behaviour on this device.
  shared=true
  try{
    const saved=await request('/device/privacy',{shared:value,...(value?{}:{reauth})},'PUT')
    if(saved.shared!==value)throw Error('UNAVAILABLE')
    shared=value
    state.shared=value
    screen='profile'
    notice=value?text('تم تفعيل وضع الجهاز المشترك.','Shared device mode is on.'):
      text('تم إيقاف وضع الجهاز المشترك.','Shared device mode is off.')
  }catch(error){
    if(mark!==epoch)return
    if(!uncertain(error))throw error
    await cover()
    if(locked&&screen==='private'&&!notice){
      notice=text('تعذّر تأكيد إعداد الجهاز. تحقّق منه بعد تسجيل الدخول.','Device setting unconfirmed. Check again after signing in.')
      render()
    }
  }
}
async function protectedAction(next){
  if(!reauth){
    afterLogin=next
    screen='confirm-mail'
    return
  }
  if(next==='shared-off')return setDeviceMode(false)
  if(next==='close-account'){
    preview=await request('/account-deletion-challenges',{reauth,locale:ar?'ar-SA':'en'})
    if(preview?.notice!=='SA-CLOSE-1'||preview.locale!==(ar?'ar-SA':'en'))throw Error('IMPACT')
    screen='delete'
  }
  if(next==='export'){
    const {grant}=await request('/data-exports',{reauth})
    const data=await request('/data-exports/download',{grant})
    const a=document.createElement('a')
    const url=URL.createObjectURL(new Blob([JSON.stringify(data)],{type:'application/json'}))
    a.href=url
    a.download='my-synthetic-copy.json'
    a.click()
    setTimeout(()=>URL.revokeObjectURL(url),5000)
    screen='profile'
  }
  if(next==='all')await logout(true)
}
async function logout(all=false){
  const scope=all?'ALL_MARKET_DEVICES':'DEVICE'
  const proof=reauth, mark=epoch
  wipe(true)
  locked=true
  screen='private'
  signOutUnknown=true
  render()
  channel.postMessage('session-changed')
  try{
    const result=await request('/auth/logout',{scope,reauth:proof})
    if(result.scope!==scope||!result.id||!Number.isFinite(result.revoked_at))throw Error('UNKNOWN')
  }catch{
    if(mark!==epoch)return
    pendingLock=true
    void tryLock()
    return
  }
  signOutUnknown=false
  wipe()
  locked=false
  screen='start'
}
function choiceFor(purpose,allowed){
  const locale=localeNow(),{version,notice}=cfg.notices[purpose][locale]
  return {allowed,locale,version,notice,expected:state.choices?.[purpose]?.revision??0}
}
const consent=(purpose,allowed)=>request('/consents/'+purpose,choiceFor(purpose,allowed),'PUT')
const uncertain=e=>e instanceof TypeError||e.name==='TimeoutError'||e.message==='UNAVAILABLE'
async function finishTurn(response,id){
  if(response.id!==id)throw Error('INVALID')
  if(['DISPATCHED','RESERVED','UNKNOWN'].includes(response.state)){
    pendingTurn=id
    return
  }
  if(!['COMMITTED','BLOCKED','CANCELLED'].includes(response.state))throw Error('INVALID')
  if(pendingTurn===id)pendingTurn=undefined
  if(response.state==='CANCELLED')notice=text('أُلغي الطلب دون خصم من رصيدك.','Cancelled. No allowance was used.')
  if(response.state==='BLOCKED')notice=answers()[response.reason]??answers().BLOCKED
  await load()
  if(state.age!=='VERIFIED')screen=route()
  if(response.state!=='BLOCKED')allowance=await request('/entitlements')
}
async function lookupTurn(id,cancel=false){
  try{
    if(cancel){
      try{await request('/turns/cancel',{id})}
      catch(e){if(e.message!=='NOT_FOUND'&&!uncertain(e))throw e}
    }
    await finishTurn(await request('/turns/'+id),id)
  }catch(e){
    if(e.message==='NOT_FOUND'&&cancel){
      // The original POST may still be travelling. Do not report a successful cancellation.
      pendingTurn=id
      notice=text('تعذّر تأكيد الإلغاء. تحقّق من الحالة.','Cancellation is unconfirmed. Check the status.')
    }else if(e.message==='NOT_FOUND'){
      pendingTurn=undefined
      notice=text('لم يُعثر على الطلب. لم نعد إرساله.','Request not found. It was not resent.')
    }else if(!uncertain(e))throw e
  }
}
async function act(key,button) {
  notice=''
  info=''
  if(key==='dismiss'){reminder=false;return}
  if(key==='temp'){screen='temp';return}
  if(key==='temp-ok'){
    const value=app.querySelector('select[name=temporary]').value
    const choice=await request('/conversations/'+thread+'/temporary-style',
      {dimension:dimensionFor[value],value,confirmed:true,zone:'Asia/Riyadh'})
    temporary={...choice,value}
    screen='chat'
    return
  }
  if(temporary&&['end-temp','new','without','switch-chat','profile','memory','home','clear','pause'].includes(key)){
    const instance=temporary.instance
    temporary=undefined
    try{await request('/conversations/'+thread+'/temporary-style',{instance},'DELETE')}
    catch(e){if(e.message!=='EXPIRED')throw e}
    if(key==='end-temp')return
  }
  if(key==='switch-chat'){
    const target=button.dataset.id
    await load()
    if(state.age!=='VERIFIED'||!state.consent){screen=route();return}
    if(!state.threads.some(x=>x.id===target))throw Error('NOT_FOUND')
    thread=target
    chooseRoom=false
    return
  }
  if(key==='pause-chat'||key==='resume-chat'){
    await request('/conversations/pause',{id:thread,paused:key==='pause-chat'})
    temporary=undefined
    return load()
  }
  if(key==='stop-nickname'&&state?.names){
    stopUnconfirmed=true
    if(draftNames)draftNames.nickname=null
    const mark=epoch
    render()
    try{
      await request('/preferences/stop-nickname',{expected:state.epoch})
      await load()
      if(state.names?.nicknamePermission===false)notice=answers().NICKNAME_OFF
    }catch(e){
      if(mark!==epoch||e.message==='AUTH')throw e
      if(e.message==='VERSION')await load()
    }
    return
  }
  if(['settings','personas'].includes(key)){
    personaChange=undefined
    draftNames=key==='settings'&&state.names?{...state.names,nickname:stopUnconfirmed?null:state.names.nickname}:undefined
    screen=key
    return
  }
  if(key==='apply'){
    const field=name=>app.querySelector('[name="'+name+'"]')
    if(state.names?.nicknamePermission&&draftNames?.nickname!==state.names.nickname)stopUnconfirmed=true
    await request('/preferences',{...namesBody(),locale:ar?'ar-SA':'en',expected:state.epoch,reply:field('reply').value,
      address:field('address').value,distance:field('distance').value,few:field('few').checked,scenery:field('scenery').checked})
    await load()
    if(state.names?.nickname===draftNames?.nickname)stopUnconfirmed=false
    draftNames=undefined
    screen='profile'
    return
  }
  if(screen==='personas'&&(key.startsWith('edit-')||key.startsWith('restore-'))){
    const target=key.startsWith('restore-')?state.personas.find(p=>p.restorable&&p.version===Number(key.slice(8))):
      {template:key.slice(5),selfStyle:state.personas[0].selfStyle}
    if(!target||!Object.hasOwn(person,target.template))return
    personaChange={...target,character:state.character_id,expected:state.persona_version,reason:''}
    screen='persona-review'
    return
  }
  if(key==='persona-confirm'&&screen==='persona-review'&&personaChange){
    const {version,template,selfStyle,character,expected,reason}=personaChange
    if(version&&!reason)return
    const mark=epoch
    try{
      if(version)await request('/characters/'+character+'/persona-versions/'+version+'/restore',{expected,reason,confirmed:true})
      else await request('/characters/edit',{expected,template,selfStyle})
      await load()
      personaChange=undefined
      screen=route()
    }catch(e){
      if(mark!==epoch)return
      if(!uncertain(e)&&!['VERSION','NOT_FOUND','ELIGIBILITY'].includes(e.message))throw e
      personaChange=undefined
      try{
        await load()
        screen=route()
        if(screen==='home'&&!state.paused)screen='personas'
        notice=uncertain(e)?text('تعذّر تأكيد الطلب. راجع النسخة الحالية.','Change unconfirmed. Check the current version.'):
          text('تغيّرت الحالة. راجع النسخة الحالية.','Things changed. Review the current version.')
      }catch{if(mark===epoch)await cover()}
    }
    return
  }
  if(key==='access'){
    const list=await Promise.all([request('/entitlements'),request('/auth/devices')])
    allowance=list[0]
    devices=list[1]
    screen='access'
    return
  }
  if(key==='remove-ok'){
    const path=impact.scope==='message'?'/messages/':'/conversations/'
    const result=await request(path+impact.id,impact,'DELETE')
    const status=await request('/deletion-jobs/'+result.job)
    await load()
    screen=impact.scope==='thread'?'home':'chat'
    notice=text('حذف محلي فقط','Local erasure only')+' · '+status.id.slice(0,8)
    return
  }
  if(key==='clear'||key.startsWith('remove-')){
    impact=await request((key==='clear'?'/conversations/'+thread:'/messages/'+key.slice(7))+'/deletion-impact')
    screen='remove'
    return
  }
  if(key.startsWith('report-')){
    report=state.turns.find(x=>x.id===key.slice(7))
    screen='report'
    return
  }
  if(key.startsWith('flag-')){
    const ticket=await request('/complaints',{category:key==='flag-safety'?'SAFETY_REVIEW':'PRIVACY'})
    await load()
    screen='chat'
    notice=ticketLabel(ticket.state)+' · '+ticket.id.slice(0,8)
    return
  }
  if(key==='locale'){
    ar=!ar
    if(screen==='delete'){
      preview=undefined
      screen='profile'
      return protectedAction('close-account')
    }
    return
  }
  if(key==='help'){
    mailboxStep=undefined
    if(['login','confirm-mail','invite'].includes(screen)){
      if(display){
        void cover()
        prior='private'
        screen='help'
        render()
        return
      }
      else{challenge=afterLogin=email=undefined;screen='invite'}
    }
    if(!['help','lookup'].includes(screen))prior=screen
    screen='help'
    return
  }
  if(key==='lookup'){screen='lookup';return}
  if(key==='lost-code')return loseReceipt()
  if(key==='lookup-close'||key==='lookup-guest'){
    const credential=app.querySelector('input').value
    if(!/^[\w-]{43}$/.test(credential))throw Error('RECEIPT')
    if(key==='lookup-close')return readReceipt(credential)
    else{
      guest=await request('/rights/requests/status',{credential})
      screen='help'
    }
    return
  }
  if(key==='back'){guest=undefined;screen=prior;return}
  if(key==='guest-status'){
    guest=await request('/rights/requests/status',{credential:guest.credential})
    return
  }
  if(key.startsWith('guest-')){
    guest=await request('/rights/requests',{category:key.slice(6)})
    if(key==='guest-RECEIPT_LOST'){prior='start';screen='help'}
    return
  }
  if(key==='requests')return load()
  if(key==='recheck'||key.startsWith('extra-')){
    if(key==='recheck')await request('/complaints/appeal',{id:button.dataset.id})
    else await request('/complaints/supplement',{id:button.dataset.id,detail:key.slice(6)})
    return load()
  }
  if(!display&&!state&&(visiting()||screen==='start'||screen==='invite')){
    if(key==='start'||key==='return-welcome'){
      clearVisit()
      if(key==='return-welcome')wipe()
      screen=key==='start'?'invite':'start'
      return
    }
    if(key==='browse'){sampleRole=undefined;screen='browse';return}
    if(key.startsWith('look-')&&Object.hasOwn(person,key.slice(5))){
      sampleRole=key.slice(5)
      screen='preview'
      return
    }
    if(screen==='browse'&&key.startsWith('cue-')&&Object.hasOwn(cueWeights,key.slice(4))){
      const tag=key.slice(4)
      if(selectedCues.has(tag))selectedCues.delete(tag)
      else selectedCues.add(tag)
      return
    }
  }
  if(key==='request'){
    if(screen!=='invite'||!labAddress(emailDraft)){notice=addressHint();return}
    email=emailDraft.toLowerCase()
    return beginLogin(false)
  }
  if(key==='resume-code'&&mailboxStep&&['private','concealed'].includes(screen)){
    const step=mailboxStep
    if(step.recover)await syncLock()
    if(step!==mailboxStep||pendingLock||step.recover!==!!display)return
    mailboxStep=undefined
    if(Date.now()>=step.expires)return
    email=step.email
    shared=step.shared
    recover=step.recover
    challenge={id:step.id,expires:step.expires,retryAt:step.retryAt,pending:true}
    screen='login'
    return
  }
  if(key==='unlock'){
    const mark=epoch
    await syncLock()
    if(mark!==epoch||pendingLock||!display)throw Error('STALE')
    return beginLogin(true)
  }
  if(key==='renew'&&screen==='confirm-mail')return beginLogin(true)
  if(key==='resend'&&screen==='login'){
    if(!challenge||retryIn()>0)return
    return beginLogin(recover)
  }
  if(key==='cancel-code'){
    challenge=afterLogin=undefined
    if(locked)return cover()
    if(!display)email=undefined
    screen=state?'profile':'invite'
    return
  }
  if(key==='verify'){
    if(!challenge||expireCode()||!usableCode())return
    const resume=locked&&recover?lockedRoom:undefined
    const raw=app.querySelector('input').value
    if(!validCode(raw))throw Error('CODE')
    const code=raw.replace(/[٠-٩۰-۹]/g,x=>String(x.charCodeAt(0)&15))
    const proof=await request(recover?'/auth/reauth':'/auth/email-sessions',
      {email,id:challenge.id,code,shared})
    if(!proof.display)throw Error('AUTH')
    if(ownerInbox())email=undefined
    display=proof.display
    issuedAt=Date.now()
    signOutUnknown=false
    channel.postMessage('session-changed')
    reauth=proof.reauth
    locked=false
    challenge=null
    const mark=epoch
    try{await load(resume)}catch(error){
      if(resume&&mark===epoch){
        await cover()
        if(locked&&screen==='private'&&!notice){
          notice=text('تعذّر التحقق من المحادثة. بقيت الشاشة مخفية.','Could not check your chat. The screen stays hidden.')
          render()
        }
        return
      }
      throw error
    }
    lockedRoom=undefined
    screen=route()
    if(screen==='home'&&(resume?.chat||chooseRoom))screen='chat'
    if(afterLogin){const next=afterLogin;afterLogin=null;return protectedAction(next)}
    return
  }
  if(key==='age-return'){await load();screen=route();return}
  if(key==='age-status'&&screen==='restricted'){
    const {age,appeal}=await request('/age/status')
    if(age!==state.age||!appeal){await load();screen=route();return}
    state.tickets=[{...appeal,category:'AGE_APPEAL'},...state.tickets.filter(t=>t.id!==appeal.id)]
    return
  }
  if(['adult','review','minor'].includes(key)&&screen==='age'){
    const assertion={adult:'fixture-adult',review:'fixture-unknown',minor:'fixture-minor'}[key]
    const result=await request('/age/checks',{assertion})
    await load()
    screen=route()
    if(result.unavailable)notice=text('تعذّر إتمام التحقق. يمكنك طلب مراجعة.','Verification unavailable. You can request a review.')
    return
  }
  if(key==='return-chat'){
    await load()
    screen=route()
    if(state.age==='VERIFIED'&&state.needsReagreement&&!state.canReagree){
      afterLogin=reauth=undefined
      screen='confirm-mail'
    }
    return
  }
  if(key==='accept'&&screen==='consent'){
    const returning=state.needsReagreement
    await consent('SERVICE',true)
    await load()
    screen=route()
    if(returning&&state.consent)notice=text('عادت الدردشة. تبقى تفضيلاتك متوقفة.','Chat is back. Your preferences stay paused.')
    return
  }
  if(key==='choose'){screen='choose';return}
  if(Object.hasOwn(person,key)){
    role=key
    selfStyle='FEMININE'
    draftNames=cfg.nameOptions?{nickname:null,characterLabel:null}:undefined
    style={reply:'FOLLOW',address:'NEUTRAL',distance:'NATURAL'}
    screen='tone'
    return
  }
  if(['neutral-tone','formal','warm'].includes(key)){
    style.distance=key==='neutral-tone'?'NATURAL':key.toUpperCase()
    screen='limits'
    return
  }
  if(key==='natural'||key==='few'){style.few=key==='few';screen='memory-setting';return}
  if(key==='mem-on'||key==='mem-off'){
    memory=key==='mem-on'
    memoryChoice=choiceFor('MEMORY',memory)
    screen='summary'
    return
  }
  if(key==='create'){
    await request('/preferences',{...style,...namesBody(),locale:ar?'ar-SA':'en',expected:state.epoch})
    await request('/consents/MEMORY',memoryChoice,'PUT')
    await request('/characters',{template:role,selfStyle})
    await makeThread()
    memoryChoice=undefined
    draftNames=undefined
    screen='home'
    return
  }
  if(key==='talk'||key==='chat'){if(!thread&&!chooseRoom)return makeThread();screen='chat';return}
  if(key==='new'||key==='without')return makeThread(key==='new'?'MANUAL':'NO_MEMORY')
  if((key==='check-turn'||key==='cancel-turn')&&pendingTurn)return lookupTurn(pendingTurn,key==='cancel-turn')
  if(/^starter-[012]$/.test(key)&&canStart()){
    if(composer){
      if(!composer.hasText()||confirm(text('استبدال المسودة؟','Replace your draft?')))
        composer.start(thread,cfg.starters[Number(key.at(-1))][ar?0:1])
      return
    }
    // Retain only the fixed template reference and the original language, never a DOM value.
    draft={thread,index:Number(key.at(-1)),language:ar?'ar':'en'}
    return
  }
  if(key==='clear-draft'){draft=undefined;return}
  if(key==='clear-input'){composer?.clear();return}
  if(key==='send-draft'||key==='send-input'||key.startsWith('sample')){
    const isDraft=key==='send-draft'
    const typed=key==='send-input'
    const i=isDraft||typed?-1:Number(key.slice(6))
    if(pendingTurn&&i!==7)return
    const message=typed?composer?.take(thread):undefined
    const body=typed?message?.body:isDraft?getDraft():cfg.samples[i]?.[ar?0:1]
    if(!body)return
    const inputLanguage=typed?undefined:isDraft?draft.language:(ar?'ar':'en')
    draft=undefined
    const mark=epoch
    const id=crypto.randomUUID()
    const urgent=i===7||message?.urgent===true
    sending={id,urgent}
    if(sending.urgent){
      // Known local danger examples get a safety check before waiting for a server response.
      notice=answers().SAFETY
    }
    render()
    let response
    try{
      response=await request('/conversations/'+thread+'/messages',
        {id,text:body,language:state.style.reply==='FOLLOW'?inputLanguage:state.style.reply,
          instance:temporary?.instance},'POST',id)
    }catch(e){
      if(mark!==epoch)throw Error('STALE')
      if(urgent){
        if(e.message==='AUTH'){wipe();screen='start'}
        notice=answers().SAFETY
        return
      }
      if(e.message==='PAUSED'||e.message==='ELIGIBILITY'){
        await load()
        if(state.paused||state.threads.find(x=>x.id===thread)?.paused)return
        if(state.age!=='VERIFIED'||!state.consent){screen=route();return}
        throw e
      }
      if(temporary&&e.message==='EXPIRED'){
        temporary=undefined
        notice=text('لم تُرسل الرسالة. تحقّق من صلاحية التجربة والتفضيل المؤقت.','Message not sent. Check your trial and temporary preference.')
        return
      }
      if(e.message==='LIMIT'){
        allowance=await request('/entitlements')
        notice=text('لا يكفي الرصيد لهذه الرسالة. المساعدة متاحة.','There isn’t enough allowance for this message. Help is still available.')
        return
      }
      if(!uncertain(e))throw e
      pendingTurn=id
      return lookupTurn(id)
    }
    return finishTurn(response,id)
  }
  if(key==='save'){
    const source=button.dataset.id
    const item=state.turns.find(x=>x.id===source)
    await request('/preferences/candidate',{source,...item.eligible})
    await load()
    screen='memory'
    return
  }
  if(key==='confirm'||key.startsWith('reject-')||key.startsWith('undo-')){
    const action=key.split('-')[0]
    const candidate=state.candidates.find(x=>x.id===(action==='confirm'?button.dataset.id:key.slice(action.length+1)))
    const {id,version,dimension}=candidate
    const old=state.assets.find(x=>x.dimension===dimension)
    const replace={}
    if(action==='confirm'&&old){
      if(!confirm(label(old.value)+' → '+label(candidate.value)+'?'))return
      Object.assign(replace,{replace:old.id,expected:old.version,accept:true})
    }
    await request('/preferences/'+action,{id,version,...replace})
    await load()
    return
  }
  if(key.startsWith('suspend-')){
    const {id,version,state:status}=state.assets.find(x=>x.id===key.slice(8))
    await request('/preferences/suspend',{id,version,paused:status==='ACTIVE'})
    return load()
  }
  if(key==='erase'){
    impact=await request('/relationship-assets/'+button.dataset.id+'/deletion-impact')
    screen='erase'
    return
  }
  if(key==='erase-ok'){
    await request('/relationship-assets/'+impact.id,{id:impact.id,epoch:impact.epoch},'DELETE')
    await load()
    screen='memory'
    return
  }
  if(key.startsWith('refs-')){
    const result=await request('/messages/'+key.slice(5)+'/memory-references')
    info=({VERIFIED_EMPTY:text('لم تُستخدم تفضيلات محفوظة.','No saved preferences were provided.'),
      UNKNOWN:text('المصدر غير متاح.','Source record unavailable.'),
      UNAVAILABLE:text('لم يعد المصدر متاحًا.','Sources are no longer available.'),
      RECORDED:result.references?.map(x=>x.unavailable?text('غير متاح','Unavailable'):label(x.value)).join(', ')})[result.evidence_state]
    return
  }
  if(Object.hasOwn(pages(),key)){screen=key;return}
  if(key==='exit')return logout()
  if(key==='appeal'&&screen==='restricted'){
    await request('/age/appeals',{})
    return load()
  }
  if(key==='complain'){
    await request('/complaints',{category:'PRIVACY'})
    await load()
    notice=text('تم إنشاء طلب تجريبي محلي','Local test ticket created')
    return
  }
  if(key==='privacy'){await load();screen='privacy';return}
  if(key==='privacy-back'){screen=!state.consent&&!state.choices?.SERVICE?route():'profile';return}
  if(['stats-on','stats-off','toggle-memory'].includes(key)&&screen==='privacy'){
    if(key==='toggle-memory')await consent('MEMORY',!state.memory)
    else await consent('ANALYTICS',key==='stats-on')
    await load()
    notice=text('حُفظ اختيارك.','Your choice was saved.')
    return
  }
  if(key==='withdraw'){
    if(!confirm(text('ستتوقف الدردشة والتفضيلات. للعودة تحقّق من بريدك ثم وافق من جديد. تبقى حقوقك متاحة.','Chat and preferences will stop. To return, verify your email and agree again. Your data rights remain available.')))return
    const mark=epoch
    try{await consent('SERVICE',false)}
    catch(error){
      if(mark!==epoch)return
      if(!uncertain(error))throw error
      // A lost receipt must not leave the old conversation visible as if still authorised.
      await cover()
      if(locked){
        notice=text('لم نتأكد من سحب الموافقة. تحقّق من حالتها بعد تسجيل الدخول.','Withdrawal unconfirmed. Check your choices after signing in.')
        render()
      }
      return
    }
    reauth=undefined
    state={...state,consent:false,personas:[],assets:[],threads:[],turns:[],candidates:[]}
    draft=pendingTurn=temporary=report=memoryChoice=undefined
    screen='profile'
    channel.postMessage('hide')
    await load()
    notice=text('توقفت الدردشة. ما زالت حقوقك متاحة.','Chat has stopped. Your data rights remain available.')
    return
  }
  if(key==='pause'){await request('/companion-access',{paused:!state.paused});return load()}
  if(key==='shared-on'&&screen==='access')return setDeviceMode(true)
  if(key==='shared-off'&&screen==='access')return protectedAction(key)
  if(['export','close-account','all'].includes(key))return protectedAction(key)
  if(key==='confirm-close'){
    if(screen!=='delete'||preview?.locale!==(ar?'ar-SA':'en'))return
    const mark=epoch
    const decision={...preview,confirmed:true}
    preview=undefined
    channel.postMessage('session-changed')
    try{
      const accepted=await request('/account-deletions',decision)
      if(mark!==epoch)return
      wipe()
      receipt=accepted
      screen='receipt'
    }catch(error){
      if(mark!==epoch)return
      if(['IMPACT','CONFIRM','REAUTH'].includes(error.message)){
        if(error.message==='REAUTH')reauth=undefined
        screen='profile'
        notice=text('لم يُقبل الطلب. راجع تفاصيل الحذف من جديد.','Request not accepted. Review deletion again.')
      }else loseReceipt()
    }
    return
  }
  if(key==='receipt')return readReceipt(receipt.credential)
  if(key==='reset'){wipe();signOutUnknown=false;screen='start'}
}
app.addEventListener('change',e=>{
  const {name:key,value}=e.target
  if(draftNames&&['tone','limits','settings'].includes(screen)&&['nickname','characterLabel'].includes(key)){
    draftNames[key]=value||null
    return
  }
  if(screen==='persona-review'&&personaChange){
    if(key==='reason'&&personaChange.version&&choiceName(restoreReasons,value))personaChange.reason=value
    else if(key==='selfStyle'&&!personaChange.version&&choiceName(addressOptions,value))personaChange.selfStyle=value
    else return
    render()
    app.querySelector('select')?.focus()
    return
  }
  if(screen!=='tone'||!style)return
  if(key==='selfStyle'&&choiceName(addressOptions,value))selfStyle=value
  if((key==='reply'&&choiceName(replyOptions,value))||(key==='address'&&choiceName(addressOptions,value)))style[key]=value
})
app.addEventListener('keydown',e=>{
  if(e.key!=='Enter'||e.isComposing||busy)return
  const key=screen==='invite'&&e.target.matches('input[type=email]')?'request':
    screen==='login'&&e.target.matches('.code')?'verify':null
  if(key){e.preventDefault();app.querySelector('[data-do="'+key+'"]')?.click()}
})
// A text input normally strips line breaks on paste. Reject the entire malformed value.
app.addEventListener('paste',e=>{
  if(e.target.matches('input[type=email]')){
    const value=e.clipboardData?.getData('text/plain')
    if(typeof value!=='string'||/[^\x21-\x7e]/.test(value)){
      e.preventDefault()
      emailDraft=''
      notice=addressHint()
      render()
    }
    return
  }
  if(!e.target.matches('.code'))return
  e.preventDefault()
  const value=e.clipboardData?.getData('text/plain')
  e.target.value=validCode(value)?value:''
  if(!e.target.value){
    e.target.setCustomValidity(text('المطلوب ستة أرقام فقط.','Enter six digits only.'))
    e.target.reportValidity()
    e.target.setCustomValidity('')
  }
})
app.addEventListener('click',async e=>{
  const button=e.target.closest('[data-do]')
  if(!button||!cfg)return
  const key=button.dataset.do
  if(key==='hide')return cover()
  if(screen==='invite'){
    shared=app.querySelector('input[type=checkbox]').checked
    const value=app.querySelector('input[type=email]').value
    emailDraft=labAddress(value)?value:''
  }
  if(busy&&key==='help'&&['invite','login','private','confirm-mail'].includes(screen)){
    epoch++
    busy=false
  }
  if(busy&&screen==='chat'&&(key==='help'||(['sample7','cancel-turn','stop-nickname'].includes(key)&&sending&&!sending.urgent))){
    // Leave the old result for explicit reconciliation. Never replay a message on return.
    if(sending&&!sending.urgent)pendingTurn=sending.id
    sending=undefined
    epoch++
    busy=false
  }
  if(busy)return
  if(key==='send-input'){
    const stop=state?.names?.nicknamePermission&&composer?.refusal()
    if(stop)stopUnconfirmed=true
    if(!composer?.ready()){
      if(stop){render();composer.ready()}
      return
    }
  }
  if(composer?.composing()&&(key==='locale'||key.startsWith('starter-')))return
  if(key==='fill'){
    if(expireCode())return render()
    if(challenge?.labCode)app.querySelector('input').value=challenge.labCode
    return
  }
  busy=true
  app.setAttribute('aria-busy','true')
  const start=epoch
  try{await act(key,button)}
  catch(error){
    if(start!==epoch)return
    if(error.message==='AUTH'){wipe();screen='start';locked=false}
    if(error.message==='REAUTH'){
      reauth=null
      if(key==='accept'){afterLogin=undefined;screen='confirm-mail'}
    }
    notice=error.message==='CODE'?text('المطلوب ستة أرقام فقط.','Enter six digits only.'):
      text('تعذّر إكمال الطلب. راجع الحالة قبل المحاولة.','Could not complete the request. Check the current state.')
    if(separateInbox()&&['login','invite','confirm-mail','private'].includes(screen)){
      if(ownerInbox()){
        if(error.message==='OWNER_ADDRESS'){emailDraft='';email=undefined;notice=addressHint()}
        if(error.message==='OWNER_USED')notice=text('انتهى اختبار الرسالة الواحدة.','This one-email test has ended.')
        if(error.message==='OWNER_REJECTED')notice=text('رُفض الإرسال. راجع سجل الإرسال.','Sending was refused. Check the sending log.')
        if(error.message==='OWNER_UNKNOWN')notice=text('تعذر تأكيد الإرسال. لن نعيد المحاولة.','Sending is unconfirmed. No retry will be made.')
      }
      if(error.message==='LIMIT')notice=text('طلبات كثيرة. حاول لاحقًا. المساعدة متاحة دون تسجيل الدخول.','Too many requests. Try again later. Help is available without signing in.')
      if(key==='verify'&&error.message==='INVALID')notice=text('الرمز غير صالح أو انتهت صلاحيته.','This code is invalid or expired.')
    }
    if(error.message==='VERSION'&&['privacy','consent','summary','settings'].includes(screen)){
      try{
        await load()
        draftNames=undefined
        if(screen!=='privacy')screen=route()
        notice=text('تغيّرت الخيارات. راجعها قبل التأكيد.','Choices changed. Review them before confirming.')
      }catch{if(start===epoch)await cover()}
    }
  }finally{
    if(start===epoch){busy=false;sending=undefined;render();app.removeAttribute('aria-busy')}
  }
})
try{
  const config=await request('/bootstrap')
  if(config.market!=='SA'||config.environment!=='SYNTHETIC')throw Error()
  if(config.inputMode==='LOCAL_SYNTHETIC_TEXT'){
    const {createComposer}=await import('./composer.mjs')
    composer=createComposer(app,text)
  }
  cfg=config
  render()
}catch{
  // Keep the static bilingual safety entry usable without bootstrap, login or a network retry.
  const status=app.querySelector('[role="status"]')
  if(status)status.textContent='المعاينة غير متاحة · Preview unavailable'
}
