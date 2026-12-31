// Only the HttpOnly session cookie crosses page loads. All access bindings and drafts live in this page.
const roles={
  leen:[['لِين','Leen'],['صاحبة مكتبة تُحسن الاستماع','A bookseller who listens quietly']],
  sama:[['سَما','Sama'],['رسّامة بروح مرحة','An illustrator with a playful side']],
  nada:[['نَدى','Nada'],['باحثة فلك تفكّر معك','An astronomer to think things through with']]
}
export const digits=value=>value.replace(/[٠-٩۰-۹]/g,x=>String(x.charCodeAt(0)&15)).replace(/\s/g,'')
export const lengthOf=value=>Array.from(value).length
export const escapeText=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const adultStatus=age=>age==='DECLARED'||age==='VERIFIED'
const canDeclare=(age,policy)=>age==='PENDING'&&policy?.minimum===18&&policy.version==='SA-18-v1'
export function declarationFor(age,policy,locale,choice){
  if(!canDeclare(age,policy)||!['ar-SA','en'].includes(locale)||!['yes','no'].includes(choice))return
  return {adult:choice==='yes',version:policy.version,locale}
}
export const declarationMatches=(body,result)=>typeof body?.adult==='boolean'&&
  result?.age===(body.adult?'DECLARED':'MINOR')
export function memberView(state){
  if(!adultStatus(state?.age))return 'age'
  if(state.consent!==true)return 'consent'
  if(!state.persona_version)return 'choose'
  return 'chat'
}
export function roomFor(rooms,previous){
  // null = a deliberate return to the list. Never auto-open the last remaining conversation.
  if(previous===null)return
  if(previous)return rooms.find(room=>room.id===previous.id&&room.mode===previous.mode&&!room.paused)
  return rooms.length===1&&!rooms[0].paused?rooms[0]:undefined
}
const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value)
const preferences={
  SHORT:['REPLY_LENGTH','ردود قصيرة','Short replies'],DETAILED:['REPLY_LENGTH','ردود مفصّلة','Detailed replies'],
  LISTEN_FIRST:['RESPONSE_STYLE','الاستماع أولًا','Listen first'],ASK_FIRST:['RESPONSE_STYLE','السؤال قبل النصيحة','Ask before advice'],
  DIRECT:['RESPONSE_STYLE','نصيحة مباشرة','Direct advice'],FEWER:['QUESTION_FREQUENCY','أسئلة أقل','Fewer questions'],
  ALLOWED:['QUESTION_FREQUENCY','السماح بأسئلة متابعة','Allow follow-up questions']
}
const validChoice=item=>typeof item?.value==='string'&&Object.hasOwn(preferences,item.value)&&preferences[item.value][0]===item.dimension
const versioned=item=>uuid(item?.id)&&Number.isSafeInteger(item.version)&&item.version>0
const validAsset=item=>versioned(item)&&validChoice(item)&&['ACTIVE','PAUSED','CONFLICT'].includes(item.state)
const validMessage=turn=>uuid(turn?.id)&&uuid(turn.thread)&&typeof turn.body==='string'&&turn.body.trim().length>0&&
  typeof turn.reply==='string'&&turn.reply.trim().length>0&&!turn.erased&&(turn.state===undefined||turn.state==='COMMITTED')
function manualAllowed(state){
  const choice=state?.choices?.MEMORY
  return state?.memory===true&&choice?.allowed===true&&Number.isSafeInteger(choice.revision)&&choice.revision>0
}
export function preferenceFrom(state,room,turn){
  if(memberView(state)!=='chat'||!manualAllowed(state)||state.paused!==false||room?.mode!=='MANUAL'||room.paused!==false||
    !validMessage(turn)||turn.blocked||turn.thread!==room.id||!roomFor(state.threads,room)||
    !validChoice(turn.eligible)||Object.keys(turn.eligible).length!==2||state.candidates.some(c=>c.source===turn.id))return
  return {source:turn.id,dimension:turn.eligible.dimension,value:turn.eligible.value}
}
export function confirmPreference(candidate,prior,accepted=false){
  if(!versioned(candidate)||!validChoice(candidate)||candidate.state!=='PENDING')return
  const body={id:candidate.id,version:candidate.version}
  if(prior===undefined)return body
  if(accepted!==true||!validAsset(prior)||prior.dimension!==candidate.dimension)return
  return {...body,replace:prior.id,expected:prior.version,accept:true}
}
export function undoSeconds(item,start,now){
  const remaining=item?.undoRemainingMs
  if(item?.state!=='REJECTED'||!Number.isInteger(remaining)||remaining<1||remaining>30000||
    !Number.isFinite(start)||!Number.isFinite(now)||now<start)return 0
  return Math.max(0,Math.ceil((remaining-(now-start))/1000))
}
export function sourceBody(item,data){
  if(validAsset(item)&&item.expired===false&&data?.id===item.id&&data.version===item.version&&
    typeof data.body==='string'&&data.body.trim())return data.body
}
export function preferenceDeletion(item,impact,epoch){
  if(validAsset(item)&&impact?.id===item.id&&impact.keeps_chat===true&&Number.isSafeInteger(epoch)&&epoch>0&&impact.epoch===epoch)
    return {id:item.id,epoch}
}
export function memoryEvidence(id,data){
  const unknown={status:'UNKNOWN'}
  if(!uuid(id)||data?.message_id!==id)return unknown
  const {evidence_state:status,references:items}=data
  if(status==='VERIFIED_EMPTY'&&Array.isArray(items)&&!items.length)return {status}
  if(status==='UNAVAILABLE'&&items===null)return {status}
  if(status!=='RECORDED'||!Array.isArray(items)||!items.length||items.length>3)return unknown
  const ids=new Set(),dimensions=new Set()
  for(const item of items){
    if(item?.unavailable===true&&Object.keys(item).length===1)continue
    if(!versioned(item)||!validChoice(item)||Object.keys(item).length!==4||
      ids.has(item.id)||dimensions.has(item.dimension))return unknown
    ids.add(item.id)
    dimensions.add(item.dimension)
  }
  return ids.size?{status,items}:unknown
}
const validBinding=value=>typeof value==='string'&&/^[\w-]{32,128}$/.test(value)
const opaque=value=>typeof value==='string'&&/^[\w-]{43}$/.test(value)
const timestamp=value=>Number.isSafeInteger(value)&&value>0&&Number.isFinite(new Date(value).getTime())
const chatScope=value=>value==='message'||value==='thread'
function chatImpact(data,scope,id){
  if(!chatScope(scope)||!uuid(id)||data?.scope!==scope||data.id!==id||
    typeof data.version!=='string'||!/^[a-f0-9]{64}$/.test(data.version)||
    !Number.isSafeInteger(data.count)||data.count<0||(scope==='message'&&data.count!==1)||
    !Number.isSafeInteger(data.preferences)||data.preferences<0||
    Object.keys(data).some(key=>!['scope','id','version','count','preferences','request_id'].includes(key)))return
  // Expired turns may still own an independently retained preference in a thread.
  return {scope,id,version:data.version,count:data.count,preferences:data.preferences}
}
export function chatEraseDecision(preview,scope,id,confirmed){
  const impact=chatImpact(preview,scope,id)
  if(impact&&confirmed===true)return {...impact,confirmed:true}
}
export function acceptedErase(result){
  if(uuid(result?.job)&&Object.keys(result).every(key=>key==='job'||key==='request_id'))return result.job
}
export const preferenceProgress=(job,data)=>deletionProgress(job,'preference',data)
export function deletionProgress(job,scope,data){
  const stages=['UNVERIFIED','REVIEW','RECONCILE','LAB_CHECKED']
  if(!uuid(job)||!['preference','message','thread'].includes(scope)||data?.id!==job||data.scope!==scope||data.stage!=='LOCAL_ERASED'||
    !stages.includes(data.backup)||!stages.includes(data.downstream)||
    Object.keys(data).some(key=>!['id','scope','stage','created','backup','downstream','request_id'].includes(key)))return
  // PostgreSQL bigint is serialized as a decimal string by the default driver.
  const created=typeof data.created==='string'&&/^[1-9][0-9]{0,15}$/.test(data.created)?Number(data.created):data.created
  if(timestamp(created))return {stage:data.stage,created,backup:data.backup,downstream:data.downstream}
}
const validPreview=(data,locale)=>uuid(data?.challenge)&&Number.isSafeInteger(data.epoch)&&data.epoch>0&&
  ['ar-SA','en'].includes(locale)&&data.locale===locale&&data.notice==='SA-CLOSE-1'&&
  Number.isSafeInteger(data.pendingExports)&&data.pendingExports>=0
export function deletionDecision(preview,locale,confirmed){
  if(confirmed!==true||!validPreview(preview,locale))return
  const {challenge,epoch,notice}=preview
  return {challenge,epoch,locale,notice,confirmed}
}
export const validReceipt=(data,initial,previous)=>opaque(data?.credential)&&data.credential!==previous&&
  timestamp(data.deadline)&&(initial?data.stage==='ACCEPTED'&&uuid(data.id):['ACCEPTED','LOCAL_ERASED'].includes(data.stage))
export const validGuest=(data,initial,previous)=>opaque(data?.credential)&&data.credential!==previous&&
  (initial?data.state==='OPEN'&&uuid(data.id):['OPEN','ACKNOWLEDGED','CLOSED','SUPPLEMENT','APPEAL'].includes(data.state))
export const validLogout=(data,scope)=>['DEVICE','ALL_MARKET_DEVICES'].includes(scope)&&
  data?.scope===scope&&uuid(data.id)&&timestamp(data.revoked_at)
export function exportCopy(data){
  const lists=['personas','turns','preferences','candidates','consents','rights']
  const fields=['version','cutoff','locale','style','names','manifest',...lists]
  if(data?.version!=='me-sa-v1'||!timestamp(data.cutoff)||data.manifest?.chat!=='included'||
    data.manifest.risk!=='separate_review'||data.manifest.complaints!=='separate_review'||
    lists.some(k=>!Array.isArray(data[k]))||Object.keys(data).some(k=>k!=='request_id'&&!fields.includes(k)))return
  return Object.fromEntries(fields.map(k=>[k,data[k]]))
}
const esc=escapeText

if(typeof document!=='undefined')start(document.querySelector('#app'))

function start(app){
  let ar=globalThis.location?.pathname!=='/en',view='loading',config,csrf,display,state,room,selected,challenge,pendingTurn,lock,usage
  // Only public artwork. Keep the Image objects alive so CSS can reuse the decoded sheets.
  function preload(sources){
    if(typeof Image!=='function')return
    const images=sources.map(src=>{
      const image=new Image()
      image.src=src
      return image
    })
    const ready=Promise.all(images.map(async image=>image.decode())).then(()=>true,()=>false)
    return {images,ready}
  }
  async function decoded(group){
    if(!group)return false
    let timer
    try{
      return await Promise.race([group.ready,new Promise(resolve=>{timer=setTimeout(()=>resolve(false),650)})])
    }finally{clearTimeout(timer)}
  }
  const welcome=preload(['/welcome-scenes.webp','/welcome-oasis.webp'])
  let showArtwork=false,previews
  let busy=false,epoch=0,issued=0,unlocking=false,notice='',sessionDate=0,csrfDate=0
  let intent,proof,preview,tracking,category,devices,revealed=false
  let memoryOrigin,memoryDetail,memoryReceipt,memoryRows=[],loadedAt=0
  let chatReview,chatReceipt,eraseState
  let panel='',night=false,shortcut=true
  // Display preferences are scoped to this history entry. They never identify an account.
  try{
    const options=globalThis.history?.state?.qyAppearance
    night=options?.night===true
    shortcut=options?.shortcut!==false
    if(typeof options?.ar==='boolean')ar=options.ar
  }catch{/* Private browsing may disallow history access. */}
  function rememberAppearance(){
    try{
      const history=globalThis.history
      history?.replaceState({...history.state,qyAppearance:{night,shortcut,ar}},'')
    }catch{/* Keep using the in-memory choices for this page. */}
  }
  const text=(a,e)=>ar?a:e,locale=()=>ar?'ar-SA':'en'
  const tab=typeof BroadcastChannel==='function'?new BroadcastChannel('sa-member-cover'):null
  const field=name=>app.querySelector('[name="'+name+'"]')
  const button=(key,label,kind='secondary',props='')=>'<button data-do="'+key+'" type="button" class="'+kind+'" '+props+'>'+label+'</button>'
  const submit=(key,label)=>'<button class="primary" type="submit" data-do="'+key+'">'+label+'</button>'
  const subtitle=label=>'<p class="small">'+label+'</p>'
  const art=role=>'<span class="art '+role+'" aria-hidden="true"></span>'
  const title=label=>'<h1>'+label+'</h1>'
  const feedback=()=>'<p role="alert">'+esc(notice)+'</p>'
  const cancel=()=>button('cancel',text('إلغاء','Cancel'))
  const done=()=>button('done',text('رجوع','Back'))
  const helpButton=()=>button('help',text('مساعدة','Help'),'')
  const regular=()=>['age','consent','choose','chat','rooms'].includes(view)
  const brandName=()=>text('سَمَرنا','Samarna')
  const heading=()=>'<header><strong>'+brandName()+'</strong>'+
    button('language',text('English','العربية'),'','lang="'+text('en','ar-SA')+'"')+
    (view==='help'?'':helpButton())+
    (regular()?button('settings','⚙','','aria-label="'+text('الإعدادات والخصوصية','Settings and privacy')+'"'):'')+
    (shortcut?button('hide',text('إخفاء','Hide'),''):'')+(display&&view!=='settings'?button('exit',text('خروج','Sign out'),''):'')+'</header>'
  const statusMessage=key=>({
    LIMIT:text('طلبات كثيرة. انتظر قليلًا قبل المحاولة مجددًا.','Too many requests. Please wait before trying again.'),
    AUTH:text('يرجى تسجيل الدخول من جديد.','Please sign in again.'),
    INVALID:text('تحقّق من البيانات وحاول مرة أخرى.','Check your details and try again.'),
    MEMORY_CHANGED:text('تغيّرت التفضيلات أو انتهت المهلة. راجع الحالة الحالية قبل المتابعة.','Preferences changed or the time expired. Check the current state before continuing.'),
    MEMORY_UNKNOWN:text('تعذّر تأكيد النتيجة. حدّث الحالة قبل المتابعة.','We couldn’t confirm the result. Refresh before continuing.'),
    CODE:text('الرمز غير صحيح أو انتهت صلاحيته.','The code is incorrect or has expired.'),
    WAIT:text('لا يزال الرد قيد المعالجة.','Your reply is still being processed.'),
    STOP:text('لم يكتمل الرد.','No reply was delivered.'),
    SAFETY:text('إذا كنت في خطر الآن، انتقل إلى مكان آمن واطلب مساعدة فورية من جهة محلية موثوقة.','If you’re in immediate danger, move to safety and seek urgent help from a trusted local service.'),
    SIGNOUT:text('تعذّر تأكيد الخروج. أبقِ الشاشة مخفية وحاول مجددًا.','Sign-out could not be confirmed. Keep the screen hidden and try again.'),
    REAUTH:text('تحقّق من بريدك مجددًا للمتابعة.','Verify your email again to continue.'),
    IMPACT:text('لم يُقبل الطلب. تحقّق من بريدك وراجع تفاصيل الحذف من جديد.','Request not accepted. Verify your email and review deletion again.'),
    WITHDRAW:text('تعذّر تأكيد سحب الموافقة. راجع الحالة بعد التحقّق مجددًا.','Withdrawal unconfirmed. Check your choices after verifying again.'),
    RECEIPT:text('تعذّرت المتابعة. تحقّق من آخر رمز أو اطلب المساعدة.','Unable to check progress. Use your latest code or request help.'),
    SUPPORT:text('تعذّر تأكيد استلام الطلب. لم نرسل بريدًا.','We could not confirm receipt of the request. No email was sent.'),
    EXPIRED:text('انتهت صلاحية الرمز. اطلب رمزًا جديدًا.','Your code has expired. Request a new one.'),
    LONG:text('الحد الأقصى ٤٠٠٠ حرف.','The limit is 4,000 characters.'),
    UNAVAILABLE:text('الخدمة غير متاحة الآن. حاول لاحقًا.','This service is unavailable right now. Please try later.')
  }[key]||text('تعذّر إكمال الطلب. حاول مرة أخرى.','We couldn’t complete this request. Please try again.'))

  // Only an explicitly enabled member bundle loads the extension. The host keeps the
  // session, CSRF, display binding and stale-response guard private.
  const extra=globalThis.qiyuB2?.({
    app,text,locale,esc,button,roles,uuid,statusMessage,run,render,conceal,brandName,
    active:()=>view==='b2'&&enabled(),busy:()=>busy,
    request:(path,body,key,method)=>api(path,body,key,undefined,method,path.startsWith('/stor')?locale():undefined),
    appearance:()=>({night,shortcut}),
    changeLanguage:()=>{ar=!ar;rememberAppearance()}
  })
  const enabled=()=>!!extra&&config?.stories===true

  function privacyNotice(beforeEmail=false){
    const policy=config?.disclosure
    if(!policy)return ''
    const summary=beforeEmail&&policy.version==='SA-PUBLIC-1'?'<p>'+text(
      'للبالغين فقط. عند التحقق من بريدك لأول مرة، ننشئ لك حسابًا مستقلًا عن النسخة الصينية. ترسل Resend الرمز، وخادمنا في الولايات المتحدة. الدردشة مع الذكاء الاصطناعي عبر OpenAI اختيارية.',
      'Adults only. Your first verified sign-in creates an account separate from the China service. Resend sends your code. Our server is in the United States. Chat with OpenAI is optional.')+'</p>':beforeEmail?'<p>'+text(
      'للمدعوين في السعودية ممن بلغوا ١٨ عامًا. هذا الحساب مستقل عن النسخة الصينية ولا يشاركها السجل أو المزايا. نستخدم بريدك لإرسال رمز الدخول عبر Resend. خادمنا في الولايات المتحدة. الدردشة مع شخصية خيالية بالذكاء الاصطناعي اختيارية وتستخدم نموذجًا نصيًا من OpenAI. يمكنك سحب موافقتك من الإعدادات.',
      'For invited adults aged 18 or older in Saudi Arabia. This account, its history and benefits are separate from the Chinese service. We use Resend to email your sign-in code. Our server is in the United States. Optional AI chat uses an OpenAI text model. You can withdraw in Settings.')+'</p>':''
    const operator='<p>'+text('المشغّل','Operator')+' · <bdi>'+esc(policy.operator)+'</bdi></p>'
    const contact='<p>'+text('الدعم وطلبات الخصوصية','Support and privacy requests')+
      ' · <bdi dir="ltr">'+esc(policy.contact)+'</bdi></p>'
    return '<div class="pilot-notice">'+(beforeEmail?operator+summary+contact:'')+
      '<details><summary>'+text('إشعار الخصوصية','Privacy notice')+' · <bdi dir="ltr">'+esc(policy.version)+
      '</bdi></summary>'+(beforeEmail?'':operator+contact)+'<p class="policy-copy">'+esc(ar?policy.ar:policy.en)+
      '</p></details></div>'
  }
  function login(){
    const rechecking=unlocking||!!intent
    const hero=rechecking||!showArtwork?'':'<div class="hero" dir="ltr" aria-hidden="true">'+
      '<figure>'+art('leen')+'<figcaption>'+text('بين الكتب','Book nook')+'</figcaption></figure>'+
      '<figure>'+art('nada')+'<figcaption>'+text('تحت النجوم','Under the stars')+'</figcaption></figure></div>'
    return hero+'<section class="sheet">'+title(intent?operation(intent):unlocking?text('العودة بأمان','Return safely'):text('أهلًا بك في سَمَرنا','Welcome to Samarna'))+
      (rechecking?subtitle(text('تحقّق مجددًا باستخدام بريد حسابك.','Verify again with your account email.')):
        config.disclosure?'':subtitle(text('مساحة هادئة للحديث مع رفيقة بالذكاء الاصطناعي. للبالغين المدعوين فقط.','A quiet space to talk with an AI companion. For invited adults only.')))+
      privacyNotice(true)+(enabled()&&config.localSession===true?extra.localHint():'')+
      '<form autocomplete="off"><label>'+text('البريد الإلكتروني','Email address')+
      '<input name="email" dir="ltr" type="email" inputmode="email" autocomplete="off" spellcheck="false" autocapitalize="none" autocorrect="off" placeholder="name@example.com" maxlength="254" required></label>'+
      subtitle(text('اختر بريدًا لا يطّلع عليه غيرك. لا تطلب رمزًا إذا لم يكن بريدك آمنًا.','Use an inbox only you can access. If it isn’t safe, don’t request a code.'))+
      (config.disclosure?.version==='SA-PUBLIC-1'?'<label><input type="checkbox" name="registration" required>'+
        text('عمري ١٨ عامًا أو أكثر، وأطلب رمزًا لبريدي بعد قراءة إشعار الخصوصية.',
          'I’m 18 or older, have read the privacy notice and request a code for my own email.')+'</label>':'')+
      (!rechecking?'<label><input type="checkbox" name="shared">'+text('أستخدم جهازًا مشتركًا','I’m on a shared device')+'</label>':'')+
      submit('request',text('أرسل رمز التحقق','Send verification code'))+'</form>'+feedback()+(intent?cancel():'')+'</section>'
  }
  function verification(){
    if(challenge?.key)return title(text('تعذّر تأكيد الطلب','Code request unconfirmed'))+
      subtitle(text('أعد المحاولة لاستخدام الرمز الذي وصلك. إذا لم يصلنا طلبك السابق، فقد نرسل رسالة الآن.',
        'Try again to use the code you received. If your first request didn’t reach us, this may send an email.'))+
      button('retry-code',text('إعادة المحاولة','Retry code request'),'primary')+feedback()+
      button('back',text('تغيير البريد','Change email'))+(intent?cancel():'')
    return '<p class="subhead">'+text('رمز صالح لعشر دقائق','Valid for 10 minutes')+'</p>'+
      title(text('تحقّق من بريدك','Check your inbox'))+
      subtitle(text('إذا كان بريدك مؤهلًا فستصلك رسالة برمز من ستة أرقام.','If your address is eligible, you’ll receive a six-digit code.'))+
      '<form autocomplete="off"><label>'+text('رمز التحقق','Verification code')+
      '<input name="code" dir="ltr" inputmode="numeric" autocomplete="one-time-code" maxlength="12" required></label>'+
      submit('verify',text('تحقّق من الرمز','Verify code'))+'</form>'+feedback()+
      '<div class="pair">'+button('back',text('تغيير البريد','Change email'),'')+button('resend',text('أعد الإرسال','Resend'))+'</div>'+(intent?cancel():'')
  }
  function age(){
    const stamp='<span class="stamp" aria-hidden="true"></span>'
    if(!canDeclare(state.age,config.ageDeclaration)){
      const restricted=state.age==='MINOR'||state.age==='REVIEW'
      const message=state.age==='MINOR'?text('الدردشة متاحة لمن بلغوا ١٨ عامًا فقط.','Chat is available only to people aged 18 or older.'):
        restricted?text('لا يمكن تغيير إقرار العمر لهذا الحساب هنا.','This account’s age declaration can’t be changed here.'):
        text('تعذّر تأكيد حالة الإقرار. يمكنك تحديث الحالة دون إرسال إقرار جديد.','Your declaration status is unavailable. You can check again without resubmitting.')
      return stamp+title(text('الدردشة غير متاحة','Chat unavailable'))+subtitle(message)+
        subtitle(text('لا تزال المساعدة وإعدادات الخصوصية متاحة لك.','Help and privacy settings are still available.'))+
        (restricted?'':button('age-status',text('تحديث الحالة','Check status')))+feedback()
    }
    return stamp+title(text('إقرار العمر','Age declaration'))+
      subtitle(text('الدردشة لمن بلغوا ١٨ عامًا فقط. لا نطلب تاريخ ميلادك أو وثائق هويتك أو بياناتك الحيوية.',
        'Chat is for adults aged 18 or older. We don’t collect your date of birth, ID documents or biometric data here.'))+
      '<fieldset class="age-choice"><legend>'+text('أُقرّ بأنّ','I declare that')+'</legend>'+
      '<label><input type="radio" name="adult" value="yes" autocomplete="off">'+text('عمري ١٨ عامًا أو أكثر','I am 18 or older')+'</label>'+
      '<label><input type="radio" name="adult" value="no" autocomplete="off">'+text('عمري أقل من ١٨ عامًا','I am under 18')+'</label></fieldset>'+
      subtitle(text('لن تتمكّن من تغيير إجابتك هنا بعد إرسالها.','You can’t change your answer here after submitting it.'))+
      button('declare-age',text('إرسال إقراري','Submit my declaration'),'primary','disabled')+feedback()
  }
  function consent(){
    const n=config.notices?.SERVICE?.[locale()]
    if(!n?.text||!n.notice||!n.version)return subtitle(statusMessage('UNAVAILABLE'))
    return title(text('قبل أن نبدأ','Before we begin'))+'<p>'+esc(n.text)+'</p>'+
      (privacyNotice()||subtitle(text('نسخة ','Version ')+'<bdi dir="ltr">'+esc(n.version)+'</bdi>'))+
      (state.needsReagreement&&!state.canReagree?button('reagree',operation('reagree'),'primary'):
        button('accept',text('الموافقة على الدردشة','Agree to chat'),'primary'))+
      button('defer',text('ليس الآن','Not now'))+feedback()
  }
  function operation(key){
    return {
      export:text('نسخة من بياناتي','Export my data'),
      delete:text('حذف الحساب','Delete account'),
      'exit-all':text('الخروج من جميع الأجهزة','Sign out everywhere'),
      reagree:text('تحقّق للعودة إلى الدردشة','Verify to return to chat')
    }[key]
  }
  const localDate=stamp=>new Intl.DateTimeFormat(locale(),{timeZone:'Asia/Riyadh',calendar:'gregory',
    dateStyle:'medium',timeStyle:'short'}).format(stamp)
  function settings(){
    const choice=state?.choices?.SERVICE
    return title(text('الإعدادات والخصوصية','Settings and privacy'))+privacyNotice()+
      '<div class="panel">'+subtitle(text('الدردشة','Chat')+' · '+(state?.consent?text('مفعّلة','On'):text('متوقفة','Off')))+
      (choice?subtitle(text('آخر اختيار بتوقيت الرياض · ','Last choice, Riyadh time · ')+esc(localDate(Number(choice.changed)))+' · <bdi dir="ltr">'+esc(choice.version)+'</bdi>'):'')+
      (state?.consent?button('withdraw',text('سحب موافقة الدردشة','Withdraw chat consent')):
        adultStatus(state?.age)?button('review',text('مراجعة الموافقة','Review consent')):'')+'</div>'+
      '<div class="menu">'+(memberView(state)==='chat'?memoryButton():'')+
      button('export',operation('export'))+button('devices',text('الأجهزة المتصلة','Signed-in devices'))+
      button('exit',text('الخروج من هذا الجهاز','Sign out on this device'))+button('exit-all',operation('exit-all'))+
      button('delete',operation('delete'),'danger')+'</div>'+feedback()+done()
  }
  function deviceList(){
    return title(text('الأجهزة المتصلة','Signed-in devices'))+
      subtitle(text('ساعة بدء الجلسة بتوقيت الرياض','Session start hour in Riyadh'))+
      devices.map(entry=>'<div class="panel"><strong>'+(entry.current?text('هذا الجهاز','This device'):text('جهاز آخر','Other device'))+
        (entry.shared?text(' · مشترك',' · Shared'):'')+(entry.locked?text(' · مقفل',' · Locked'):'')+'</strong>'+
        subtitle(esc(localDate(Number(entry.hour))))+'</div>').join('')+
      button('exit-all',operation('exit-all'))+feedback()+cancel()
  }
  function withdraw(){
    const n=config.notices.SERVICE[locale()]
    return title(text('سحب موافقة الدردشة؟','Withdraw chat consent?'))+
      '<p>'+esc(n.text)+'</p>'+(privacyNotice()||subtitle(text('نسخة ','Version ')+esc(n.version)))+
      subtitle(text('سيتوقف استخدام الألقاب والتفضيلات. لن تُحذف محادثاتك، وستبقى حقوقك متاحة.',
        'Nicknames and preferences will stop. Your chats won’t be deleted. You can still access your data rights.'))+
      button('confirm-withdraw',text('سحب الموافقة','Withdraw consent'),'primary')+feedback()+cancel()
  }
  function exportScreen(){
    return title(operation('export'))+
      (enabled()?extra.exportNotice():'')+
      '<p>'+text('تشمل النسخة إعداداتك وشخصياتك وتفضيلاتك وموافقاتك وحالة طلباتك ومحادثاتك المحفوظة، حتى المحادثات دون ذكريات.',
        'Your copy includes settings, characters, preferences, consent choices, request status and retained chats, including chats without memory.')+'</p>'+
      subtitle(text('لا تشمل النسخة تفاصيل الشكاوى أو سجلات السلامة.','The copy excludes complaint details and safety records.'))+
      '<aside class="panel">'+text('سيبقى ملف JSON على هذا الجهاز حتى بعد الخروج. احفظه فقط في مكان خاص.',
        'The JSON file will stay on this device after sign-out. Save it only in a private place.')+'</aside>'+
      button('download',text('تنزيل نسختي','Download my copy'),'primary')+feedback()+cancel()
  }
  function deletion(){
    return title(text('حذف حسابك نهائيًا؟','Permanently delete your account?'))+
      '<p>'+text('سيُعطّل حسابك، وتنتهي كل الجلسات والمحادثات الجارية. يشمل الحذف محادثاتك وشخصياتك وتفضيلاتك.',
        'Your account will be disabled. All sessions and active chats will end. Deletion covers your chats, characters and preferences.')+'</p>'+
      '<aside class="panel">'+text('التنزيلات المعلّقة · ','Pending downloads · ')+preview.pendingExports.toLocaleString(locale())+
      subtitle(text('ستُلغى أذونات التنزيل. يمكنك الرجوع لتنزيل نسخة أولًا.','Download permissions will expire. Go back to download a copy first.'))+'</aside>'+
      subtitle(text('تُتابع إزالة البيانات لدى الخدمات المرتبطة ومن النسخ الاحتياطية بشكل منفصل. قد تُعزل سجلات يلزم الاحتفاظ بها قانونًا.',
        'Erasure at connected services and in backups is tracked separately. Records subject to legal holds may be kept separately.'))+
      subtitle(text('ستحصل على رمز للمتابعة دون تسجيل الدخول.','You’ll get a code to track progress without signing in.'))+
      '<label><input type="checkbox" name="confirmed">'+text('أفهم أن حذف حسابي لا يمكن التراجع عنه وأوافق عليه.',
        'I understand that deletion is irreversible and agree to delete my account.')+'</label>'+
      button('confirm-deletion',text('تأكيد حذف الحساب','Confirm account deletion'),'primary danger','disabled')+feedback()+cancel()
  }
  function exitAll(){
    return title(operation('exit-all'))+
      subtitle(text('سينتهي تسجيل الدخول على هذا الجهاز وجميع أجهزتك في هذه الخدمة.','This will end all your sessions for this service, including this device.'))+
      button('confirm-exit-all',operation('exit-all'),'primary')+feedback()+cancel()
  }
  function categoryLabel(value){
    return {UNSAFE_MAIL:text('بريدي غير آمن','My email isn’t safe'),ACCESS_LOST:text('لا أستطيع الدخول','I can’t sign in'),
      RECEIPT_LOST:text('فقدت رمز متابعة الحذف','I lost my deletion code'),THIRD_PARTY:text('طلب يخص شخصًا آخر','Concern about someone else')}[value]
  }
  function help(){
    return title(text('المساعدة والأمان','Help and safety'))+
      '<div class="panel">'+statusMessage('SAFETY')+subtitle(text('لا توفر هذه الصفحة استجابة للطوارئ.','This page cannot provide emergency assistance.'))+'</div>'+
      subtitle(text('يمكنك طلب المساعدة دون تسجيل الدخول أو إرسال بريد إلكتروني.','You can request help without signing in or sending email.'))+privacyNotice()+
      '<div class="menu">'+button('unsafe',categoryLabel('UNSAFE_MAIL'))+button('access',categoryLabel('ACCESS_LOST'))+
      button('lost',categoryLabel('RECEIPT_LOST'))+button('third-party',categoryLabel('THIRD_PARTY'))+'</div>'+
      '<label>'+text('آخر رمز متابعة','Latest tracking code')+
      '<input name="credential" type="password" dir="ltr" autocomplete="off" spellcheck="false" autocapitalize="none" autocorrect="off"></label>'+
      subtitle(text('يتغيّر الرمز بعد كل استعلام ناجح. احتفظ بآخر رمز فقط.','Each successful check replaces your code. Keep only the latest one.'))+
      button('receipt-lookup',text('متابعة طلب الحذف','Track account deletion'))+button('guest-status',text('متابعة طلب المساعدة','Track support request'))+
      feedback()+done()
  }
  function requestHelp(){
    return title(categoryLabel(category))+
      '<p>'+text('سنرسل نوع الطلب فقط. لن نراسل بريدك أو عائلتك. سيظهر رمز خاص للمتابعة.',
        'Only the request category is submitted. We won’t email you or contact family. You’ll receive a private tracking code here.')+'</p>'+
      subtitle(text('قد يلزم تحقّق مستقل. لا يؤدي تقديم الطلب إلى استعادة الحساب أو تغيير حالة الحذف.',
        'Independent verification may be needed. A request cannot restore an account or change deletion status.'))+
      button('request-help',text('تقديم طلب المساعدة','Submit support request'),'primary')+feedback()+button('cancel',text('إلغاء','Cancel'))
  }
  function progress(value){
    if(value==='REVIEW')return text('بانتظار المراجعة','Needs review')
    if(value==='RECONCILE')return text('جارٍ التحقّق','Checking')
    return text('لم يُؤكّد بعد','Not yet verified')
  }
  function receipt(){
    return title(text('متابعة طلب الحذف','Deletion progress'))+
      '<p>'+text('قُبل طلبك وعُطّل حسابك. لم يكتمل التحقّق من الحذف في كل الأنظمة.',
        'Request accepted. Your account is disabled. Erasure has yet to be verified everywhere.')+'</p>'+
      (tracking.id?'<p data-reference>'+text('رقم الطلب','Request number')+'<br><bdi dir="ltr">'+esc(tracking.id)+'</bdi></p>':'')+
      '<div class="panel">'+text('البيانات المحلية · ','Local data · ')+(tracking.stage==='LOCAL_ERASED'?text('حُذفت','Erased'):text('قيد الانتظار','Pending'))+
      '<br>'+text('الخدمات المرتبطة · ','Connected services · ')+progress(tracking.downstream)+
      '<br>'+text('النسخ الاحتياطية · ','Backups · ')+progress(tracking.backup)+'</div>'+
      subtitle(text('تنتهي صلاحية الرمز بتوقيت الرياض في ','Tracking expires in Riyadh on ')+esc(localDate(tracking.deadline)))+
      trackingControls('receipt')
  }
  function guest(){
    const statuses={OPEN:text('تم الاستلام','Received'),ACKNOWLEDGED:text('قيد المعالجة','In review'),CLOSED:text('مغلق','Closed'),
      SUPPLEMENT:text('يلزم تقديم معلومات إضافية','More information needed'),APPEAL:text('إعادة نظر','Appeal')}
    const reasons={REVIEWED:text('تمت مراجعة الطلب','Request reviewed'),NEEDS_VERIFICATION:text('يلزم تحقّق مستقل','Independent verification required'),
      ACTION_TAKEN:text('اتُّخذ إجراء','Action taken')}
    return title(text('طلب المساعدة','Support request'))+'<p>'+statuses[tracking.state]+'</p>'+
      (Object.hasOwn(reasons,tracking.reason)?subtitle(reasons[tracking.reason]):'')+trackingControls('guest')
  }
  function trackingControls(kind){
    return '<div class="panel">'+subtitle(text('يتغيّر الرمز بعد كل استعلام. احفظ آخر رمز بمكان خاص قبل المغادرة أو الإخفاء.',
      'Each check replaces your code. Save the latest one privately before leaving or hiding this page.'))+
      (revealed?'<code dir="ltr" data-credential translate="no">'+esc(tracking.credential)+'</code>':'')+
      button('reveal',revealed?text('إخفاء الرمز','Hide code'):text('إظهار الرمز في مكان خاص','Reveal code in private'))+'</div>'+
      button('refresh-'+kind,text('تحديث الحالة','Check status'),'primary')+feedback()+button('done',text('إنهاء','Finish'))
  }
  function receiptLost(){
    return title(text('لم تتأكد حالة الطلب','Request status unknown'))+
      '<p>'+text('لا تُعد إرسال طلب الحذف. إذا كان لديك آخر رمز، استخدمه في صفحة المساعدة. وإلا يمكنك طلب مراجعة دون بريد إلكتروني.',
        'Do not submit deletion again. If you have your latest code, check it in Help. Otherwise, request review without email.')+'</p>'+
      button('lost',categoryLabel('RECEIPT_LOST'),'primary')+feedback()+done()
  }
  function choose(){
    return title(text('مع من تودّ الحديث؟','Who would you like to meet?'))+
      subtitle(text('شخصيات خيالية بالغة تعمل بالذكاء الاصطناعي.','These are fictional adult AI companions.'))+
      '<div class="choices">'+Object.entries(roles).map(([key,[name,description]])=>
        button(key,art(key)+'<span><strong>'+text(...name)+'</strong><small>'+text(...description)+'</small></span>','','aria-pressed="'+(selected===key)+'"')).join('')+
      '</div>'+button('create',text('ابدأ المحادثة','Start conversation'),'primary',selected?'':'disabled')+feedback()
  }
  let sending=false
  const resumeAll=()=>button('resume-all',text('استئناف كل المحادثات','Resume all chats'),'primary')
  const memoryButton=()=>button('memory',text('الذاكرة','Memory'),'')
  const memoryBack=()=>button('memory-back',text('رجوع','Back'))
  const memoryScope=()=>subtitle(text('لهذه الرفيقة فقط، في المحادثات التي تستخدم الذاكرة اليدوية.','Only for this companion in chats that use manual memory.'))
  const choiceName=item=>text(preferences[item.value][1],preferences[item.value][2])
  const quote=value=>'<blockquote dir="auto" translate="no">'+esc(value)+'</blockquote>'
  const rowButton=(key,label,row,style='secondary')=>button(key,label,style,'data-row="'+(memoryRows.push(row)-1)+'"')
  const newManual=()=>manualAllowed(state)&&!state.paused?button('new-manual',text('محادثة جديدة بالذاكرة اليدوية','New chat with manual memory'),'primary'):''
  const toggleLabel=on=>on?text('تفعيل الذاكرة اليدوية','Enable manual memory'):text('إيقاف الذاكرة اليدوية','Turn off manual memory')
  const undoLabel=seconds=>text('تراجع عن الرفض','Undo rejection')+' · '+seconds.toLocaleString(locale())+text(' ث','s')
  const validCandidate=item=>versioned(item)&&validChoice(item)&&uuid(item.source)&&['PENDING','REJECTED'].includes(item.state)
  function candidateSource(item){
    const turn=state.turns.find(t=>t.id===item.source)
    if(validMessage(turn)&&state.threads.some(r=>r.id===turn.thread&&r.mode==='MANUAL'))return turn
  }
  function compareChoices(item,prior){
    return (prior?subtitle(text('التفضيل الحالي · ','Current preference · ')+choiceName(prior)):'')+
      '<strong>'+text('التفضيل المقترح · ','Proposed preference · ')+choiceName(item)+'</strong>'
  }
  function candidateCard(item){
    const turn=candidateSource(item),prior=state.assets.find(a=>a.dimension===item.dimension)
    const seconds=undoSeconds(item,loadedAt,performance.now())
    if(!turn||item.state==='REJECTED'&&!seconds)return ''
    const controls=state.paused?'':item.state==='REJECTED'?rowButton('undo',undoLabel(seconds),item):
      rowButton('confirm',prior?text('مراجعة الاستبدال','Review replacement'):text('تأكيد الحفظ','Confirm preference'),item,'primary')+
      rowButton('reject',text('رفض','Reject'),item)
    return '<article data-candidate="'+item.state+'" class="panel">'+
      subtitle((item.state==='REJECTED'?text('مرفوض','Rejected'):text('بانتظار موافقتك','Pending your approval'))+
        ' · '+text('محادثة ','Chat ')+(state.threads.findIndex(r=>r.id===turn.thread)+1).toLocaleString(locale()))+
      quote(turn.body)+compareChoices(item,prior)+memoryScope()+controls+'</article>'
  }
  function assetCard(item){
    const enabled=state.memory===true,active=item.state==='ACTIVE',conflict=item.state==='CONFLICT'
    const status=conflict?text('متوقف بسبب تعارض','Paused after a conflict'):active&&enabled?text('نشط','Active'):text('متوقف','Paused')
    return '<article data-asset="'+item.state+'" class="panel"><strong>'+choiceName(item)+'</strong>'+subtitle(status)+
      (conflict?subtitle(text('لاستبداله، أرسل تفضيلك في رسالة مستقلة ثم أكّد الاستبدال.',
        'To replace it, send a new preference in a separate message and confirm the replacement.')):'')+
      (item.value==='ALLOWED'&&state.style?.few?subtitle(text('إعداد تقليل الأسئلة له الأولوية.','Your fewer questions setting takes priority.')):'')+
      (item.expired?subtitle(text('انتهت صلاحية الرسالة الأصلية.','The original message has expired.')):'')+
      '<div class="memory-actions">'+
      (enabled&&item.expired===false?rowButton('source',text('الرسالة الأصلية','Source'),item):'')+
      (enabled&&!conflict&&!state.paused?rowButton(active?'suspend':'restore',active?text('إيقاف مؤقت','Pause'):text('استئناف','Resume'),item):'')+
      rowButton('erase',text('حذف','Delete'),item,'secondary danger')+'</div></article>'
  }
  function deletionReceipt(receipt=memoryReceipt){
    if(!receipt)return ''
    const {id,result,waiting,scope}=receipt
    const subject=chatScope(scope)?'chat':'memory'
    const received=scope==='thread'?text('تم استلام طلب حذف المحادثة','Conversation deletion request received'):
      scope==='message'?text('تم استلام طلب حذف الرسالة والرد','Message and reply deletion request received'):
      text('تم استلام طلب حذف التفضيل','Preference deletion request received')
    const target=status=>status==='LAB_CHECKED'?text('فحص تجريبي فقط','Test check only'):progress(status)
    return '<section class="panel" data-'+subject+'-receipt data-'+subject+'-stage="'+(result?.stage??'UNKNOWN')+'" aria-live="polite">'+
      '<strong>'+received+'</strong>'+
      '<bdi dir="ltr" translate="no">'+esc(id)+'</bdi>'+
      (result?subtitle(text('بتوقيت الرياض · ','Riyadh time · ')+esc(localDate(result.created)))+
        '<p>'+text('البيانات المحلية · حُذفت','Local data · Removed')+
        '<br>'+text('الخدمات المرتبطة · ','Connected services · ')+target(result.downstream)+
        '<br>'+text('النسخ الاحتياطية · ','Backups · ')+target(result.backup)+'</p>'+
        subtitle(text('المراجعة والفحص التجريبي لا يؤكدان الحذف خارج الخدمة.',
          'Review and test checks don’t confirm erasure outside this service.')):
        subtitle(waiting?text('جارٍ جلب الحالة…','Checking progress…'):text('حالة الحذف غير معروفة حاليًا.','Deletion progress is currently unknown.')))+
      button(subject+'-progress',text('تحديث حالة الحذف','Check deletion progress'))+'</section>'
  }
  function memory(){
    if(memoryReceipt?.refreshNeeded)return deletionReceipt()+memoryBack()
    const on=state.memory===true
    const pending=on?state.candidates.map(candidateCard).join(''):''
    const saved=state.assets.map(assetCard).join('')
    return title(text('الذاكرة اليدوية','Manual memory'))+deletionReceipt()+memoryScope()+feedback()+
      (on?newManual():subtitle(text('الذاكرة متوقفة. تبقى محادثاتك دون ذكريات كما هي.','Memory is off. Chats without memory stay that way.')))+
      button(on?'memory-off':'memory-on',toggleLabel(!on),on?'secondary':'primary')+
      (state.assets.some(a=>a.state==='PAUSED')?subtitle(text('بعد التفعيل، اختر كل تفضيل لاستئنافه على حدة.','Once memory is on, resume paused preferences one at a time.')):'')+
      pending+saved+(!pending&&!saved?subtitle(text('لا توجد تفضيلات محفوظة.','No saved preferences.')):'')+memoryBack()
  }
  function memoryConsent(){
    const on=memoryDetail.on,n=config.notices?.MEMORY?.[locale()]
    if(!n?.text||!n.version||!n.notice)return subtitle(statusMessage('UNAVAILABLE'))+memoryBack()
    return title(toggleLabel(on))+'<p>'+esc(n.text)+'</p>'+memoryScope()+
      subtitle(on?text('لن نراجع المحادثات السابقة أو نستأنف التفضيلات تلقائيًا. ابدأ محادثة جديدة بالذاكرة اليدوية حين تريد.',
        'Older chats won’t be scanned. Paused preferences stay paused. Start a new manual memory chat when you choose.'):
        text('سيتوقف استخدام تفضيلاتك وتُلغى المقترحات المعلّقة. ستبقى المحادثات والتفضيلات المحفوظة.',
          'Saved preferences will pause and pending suggestions will be discarded. Your chats and saved preferences will remain.'))+
      (privacyNotice()||subtitle(text('نسخة ','Version ')+'<bdi dir="ltr">'+esc(n.version)+'</bdi>'))+
      button('confirm-memory',on?text('أوافق على الحفظ اليدوي','I agree to manual saving'):toggleLabel(false),'primary')+memoryBack()
  }
  function memoryPick(){
    const {turn}=memoryDetail
    return title(text('ماذا تريد أن تحفظ؟','What would you like to save?'))+quote(turn.body)+
      '<fieldset class="age-choice"><legend>'+text('اختر التفضيل المطابق','Select the matching preference')+'</legend>'+
      '<label><input name="preference" type="radio" value="'+turn.eligible.value+'" autocomplete="off">'+choiceName(turn.eligible)+'</label></fieldset>'+
      memoryScope()+subtitle(text('لن يُستخدم التفضيل حتى تؤكده في الخطوة التالية.','This preference won’t be used until you confirm it in the next step.'))+
      button('candidate',text('مراجعة التفضيل','Review preference'),'primary','disabled')+memoryBack()
  }
  function memoryReplace(){
    const {item,prior,turn}=memoryDetail
    return title(text('استبدال التفضيل؟','Replace preference?'))+quote(turn.body)+compareChoices(item,prior)+
      subtitle(text('سيحلّ التفضيل الجديد محلّ السابق ويصبح نشطًا.','The new preference will replace the previous one and become active.'))+
      memoryScope()+button('replace',text('تأكيد الاستبدال','Confirm replacement'),'primary')+memoryBack()
  }
  function memoryDelete(){
    return title(text('حذف التفضيل؟','Delete preference?'))+'<strong>'+choiceName(memoryDetail.item)+'</strong>'+
      subtitle(text('سيتوقف استخدامه وتُلغى المقترحات المرتبطة. ستبقى الرسالة الأصلية في المحادثة.',
        'Use of this preference will stop and linked suggestions will be removed. The original chat message will stay.'))+
      button('erase-ok',text('تأكيد الحذف','Confirm deletion'),'primary danger')+memoryBack()
  }
  function memorySource(){
    return title(text('الرسالة الأصلية','Original message'))+'<strong>'+choiceName(memoryDetail.item)+'</strong>'+
      quote(memoryDetail.body)+memoryScope()+memoryBack()
  }
  function memoryRefs(){
    const {status,items}=memoryDetail
    const expired=text('لم يعد هذا التفضيل متاحًا.','This preference is no longer available.')
    const labels={VERIFIED_EMPTY:text('لم يُرسَل أي تفضيل محفوظ إلى النموذج مع هذا الرد.','No saved preferences were sent to the model for this reply.'),
      UNKNOWN:text('سجل هذا الرد غير متاح.','The record for this reply is unavailable.'),
      UNAVAILABLE:expired,INACCESSIBLE:text('لا يمكن عرض هذه المعلومات.','This information can’t be accessed.')}
    return title(text('ما الذي أُرسل مع هذا الرد؟','What was sent for this reply?'))+
      '<div class="panel" data-evidence="'+status+'">'+(status==='RECORDED'?items.map(item=>'<p>'+
        (item.unavailable?expired:choiceName(item))+'</p>').join(''):labels[status])+'</div>'+
      subtitle(text('قد يُستخدم سياق هذه المحادثة وإعداداتك أيضًا.','This chat and your settings can also inform the reply.'))+memoryBack()
  }
  const roomMode=entry=>entry.mode==='NO_MEMORY'?text('دون ذكريات','Without memory'):text('تفضيلات يدوية','Manual preferences')
  const roomName=i=>text('محادثة ','Conversation ')+(i+1).toLocaleString(locale())
  function chatDelete(){
    const {impact,item,index}=chatReview,whole=impact.scope==='thread'
    return title(whole?text('حذف المحادثة بأكملها؟','Delete the entire conversation?'):
      text('حذف الرسالة والرد؟','Delete this message and reply?'))+
      (whole?'<strong>'+roomName(index)+' · '+roomMode(item)+(item.paused?text(' · متوقفة',' · Paused'):'')+'</strong>':
        '<div class="panel" data-turn-preview>'+subtitle(text('رسالتك','Your message'))+quote(item.body)+
          subtitle(text('رد الرفيقة','Companion reply'))+quote(item.reply)+'</div>')+
      '<div class="panel" data-impact="'+impact.scope+'">'+
      '<p>'+text('الرسائل الظاهرة مع ردودها · ','Visible messages with replies · ')+
      '<bdi data-impact-count="'+impact.count+'">'+impact.count.toLocaleString(locale())+'</bdi></p>'+
      '<p>'+text('التفضيلات المرتبطة · ','Linked preferences · ')+
      '<bdi data-impact-preferences="'+impact.preferences+'">'+impact.preferences.toLocaleString(locale())+'</bdi></p></div>'+
      subtitle(whole?text('تُحذف المحادثة بكل رسائلها وردودها، والتفضيلات والمقترحات المستمدة منها، حتى لو انتهت صلاحية بعض الرسائل.',
        'The whole conversation will be removed, including its messages, replies and linked preferences or suggestions, even from expired messages.'):
        text('ستُحذف الرسالة والرد والتفضيلات والمقترحات المرتبطة بهما. ستبقى بقية المحادثة.',
          'This message, its reply and linked preferences or suggestions will be removed. The rest of the conversation will stay.'))+
      subtitle(text('لا يمكن التراجع عن الحذف.','Deletion can’t be undone.'))+
      button('confirm-erase',text('تأكيد الحذف','Confirm deletion'),'primary danger')+cancel()+feedback()
  }
  function chatResult(){
    const message=eraseState==='CHANGED'?
      text('تغيّر نطاق الحذف أو لم يعد العنصر متاحًا. أُلغيت المعاينة السابقة. راجع الحالة الحالية قبل المحاولة مجددًا.',
        'The deletion scope changed or the item is no longer available. Review the current state before starting over.'):
      eraseState==='PREVIEW_FAILED'?
      text('تعذّرت معاينة الحذف. لم نرسل طلب حذف.','Deletion details are unavailable. No deletion request was sent.'):
      text('لم نتمكن من تأكيد استلام طلب الحذف. لا تُعد إرساله. حدّث الحالة أو استخدم المساعدة.',
        'We couldn’t confirm receipt of your deletion request. Do not submit it again. Refresh or use Help.')
    return title(text('حالة الحذف','Deletion status'))+
      (chatReceipt?deletionReceipt(chatReceipt):'<p data-delete-state="'+eraseState+'">'+message+'</p>')+
      button('done',chatReceipt?text('رجوع','Back'):text('تحديث الحالة','Refresh status'))+feedback()
  }
  function rooms(){
    return (roomPage()?'':title(text('اختر محادثة','Choose a conversation')))+
      state.threads.map((entry,i)=>'<div data-room="'+i+'" data-room-mode="'+esc(entry.mode)+'" data-room-paused="'+(entry.paused===true)+'">'+
        button((entry.paused?'unpause-':'room-')+i,(entry.paused?text('استئناف المحادثة ','Resume conversation ')+(i+1).toLocaleString(locale()):roomName(i))+
          '<small>'+roomMode(entry)+'</small>','',entry.paused&&state.paused?'disabled':'')+
        rowButton('erase-thread',text('حذف','Delete'),entry,'danger')+'</div>').join('')+
      (state.paused?resumeAll():button('new',text('محادثة جديدة دون ذكريات','New chat without memory'),'primary')+newManual())+memoryButton()+feedback()
  }
  function allowance(){
    if(!usage)return ''
    const left=usage.remainingRounds.toLocaleString(locale())
    return '<aside class="allowance">'+
      subtitle(text('المتبقي اليوم '+left+' من ١٠٠ رسالة.','Today you have '+left+' of 100 messages left.'))+
      subtitle(text('يتجدّد الحدّ بتوقيت الرياض ','Resets in Riyadh at ')+esc(localDate(usage.resetsAt)))+
      subtitle(usage.endsAt===null?text('تبدأ فترة الـ٣٥ يومًا مع أول رد ناجح.','Your 35 days start with the first successful reply.'):
        text(usage.expired?'انتهت الفترة في ':'تنتهي الفترة في ',usage.expired?'Ended on ':'Ends on ')+esc(localDate(usage.endsAt)))+'</aside>'
  }
  function turnControls(){
    if(state.paused||room.paused)return (state.paused?resumeAll():button('resume-room',text('استئناف هذه المحادثة','Resume this chat'),'primary'))+
      button('rooms',text('المحادثات','Chats'),'')
    return '<div class="turn-controls">'+
      (pendingTurn?'':button('rooms',text('المحادثات','Chats'),'')+memoryButton())+
      button('pause-room',text('إيقاف هذه المحادثة مؤقتًا','Pause this chat'),'')+
      button('pause-all',text('إيقاف الكل مؤقتًا','Pause all chats'),'')+'</div>'
  }
  async function changeTurn(key){
    if(key==='rooms'){panel='';room=null;usage=undefined;view='rooms';return}
    if(key==='cancel-turn'){
      const id=pendingTurn
      const result=await api('/turns/cancel',{id})
      if(result.id!==id||result.state!=='CANCELLED')throw Error('UNAVAILABLE')
      pendingTurn=undefined
      notice=text('تم إيقاف الردّ.','Reply stopped.')
      return load()
    }
    const paused=key==='pause-room'||key==='pause-all'
    if(key==='pause-all'||key==='resume-all'){
      const result=await api('/companion-access',{paused})
      if(!result.ok)throw Error('UNAVAILABLE')
      pendingTurn=undefined
      return load()
    }
    const target=key.startsWith('unpause-')?state.threads[Number(key.slice(8))]:room
    if(!target||target.paused===paused)throw Error('INVALID')
    const result=await api('/conversations/pause',{id:target.id,paused})
    if(result.id!==target.id||result.paused!==paused)throw Error('UNAVAILABLE')
    room={...target,paused}
    pendingTurn=undefined
    if(paused){
      state.threads=state.threads.map(entry=>entry.id===room.id?room:entry)
      usage=undefined
    }else await load()
  }
  function chat(){
    const role=state.personas[0]?.template
    if(!Object.hasOwn(roles,role))return subtitle(statusMessage('UNAVAILABLE'))
    const messages=state.turns.filter(turn=>turn.thread===room.id)
    if(enabled()){
      const tools=button('usage',text('الرصيد','Usage'),'secondary','aria-expanded="'+!!usage+'"')+allowance()+
        turnControls()+button('help',text('مساعدة','Help'))
      const turns=messages.map(m=>({
        body:m.body,reply:m.reply,
        save:!pendingTurn&&preferenceFrom(state,room,m)?rowButton('save',text('إضافة إلى الذاكرة','Add to memory'),m,''):'',
        review:!pendingTurn&&validMessage(m)?rowButton('refs',text('مصادر الرد','Reply sources'),m,'')+
          rowButton('erase-message',text('حذف الرسالة والرد','Delete message and reply'),m,'danger'):''
      }))
      const hold=state.paused||room.paused?turnControls():pendingTurn?
        (sending?subtitle(text('بانتظار الردّ…','Waiting for a reply…')):button('status',text('تحقّق من الرد','Check reply')))+
          button('cancel-turn',text('إيقاف الرد','Stop reply'))+turnControls()+helpButton()+button('exit',text('خروج','Sign out')):''
      return extra.companion({role,turns,panel,tools,hold,blocked:!!(state.paused||pendingTurn),notice,
        mode:room.mode==='NO_MEMORY'?text('دون ذكريات','Without memory'):
          manualAllowed(state)?text('ذاكرة يدوية','Manual memory'):text('الذاكرة متوقفة','Memory off')})
    }
    return '<div class="chat-head">'+art(role)+'<div><h2>'+text(...roles[role][0])+'</h2>'+
      subtitle(text('رفيقة بالذكاء الاصطناعي','AI companion')+(room.mode==='NO_MEMORY'?text(' · دون ذكريات',' · Without memory'):
        manualAllowed(state)?text(' · ذاكرة يدوية',' · Manual memory'):text(' · الذاكرة متوقفة',' · Memory off')))+'</div>'+
      button('usage',text('الرصيد','Usage'),'secondary','aria-expanded="'+!!usage+'"')+'</div>'+allowance()+
      '<ul class="log" aria-live="polite">'+(messages.length?messages.map(m=>'<li class="me"><bdi dir="auto">'+esc(m.body)+'</bdi></li>'+
      (!pendingTurn&&preferenceFrom(state,room,m)?'<li class="turn-tools own">'+
        rowButton('save',text('إضافة إلى الذاكرة','Add to memory'),m,'')+'</li>':'')+
      '<li><bdi dir="auto">'+esc(m.reply)+'</bdi></li>'+
      (!pendingTurn&&validMessage(m)?'<li class="turn-tools">'+
        rowButton('refs',text('مصادر الرد','Reply sources'),m,'')+
        rowButton('erase-message',text('حذف الرسالة والرد','Delete message and reply'),m,'danger')+'</li>':'')).join(''):'<li>'+text('اكتب حين تكون مستعدًا.','Write when you’re ready.')+'</li>')+
      '</ul><div class="composer">'+feedback()+(state.paused||room.paused?'':
      pendingTurn?(sending?subtitle(text('بانتظار الردّ…','Waiting for a reply…')):button('status',text('تحقّق من الرد','Check reply')))+
        button('cancel-turn',text('إيقاف الرد','Stop reply'),'secondary'):
      '<form><textarea name="text" rows="1" dir="auto" required autocomplete="off" spellcheck="false" aria-label="'+text('رسالتك','Your message')+
      '" placeholder="'+text('اكتب رسالة…','Write a message…')+'"></textarea>'+submit('send',text('إرسال','Send'))+'</form><small data-count dir="ltr">0 / 4000</small>')+turnControls()+'</div>'
  }

  const roomPage=()=>view==='rooms'&&enabled()&&!state.paused&&!pendingTurn
  function render(){
    extra?.stopReading()
    if(view!=='chat'&&!roomPage())panel=''
    if(view!=='memory')memoryReceipt=undefined
    memoryRows=[]
    app.dataset.view=view
    document.documentElement.dir=ar?'rtl':'ltr'
    document.documentElement.lang=locale()
    if(document.documentElement.dataset)document.documentElement.dataset.theme=night?'dark':'light'
    app.classList?.toggle('device',enabled()&&(['b2','chat','concealed'].includes(view)||roomPage()))
    document.title=view==='concealed'?text('استراحة','Break'):brandName()
    if(view==='concealed'){
      app.innerHTML=extra?'<div class="startup" role="status" aria-label="'+text('لحظة من فضلك','Loading')+'"></div>':'<section class="intro">'+title(text('استراحة','A moment away'))+feedback()+
        button('resume',text('متابعة','Continue'),'primary')+(display?button('exit',text('خروج','Sign out')):'')+helpButton()+'</section>'
    }else if(view==='login')app.innerHTML=heading()+login()
    else if(view==='chat')app.innerHTML=(enabled()?'':heading())+chat()
    else if(roomPage())app.innerHTML=extra.roomPage(rooms(),panel,state.personas[0].template)
    else if(view==='b2'&&enabled())app.innerHTML=extra.screen(notice)
    else{
      const screens={age,consent,choose,rooms,code:verification,settings,devices:deviceList,withdraw,
        'chat-delete':chatDelete,'chat-receipt':chatResult,'chat-delete-unknown':chatResult,
        memory,'memory-consent':memoryConsent,'memory-pick':memoryPick,'memory-replace':memoryReplace,
        'memory-delete':memoryDelete,'memory-source':memorySource,'memory-refs':memoryRefs,
        'memory-blocked':()=>title(text('الذاكرة اليدوية','Manual memory'))+feedback()+button('memory-reload',text('تحديث الحالة','Refresh status'),'primary'),
        export:exportScreen,deletion,'exit-all':exitAll,help,'request-help':requestHelp,guest,receipt,'receipt-lost':receiptLost,
        offline:()=>title(text('تعذّر الاتصال','Unable to connect'))+button('retry',text('إعادة المحاولة','Retry'),'primary')+feedback(),
        loading:()=>title(text('لحظة من فضلك…','One moment…'))}
      app.innerHTML=heading()+'<section class="sheet">'+screens[view]()+'</section>'
    }
    app.scrollTop=view==='chat'?app.scrollHeight:0
    if(enabled()&&(['b2','chat'].includes(view)||roomPage()))extra.painted()
    tick()
  }
  function tick(){
    for(const undo of app.querySelectorAll('[data-do=undo]')){
      const seconds=undoSeconds(memoryRows[undo.dataset.row],loadedAt,performance.now())
      if(!seconds)undo.closest('[data-candidate]').remove()
      else undo.textContent=undoLabel(seconds)
    }
    const resend=app.querySelector('[data-do=resend]')
    if(!resend||!challenge)return
    const seconds=Math.max(0,Math.ceil((issued+60000-Date.now())/1000))
    resend.disabled=seconds>0||busy
    const label=text('أعد الإرسال','Resend')+(seconds?' ('+seconds+')':'')
    if(resend.textContent!==label)resend.textContent=label
  }
  // A late response from another account or an earlier screen must never repaint after a cover.
  async function api(path,body,key=crypto.randomUUID(),expectedStatus,method=body?'POST':'GET',uiLocale){
    const mark=epoch,headers={}
    if(uiLocale)headers['X-SA-Locale']=uiLocale
    // Public support and sign-in can remain open without a session refresh. Renew before
    // sending any code or single-use credential, never by replaying a failed submission.
    const elapsed=Date.now()-csrfDate
    if(body&&(path.startsWith('/rights/')||path.startsWith('/auth/'))&&(!csrf||elapsed<0||elapsed>=720000)){
      await bootstrap()
      if(mark!==epoch)throw Error('STALE')
    }
    if(display&&!path.startsWith('/rights/'))headers['X-SA-Display']=display
    if(body)Object.assign(headers,{'Content-Type':'application/json','Idempotency-Key':key,'X-CSRF-Token':csrf})
    const res=await fetch('/me/v1'+path,{method,headers,credentials:'same-origin',mode:'same-origin',
      cache:'no-store',redirect:'error',keepalive:path==='/privacy/lock',
      signal:AbortSignal.timeout(45000),body:body?JSON.stringify(body):undefined})
    const result=res.status===204?{}:await res.json()
    if(mark!==epoch)throw Error('STALE')
    if(!res.ok)throw Object.assign(Error(res.status===401?'AUTH':result.code||'UNAVAILABLE'),{status:res.status})
    if(expectedStatus!==undefined&&res.status!==expectedStatus)throw Error('UNAVAILABLE')
    return result
  }
  async function bootstrap(){
    const current=display
    const data=await api('/bootstrap')
    if(display!==current||data.market!=='SA'||!validBinding(data.csrf))throw Error('UNAVAILABLE')
    const policy=data.disclosure,locales=['ar-SA','en']
    const versions=['SA-PILOT-1','SA-PUBLIC-1']
    if(policy!==undefined||locales.some(lang=>versions.includes(data.notices?.SERVICE?.[lang]?.version))){
      if(!versions.includes(policy?.version)||!['operator','contact','ar','en'].every(k=>
        typeof policy[k]==='string'&&policy[k].trim().length>0)||!/^\S+@[^\s@]+\.[^\s@]+$/.test(policy.contact)||
        !['SERVICE','MEMORY','ANALYTICS'].every(purpose=>locales.every(lang=>{
          const n=data.notices?.[purpose]?.[lang]
          return n?.version===policy.version&&typeof n.text==='string'&&n.text.trim()&&/^[a-f0-9]{64}$/.test(n.notice)
        })))throw Error('UNAVAILABLE')
    }
    config=data
    csrf=data.csrf
    csrfDate=Date.now()
  }
  async function load(){
    const started=performance.now()
    const next=await api('/state')
    loadedAt=started
    state=next
    view=memberView(state)
    if(view==='chat'){
      const target=roomFor(state.threads,room)
      if(!target){view='rooms';room=null}
      else room=target
    }
  }
  function clearPrivate(){
    extra?.clear()
    panel=''
    chatReview=chatReceipt=eraseState=undefined
    memoryReceipt=memoryOrigin=memoryDetail=undefined
    memoryRows=[]
    proof=preview=tracking=category=devices=intent=undefined
    revealed=false
  }
  function forget(){
    clearPrivate()
    state=selected=room=pendingTurn=display=challenge=lock=usage=undefined
    csrf=config=undefined
    unlocking=false
    notice=''
  }
  function lockScreen(){
    return api('/privacy/lock',{},undefined,200).then(result=>result.locked===true,()=>false)
  }
  function returnToVerification(){
    if(extra&&view==='concealed'&&!document.hidden&&!busy)void run('resume')
  }
  function conceal(foreign=false,leaving=false){
    if(view==='concealed'&&!foreign&&!leaving&&!busy)return
    epoch++
    busy=false
    app.removeAttribute('aria-busy')
    // A departing tab still owns its binding at this point. A sibling's rotation must never lock it.
    if(display&&!foreign&&!lock)lock=lockScreen()
    if(foreign||leaving)forget()
    clearPrivate()
    state=selected=pendingTurn=usage=undefined
    notice=''
    view='concealed'
    render()
    if(!leaving)returnToVerification()
  }
  async function anonymous(){
    const mark=epoch
    forget()
    view='offline'
    await bootstrap()
    showArtwork=await decoded(welcome)
    if(mark!==epoch)return
    view='login'
  }
  async function issue(email,shared,retry){
    const mark=epoch,reauth=unlocking||!!intent,now=Date.now()
    if(retry&&(retry!==challenge||retry.display!==display||retry.reauth!==reauth||retry.intent!==intent||
        now<retry.started||now-retry.started>=600000)){
      challenge=undefined
      view='login'
      throw Error('EXPIRED')
    }
    // Keep only an in-memory attempt across a cover. Only an explicit retry may replay
    // its original payload and key. api() uses the current CSRF token, never a cached one.
    const previous=challenge?.id?challenge:undefined
    const attempt=retry??{email,shared,intent,display,reauth,locale:locale(),started:now,key:crypto.randomUUID()}
    challenge=attempt
    view='code'
    try{
      const registration=config.disclosure?.version==='SA-PUBLIC-1'?{registration:'SA-PUBLIC-1'}:{}
      const result=await api('/auth/email-challenges',{email,locale:attempt.locale,reauth,...registration},attempt.key)
      if(mark!==epoch||attempt!==challenge)return
      if(!uuid(result.id)||!Number.isFinite(result.expires))throw Error('UNAVAILABLE')
      challenge={id:result.id,expires:result.expires,email,shared,intent}
      issued=Date.now()
      if(enabled())previews??=preload(['/story-faces-small.webp','/story-art-small.webp'])
    }catch(error){
      if(mark===epoch&&attempt===challenge&&['INVALID','LIMIT','KEY_CONFLICT','REAUTH'].includes(error.message)){
        challenge=previous
        view=previous?'code':'login'
      }
      throw error
    }
  }
  async function createRoom(mode='NO_MEMORY'){
    const next=await api('/conversations',{mode})
    if(!uuid(next.id)||next.mode!==mode)throw Error('UNAVAILABLE')
    room=next
    await load()
  }
  async function logout(all){
    const mark=epoch,scope=all?'ALL_MARKET_DEVICES':'DEVICE'
    const decision=all?{scope,reauth_id:proof}:{scope}
    clearPrivate()
    state=selected=room=pendingTurn=challenge=usage=undefined
    view='concealed'
    render()
    tab?.postMessage('changed')
    try{
      const result=await api('/auth/logout',decision,undefined,200)
      if(!validLogout(result,scope))throw Error('SIGNOUT')
    }catch{
      if(mark!==epoch)return
      if(!lock)lock=lockScreen()
      throw Error('SIGNOUT')
    }
    return anonymous()
  }
  function consentChoice(allowed){
    const {version,notice}=config.notices.SERVICE[locale()]
    return {purpose:'SERVICE',version,notice,locale:locale(),allowed,expected:state.choices?.SERVICE?.revision??0}
  }
  async function revokeConsent(){
    const mark=epoch,choice=consentChoice(false)
    clearPrivate()
    state=room=selected=usage=pendingTurn=undefined
    view='loading'
    render()
    tab?.postMessage('changed')
    try{
      const result=await api('/consents',choice,undefined,200)
      if(result.ok!==true||result.revision!==choice.expected+1)throw Error('WITHDRAW')
      await load()
      if(state.consent!==false)throw Error('WITHDRAW')
    }catch{
      if(mark!==epoch)return
      conceal()
      notice=statusMessage('WITHDRAW')
      render()
    }
  }
  async function prepareDeletion(){
    preview=undefined
    view='loading'
    render()
    const next=await api('/account-deletion-challenges',{reauth:proof,locale:locale()},undefined,200)
    if(!validPreview(next,locale()))throw Error('IMPACT')
    preview=next
    view='deletion'
  }
  async function confirmDeletion(){
    const decision=deletionDecision(preview,locale(),field('confirmed')?.checked)
    if(!decision)throw Error('INVALID')
    clearPrivate()
    view='loading'
    render()
    const mark=epoch
    tab?.postMessage('changed')
    let accepted
    try{
      const result=await api('/account-deletions',decision,undefined,202)
      if(validReceipt(result,true))accepted=result
    }catch(error){
      if(mark!==epoch)return
      if(['IMPACT','CONFIRM','REAUTH'].includes(error.message)){
        view='settings'
        notice=statusMessage(error.message==='REAUTH'?'REAUTH':'IMPACT')
        return
      }
      // The server might have committed and closed every session. Never replay an uncertain submission.
    }
    forget()
    tracking=accepted
    view=accepted?'receipt':'receipt-lost'
    // Prove acceptance independently of the new anonymous CSRF binding or any later network failure.
    void bootstrap().catch(()=>{
      if(epoch===mark&&view==='receipt'&&!csrf){
        notice=statusMessage('UNAVAILABLE')
        render()
      }
    })
  }
  async function download(){
    const {grant}=await api('/data-exports',{reauth:proof},undefined,201)
    if(!opaque(grant))throw Error('UNAVAILABLE')
    const data=await api('/data-exports/download',{grant},undefined,200)
    const copy=enabled()?extra.exportCopy(data,exportCopy):exportCopy(data)
    if(!copy)throw Error('UNAVAILABLE')
    const url=URL.createObjectURL(new Blob([JSON.stringify(copy)],{type:'application/json'}))
    try{
      const anchor=document.createElement('a')
      anchor.href=url
      anchor.download='my-data.json'
      anchor.click()
    }finally{setTimeout(()=>URL.revokeObjectURL(url),1000)}
    clearPrivate()
    view='settings'
  }
  async function track(guestRequest){
    const mark=epoch
    const credential=tracking?.credential??field('credential')?.value.trim()
    if(field('credential'))field('credential').value=''
    revealed=false
    if(!opaque(credential))throw Error('RECEIPT')
    if(tracking)render()
    try{
      const result=await api(guestRequest?'/rights/requests/status':'/rights/receipt-lookup',{credential},undefined,200)
      if(!(guestRequest?validGuest:validReceipt)(result,false,credential))throw Error('RECEIPT')
      tracking=result
      view=guestRequest?'guest':'receipt'
    }catch(error){
      if(mark!==epoch)return
      if(error.message==='LIMIT')throw error
      clearPrivate()
      view=guestRequest?'help':'receipt-lost'
      throw Error('RECEIPT')
    }
  }
  const memoryKeys=new Set(['memory','memory-on','memory-off','confirm-memory','memory-back','memory-reload',
    'new-manual','save','candidate','confirm','reject','undo','replace','refs','suspend','restore','source','erase','erase-ok'])
  function current(ok){if(!ok)throw Error('MEMORY_CHANGED')}
  async function openMemory(){
    memoryDetail=usage=undefined
    await load()
    if(memberView(state)!=='chat')return
    current((state.memory===false||manualAllowed(state))&&Array.isArray(state.assets)&&Array.isArray(state.candidates)&&
      state.assets.every(validAsset)&&state.candidates.every(validCandidate)&&
      new Set(state.assets.map(x=>x.dimension)).size===state.assets.length)
    view='memory'
  }
  async function goBack(){
    const next=['memory','memory-pick','memory-refs'].includes(view)?memoryOrigin:'memory'
    if(next==='memory')return openMemory()
    memoryDetail=memoryOrigin=undefined
    await load()
    if(next==='settings')view='settings'
    if(next==='rooms'&&memberView(state)==='chat'){room=null;view='rooms'}
  }
  async function checkDeletionProgress(receipt){
    if(!receipt)return
    try{
      const result=await api('/deletion-jobs/'+receipt.id,undefined,undefined,200)
      receipt.result=deletionProgress(receipt.id,receipt.scope,result)
    }catch(error){
      if(['AUTH','DENIED','ELIGIBILITY'].includes(error.message))throw error
      receipt.result=undefined
    }finally{receipt.waiting=false}
  }
  async function showPreferenceReceipt(job){
    const mark=epoch
    // The accepted operation is independent of both later reads. Suppress stale controls on any state failure.
    memoryDetail=undefined
    memoryReceipt={id:job,scope:'preference',waiting:true,refreshNeeded:true}
    view='memory'
    render()
    try{
      await openMemory()
      if(mark!==epoch||view!=='memory')return
      memoryReceipt.refreshNeeded=false
    }catch(error){
      if(mark!==epoch||['AUTH','DENIED','ELIGIBILITY'].includes(error.message))throw error
      view='memory'
    }
    return checkDeletionProgress(memoryReceipt)
  }
  async function saveChoice(action,body){
    current(body)
    view='loading'
    render()
    const path=action==='consent'?'/consents':'/preferences/'+action
    const result=await api(path,body,undefined,200)
    if(action==='consent')current(result?.ok===true&&result.revision===body.expected+1)
    else if(action==='delete')current(result?.id===body.id&&result.state==='DISABLED'&&uuid(result.job))
    else current(versioned(result)&&(['candidate','confirm'].includes(action)||result.id===body.id&&result.version===body.version+1))
    tab?.postMessage('changed')
    if(action==='delete')return showPreferenceReceipt(result.job)
    await openMemory()
    if(view==='memory'&&action==='consent')current(state.memory===body.allowed)
  }
  async function readReferences(turn){
    current(view==='chat'&&validMessage(turn)&&state.turns.includes(turn)&&turn.thread===room.id)
    const mark=epoch
    memoryOrigin='chat'
    try{
      const result=await api('/messages/'+turn.id+'/memory-references',undefined,undefined,200)
      memoryDetail=memoryEvidence(turn.id,result)
    }catch(error){
      if(epoch!==mark||['AUTH','DENIED','ELIGIBILITY'].includes(error.message))throw error
      memoryDetail={status:error.message==='NOT_FOUND'?'INACCESSIBLE':'UNKNOWN'}
    }
    view='memory-refs'
  }
  async function memoryAction(key,row){
    if(key==='memory-reload')return openMemory()
    current(memberView(state)==='chat')
    if(key==='memory'){
      memoryOrigin=view
      return openMemory()
    }
    if(key==='memory-back')return goBack()
    if(key==='refs')return readReferences(row)
    if(key==='memory-off'||key==='memory-on'){
      current(view==='memory'&&config.notices?.MEMORY?.[locale()]?.text)
      memoryDetail={on:key==='memory-on'}
      view='memory-consent'
      return
    }
    if(key==='confirm-memory'){
      const n=config.notices?.MEMORY?.[locale()]
      current(view==='memory-consent'&&n?.notice&&n.version&&n.text&&memoryDetail.on===!state.memory)
      const expected=state.choices?.MEMORY?.revision??0
      return saveChoice('consent',{purpose:'MEMORY',allowed:memoryDetail.on,version:n.version,notice:n.notice,locale:locale(),expected})
    }
    if(key==='erase'){
      current(view==='memory'&&state.assets.includes(row)&&validAsset(row))
      const impact=await api('/relationship-assets/'+row.id+'/deletion-impact',undefined,undefined,200)
      current(preferenceDeletion(row,impact,state.epoch))
      memoryDetail={item:row,impact}
      view='memory-delete'
      return
    }
    if(key==='erase-ok'){
      current(view==='memory-delete'&&state.assets.includes(memoryDetail.item))
      return saveChoice('delete',preferenceDeletion(memoryDetail.item,memoryDetail.impact,state.epoch))
    }
    current(manualAllowed(state))
    if(key==='source'){
      current(view==='memory'&&state.assets.includes(row)&&validAsset(row)&&row.expired===false)
      const body=sourceBody(row,await api('/relationship-assets/'+row.id+'/source',undefined,undefined,200))
      current(body)
      memoryDetail={item:row,body}
      view='memory-source'
      return
    }
    current(!state.paused)
    if(key==='new-manual'){
      current(['memory','rooms'].includes(view))
      memoryOrigin=memoryDetail=undefined
      return createRoom('MANUAL')
    }
    if(key==='save'){
      current(view==='chat'&&!pendingTurn&&state.turns.includes(row)&&preferenceFrom(state,room,row))
      memoryOrigin='chat'
      await load()
      const turn=state.turns.find(t=>t.id===row.id)
      current(preferenceFrom(state,room,turn)&&turn.body===row.body&&turn.eligible.value===row.eligible.value)
      memoryDetail={turn}
      view='memory-pick'
      return
    }
    if(key==='candidate'){
      current(view==='memory-pick'&&state.turns.includes(memoryDetail.turn))
      const body=preferenceFrom(state,room,memoryDetail.turn)
      current(body&&app.querySelector('[name=preference]:checked')?.value===body.value)
      return saveChoice('candidate',body)
    }
    if(key==='suspend'||key==='restore'){
      current(view==='memory'&&state.assets.includes(row)&&validAsset(row)&&row.state===(key==='suspend'?'ACTIVE':'PAUSED'))
      return saveChoice('suspend',{id:row.id,version:row.version,paused:key==='suspend'})
    }
    const replace=key==='replace'
    const item=replace?memoryDetail?.item:row
    current(view===(replace?'memory-replace':'memory')&&state.candidates.includes(item)&&validCandidate(item))
    const turn=candidateSource(item)
    current(turn)
    if(key==='reject'||key==='undo'){
      current(key==='reject'?item.state==='PENDING':undoSeconds(item,loadedAt,performance.now())>0)
      return saveChoice(key,{id:item.id,version:item.version})
    }
    const prior=state.assets.find(a=>a.dimension===item.dimension)
    current(item.state==='PENDING'&&(key==='confirm'||replace&&prior&&prior===memoryDetail.prior))
    if(prior&&!replace){
      memoryDetail={item,turn,prior}
      view='memory-replace'
      return
    }
    return saveChoice('confirm',confirmPreference(item,prior,replace))
  }
  function selectedForErase(scope,item){
    if(memberView(state)!=='chat'||pendingTurn||!uuid(item?.id))return false
    if(scope==='thread')return state.threads.includes(item)
    return scope==='message'&&validMessage(item)&&state.turns.includes(item)&&item.thread===room?.id&&
      state.threads.some(entry=>entry.id===room.id&&entry.mode===room.mode)
  }
  const erasePath=(scope,id)=>(scope==='message'?'/messages/':'/conversations/')+id
  function eraseResult(status){
    chatReview=undefined
    eraseState=status
    view='chat-delete-unknown'
  }
  async function reviewChatErase(scope,item){
    if(view!==(scope==='thread'?'rooms':'chat')||!selectedForErase(scope,item))return eraseResult('CHANGED')
    const mark=epoch
    const {id}=item
    let impact
    try{
      const data=await api(erasePath(scope,id)+'/deletion-impact',undefined,undefined,200)
      impact=chatImpact(data,scope,id)
    }catch(error){
      if(mark!==epoch||['AUTH','DENIED'].includes(error.message))throw error
      return eraseResult(error.message==='NOT_FOUND'?'CHANGED':'PREVIEW_FAILED')
    }
    if(!impact)return eraseResult('PREVIEW_FAILED')
    chatReview={scope,item,impact,index:state.threads.indexOf(item),revision:state.epoch,sessionDate,draft:field('text')?.value}
    view='chat-delete'
  }
  async function submitChatErase(){
    if(view!=='chat-delete'||!chatReview)return
    const {scope,item,impact,revision,sessionDate:started}=chatReview
    const body=chatEraseDecision(impact,scope,item.id,true)
    if(!body||revision!==state?.epoch||started!==sessionDate||!selectedForErase(scope,item))return eraseResult('CHANGED')
    const mark=epoch
    // Discard plaintext and the single-use choice before sending. Keep only the exact return destination.
    room=scope==='thread'?null:{id:room.id,mode:room.mode}
    clearPrivate()
    state=selected=usage=undefined
    view='loading'
    render()
    tab?.postMessage('changed')
    let job
    try{
      const result=await api(erasePath(scope,body.id),body,undefined,202,'DELETE')
      job=acceptedErase(result)
    }catch(error){
      if(mark!==epoch||['AUTH','DENIED'].includes(error.message))throw error
      const stale=['DELETION_IMPACT_CHANGED','IMPACT','NOT_FOUND','EXPIRED','VERSION','CONFIRM'].includes(error.message)
      return eraseResult(stale?'CHANGED':'UNKNOWN')
    }
    if(!job)return eraseResult('UNKNOWN')
    chatReceipt={id:job,scope,waiting:true}
    view='chat-receipt'
    render()
    return checkDeletionProgress(chatReceipt)
  }
  async function action(key,row){
    if(enabled()&&(view==='chat'||roomPage())&&['preferences','people','close'].includes(key)){
      panel=key==='close'?'':key
      if(panel!=='people')usage=undefined
      return
    }
    if(enabled()&&key.startsWith('b2-')){
      if(['b2-open','b2-library','b2-privacy'].includes(key)&&['chat','rooms'].includes(view)&&!state?.paused&&!pendingTurn){
        clearPrivate()
        usage=undefined
        view='b2'
      }
      if(view!=='b2')return
      const destination=await extra.act(key.slice(3))
      if(destination==='chat'){
        clearPrivate()
        view='offline'
        return load()
      }
      if(destination==='help'||destination==='settings')return action(destination)
      return
    }
    if(key==='erase-message'||key==='erase-thread')return reviewChatErase(key==='erase-message'?'message':'thread',row)
    if(key==='confirm-erase')return submitChatErase()
    if(key==='cancel'&&view==='chat-delete'){
      view=chatReview.scope==='message'?'chat':'rooms'
      chatReview=undefined
      return
    }
    if(key==='chat-progress'&&view==='chat-receipt')return checkDeletionProgress(chatReceipt)
    if(key==='done'&&['chat-receipt','chat-delete-unknown'].includes(view)){
      await load()
      chatReceipt=eraseState=undefined
      return
    }
    if(key==='memory-progress'&&view==='memory')return checkDeletionProgress(memoryReceipt)
    if(memoryKeys.has(key))return memoryAction(key,row)
    if(key==='retry')return anonymous()
    if(key==='resume'){
      if(!config)return anonymous()
      const mark=epoch
      const locked=lock&&await lock
      if(mark!==epoch)return
      if(lock&&!locked)return anonymous()
      await bootstrap()
      if(!display&&!challenge)showArtwork=await decoded(welcome)
      if(mark!==epoch)return
      unlocking=!!display
      intent=challenge?.intent
      view=challenge?'code':'login'
      return
    }
    if(key==='exit'||key==='confirm-exit-all')return logout(key==='confirm-exit-all')
    if(key==='help'){
      clearPrivate()
      challenge=usage=undefined
      view='help'
      return
    }
    if(key==='done'||key==='cancel'){
      clearPrivate()
      challenge=undefined
      if(view==='request-help'){view='help';return}
      if(!display)return anonymous()
      if(lock||unlocking){conceal();return}
      if(view==='settings'||!state)return load()
      view='settings'
      return
    }
    const categories={unsafe:'UNSAFE_MAIL',lost:'RECEIPT_LOST',access:'ACCESS_LOST','third-party':'THIRD_PARTY'}
    if(Object.hasOwn(categories,key)){
      clearPrivate()
      category=categories[key]
      view='request-help'
      return
    }
    if(key==='request-help'){
      const result=await api('/rights/requests',{category},undefined,202)
      if(!validGuest(result,true))throw Error('SUPPORT')
      category=undefined
      tracking=result
      view='guest'
      return
    }
    if(key==='receipt-lookup'||key==='refresh-receipt')return track(false)
    if(key==='guest-status'||key==='refresh-guest')return track(true)
    if(key==='reveal'){revealed=!revealed;return}
    if(key==='settings'||key==='defer'){
      clearPrivate()
      usage=undefined
      view='settings'
      return
    }
    if(key==='devices'){
      const data=await api('/settings/devices')
      if(!Array.isArray(data.devices)||data.devices.some(d=>!timestamp(Number(d.hour))))throw Error('UNAVAILABLE')
      devices=data.devices
      view='devices'
      return
    }
    if(key==='review')return load()
    if(key==='withdraw'){view='withdraw';return}
    if(key==='confirm-withdraw')return revokeConsent()
    if(['export','delete','exit-all','reagree'].includes(key)){
      clearPrivate()
      intent=key
      view='login'
      return
    }
    if(key==='download')return download()
    if(key==='confirm-deletion')return confirmDeletion()
    if(key==='language'&&view==='deletion'){
      ar=!ar
      return prepareDeletion()
    }
    if(key==='request'){
      if(config.disclosure?.version==='SA-PUBLIC-1'&&!field('registration')?.checked)throw Error('CONFIRM')
      return issue(field('email').value.trim(),!!field('shared')?.checked)
    }
    if(key==='retry-code'&&challenge?.key)return issue(challenge.email,challenge.shared,challenge)
    if(key==='resend'&&challenge?.id)return issue(challenge.email,challenge.shared)
    if(key==='back'){challenge=undefined;view='login';return}
    if(key==='verify'){
      const code=digits(field('code').value)
      field('code').value=''
      if(Date.now()>=challenge.expires)throw Error('EXPIRED')
      if(!/^[0-9]{6}$/.test(code))throw Error('CODE')
      const {email,id,shared}=challenge
      const path=unlocking?'/privacy/unlock':intent?'/auth/reauth':'/auth/email-sessions'
      const mark=epoch
      const result=await api(path,{email,id,shared,code},undefined,201)
      if(mark!==epoch)return
      if(result.market!=='SA'||!validBinding(result.display)||!validBinding(result.csrf))throw Error('UNAVAILABLE')
      display=result.display;csrf=result.csrf;csrfDate=sessionDate=Date.now()
      challenge=lock=undefined;unlocking=false
      tab?.postMessage('changed')
      const next=intent
      intent=undefined
      view='offline'
      if(!next||next==='reagree'){
        await Promise.all([load(),decoded(previews)])
        return
      }
      if(!opaque(result.reauth_id))throw Error('AUTH')
      if(!state)await load()
      proof=result.reauth_id
      if(next==='delete')return prepareDeletion()
      view=next
      return
    }
    if(key==='declare-age'){
      const choice=app.querySelector('[name=adult]:checked')?.value
      const body=declarationFor(state.age,config.ageDeclaration,locale(),choice)
      if(!body)throw Error('INVALID')
      // A lost response may already have recorded the declaration. Re-read before allowing another choice.
      state={...state,age:undefined}
      view='loading'
      render()
      const result=await api('/age/declarations',body,undefined,200)
      if(!declarationMatches(body,result))throw Error('UNAVAILABLE')
      state.age=result.age
      view=result.age==='DECLARED'?'consent':'age'
      tab?.postMessage('changed')
      return
    }
    if(key==='age-status'){await bootstrap();return load()}
    if(key==='accept'){
      await api('/consents',consentChoice(true))
      return load()
    }
    if(Object.hasOwn(roles,key)){selected=key;return}
    if(key==='create'&&selected){
      await api('/characters',{template:selected,selfStyle:'FEMININE'})
      view='offline'
      return createRoom()
    }
    if(key==='new')return createRoom()
    if(key==='usage'){
      if(usage){usage=undefined;return}
      const result=await api('/entitlements')
      if(!Number.isInteger(result.remainingRounds)||!Number.isSafeInteger(result.resetsAt)||
        result.endsAt!==null&&!Number.isSafeInteger(result.endsAt))throw Error('UNAVAILABLE')
      usage=result
      return
    }
    if(key.startsWith('room-')){
      const target=state.threads[Number(key.slice(5))]
      if(target&&!target.paused){room=target;view='chat'}
      return
    }
    if(['rooms','cancel-turn','pause-room','resume-room','pause-all','resume-all'].includes(key)||key.startsWith('unpause-'))
      return changeTurn(key)
    if(key==='send'||key==='status'){
      let result
      if(key==='send'){
        const value=field('text').value
        if(!value.trim())throw Error('INVALID')
        if(lengthOf(value)>4000)throw Error('LONG')
        usage=undefined
        const id=crypto.randomUUID()
        pendingTurn=id
        const language=/\p{Script=Arabic}/u.test(value)?'ar':/[a-z]/i.test(value)?'en':text('ar','en')
        sending=id
        render()
        try{result=await api('/conversations/'+room.id+'/messages',{id,text:value,language},id)}
        finally{if(sending===id)sending=false}
      }else result=await api('/turns/'+pendingTurn)
      if(['RESERVED','DISPATCHED','UNKNOWN'].includes(result.state))notice=statusMessage('WAIT')
      else{
        pendingTurn=undefined
        if(result.state!=='COMMITTED')notice=statusMessage(result.reason==='SAFETY'?'SAFETY':'STOP')
      }
      return load()
    }
    if(key==='refresh'){
      const result=await api('/auth/refresh',{})
      if(!validBinding(result.display)||!validBinding(result.csrf))throw Error('AUTH')
      display=result.display;csrf=result.csrf;csrfDate=sessionDate=Date.now()
      return
    }
  }
  async function run(key,row){
    if(key==='hide'){conceal();return}
    if(key==='latest'&&view==='chat'){
      const stream=app.querySelector('.stream')
      if(stream)stream.scrollTop=stream.scrollHeight
      return
    }
    if(key==='night'||key==='hideToggle'){
      if(!enabled()||busy||!((view==='chat'||roomPage())&&panel==='preferences'||view==='b2'&&extra.preferencesOpen()))return
      if(key==='night')night=!night
      else shortcut=!shortcut
      rememberAppearance()
      const draft=field('text')?.value
      render()
      if(draft&&field('text')){field('text').value=draft;count()}
      app.querySelector('[data-do="'+key+'"]')?.focus({preventScroll:true})
      return
    }
    if(view==='b2'&&['preferences','people','close'].includes(key))key='b2-'+key
    if(view==='b2'&&enabled()){
      if(key==='language')key='b2-language'
      if(busy&&extra.interrupt(key)){
        epoch++
        busy=false
      }
    }
    if(busy&&view==='chat'&&sending&&sending===pendingTurn&&
      ['cancel-turn','pause-room','pause-all','exit','help'].includes(key)){
      // Detach the pending response before the interrupt. Only the server can confirm cancellation.
      epoch++
      sending=false
      busy=false
    }
    if(busy)return
    if(key==='language'&&view!=='deletion'){
      revealed=false
      const preference=app.querySelector('[name=preference]:checked')?.value
      const draft=field('text')?.value,email=field('email')?.value,shared=field('shared')?.checked,code=field('code')?.value
      ar=!ar;rememberAppearance();notice='';render()
      if(draft)field('text').value=draft
      if(email)field('email').value=email
      if(shared)field('shared').checked=true
      if(code)field('code').value=code
      if(preference&&field('preference')?.value===preference)field('preference').checked=true
      count()
      return
    }
    const mark=epoch
    const cancelErase=key==='cancel'&&view==='chat-delete'
    const keepDraft=key==='usage'||view==='chat'&&['preferences','people','close'].includes(key)
    const draft=cancelErase?chatReview?.draft:keepDraft||key==='send'?field('text')?.value:undefined
    let retainDraft=keepDraft||cancelErase
    busy=true;notice=''
    app.setAttribute('aria-busy','true')
    try{await action(key,row)}
    catch(error){
      if(mark!==epoch)return
      if(error.message==='AUTH'||error.message==='DENIED'||key==='refresh'){
        forget()
        view='offline'
        notice=statusMessage('AUTH')
      }else if(key==='declare-age'){
        view='age'
        if(error.message==='LIMIT'||error.message==='INVALID')notice=statusMessage(error.message)
      }else if(memoryKeys.has(key)){
        // A stale preview or an uncertain write must not leave the same controls available for replay.
        memoryDetail=undefined
        view='memory-blocked'
        const changed=['MEMORY_CHANGED','EXPIRED','VERSION','IMPACT','NOT_FOUND','SOURCE','REPLACE','ELIGIBILITY'].includes(error.message)
        notice=statusMessage(changed?'MEMORY_CHANGED':'MEMORY_UNKNOWN')
        if(changed&&key!=='memory-reload'){
          try{await openMemory()}
          catch(error){
            if(mark!==epoch)return
            if(['AUTH','DENIED'].includes(error.message)){forget();view='offline';notice=statusMessage('AUTH')}
            else view='memory-blocked'
          }
        }
      }else if(error.message==='REAUTH'||key==='download'||(view==='loading'&&proof)){
        clearPrivate()
        view='settings'
        notice=statusMessage(error.message)
      }else{
        retainDraft=key==='usage'||key==='send'&&!pendingTurn
        notice=statusMessage(key==='verify'&&error.message==='INVALID'?'CODE':error.message)
        if(key==='status'&&error.message==='NOT_FOUND')pendingTurn=undefined
      }
    }finally{
      if(mark===epoch){
        busy=false
        app.removeAttribute('aria-busy')
        // Failed verification setup or logout must leave a usable retry/help path.
        if(extra&&view==='concealed'&&notice){view='offline'}
        if(key!=='refresh'||notice)render()
        if(retainDraft&&draft&&field('text')){field('text').value=draft;count()}
      }
    }
  }
  function count(){
    const candidate=app.querySelector('[data-do=candidate]')
    if(candidate)candidate.disabled=!app.querySelector('[name=preference]:checked')
    const declare=app.querySelector('[data-do=declare-age]')
    if(declare)declare.disabled=!app.querySelector('[name=adult]:checked')
    const confirm=app.querySelector('[data-do=confirm-deletion]')
    if(confirm)confirm.disabled=!field('confirmed')?.checked
    const counter=app.querySelector('[data-count]')
    if(counter){
      const n=lengthOf(field('text').value)
      counter.textContent=enabled()&&n<3800?'':n+' / 4000'
    }
  }
  app.addEventListener('input',count)
  app.addEventListener('submit',event=>{
    event.preventDefault()
    run(event.submitter?.dataset.do??event.target.querySelector('button[type=submit]').dataset.do)
  })
  app.addEventListener('click',event=>{
    const button=event.target.closest('button[data-do]')
    if(button?.dataset.do==='readLine'&&enabled())return extra.readLine(button)
    if(button&&button.type!=='submit'&&!button.disabled)run(button.dataset.do,memoryRows[button.dataset.row])
  })
  document.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&!(view==='b2'&&enabled()&&extra.escape()))conceal()
  })
  document.addEventListener('visibilitychange',()=>{if(document.hidden)conceal();else returnToVerification()})
  window.addEventListener('pageshow',returnToVerification)
  window.addEventListener('pagehide',()=>conceal(false,true))
  tab?.addEventListener('message',event=>{if(event.data==='changed')conceal(true)})
  setInterval(()=>{
    tick()
    if(enabled()&&display&&state&&!state.paused)extra.tick(['chat','b2','rooms'].includes(view))
    if(display&&!busy&&!document.hidden&&!lock&&!unlocking&&!intent&&!proof&&!tracking&&view!=='concealed'&&Date.now()-sessionDate>=600000)run('refresh')
  },1000)
  run('retry')
}
