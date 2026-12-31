// Loaded by the B2 member shell only. No account, draft, turn, or authorization is
// stored in the browser. The server is authoritative for every scene and action.
globalThis.qiyuB2 = function memberStories(host){
  const {app,text:t,locale,esc,button,roles,uuid,statusMessage,run,render,conceal}=host
  const symbol={
    people:'<svg viewBox="0 0 32 32" width="32" height="32" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3.3 15.2C3.7 7.8 9.1 2.3 16.2 2.3C23.7 2.3 29.5 8.2 29.5 15.8C29.5 16.9 29.4 18 29.2 19"></path><path d="M12.8 15.2C15.1 14.7 15.9 16.5 15.3 18.9L14.1 23.8C13.4 27.3 11.2 28.5 8.5 28.1C5.5 27.7 3.4 25.1 4.1 22.3C4.5 20.9 5.5 19.9 7 18.9L10.4 16.5C11.3 15.8 12.1 15.4 12.8 15.2Z"></path><path d="M20.2 19.2C21.5 18.8 22.6 19.4 24.1 20.8L27.6 24C29.9 26.2 29.4 29.3 26.9 30.4C24.5 31.5 21.4 30.7 20.5 28.3C20.1 27.2 20.1 25.5 19.9 24L19.5 21.8C19.2 20.4 19.3 19.6 20.2 19.2Z"></path></svg>',
    library:'<svg viewBox="0 0 32 32" width="32" height="32" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2.2" y="4.5" width="27.6" height="23" rx="3.2"></rect><path d="M22.2 9.2C22.6 9.2 22.8 9.7 23.1 10.8L23.4 11.7C23.6 12.4 24 12.8 24.7 13L25.6 13.3C26.7 13.6 27.2 13.8 27.2 14.2C27.2 14.6 26.7 14.8 25.6 15.1L24.7 15.4C24 15.6 23.6 16 23.4 16.7L23.1 17.6C22.8 18.7 22.6 19.2 22.2 19.2C21.8 19.2 21.6 18.7 21.3 17.6L21 16.7C20.8 16 20.4 15.6 19.7 15.4L18.8 15.1C17.7 14.8 17.2 14.6 17.2 14.2C17.2 13.8 17.7 13.6 18.8 13.3L19.7 13C20.4 12.8 20.8 12.4 21 11.7L21.3 10.8C21.6 9.7 21.8 9.2 22.2 9.2Z" fill="currentColor" stroke="none"></path><path d="M7.2 21.7H18.5"></path></svg>',
    me:'<svg viewBox="0 0 32 32" width="32" height="32" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="16" cy="8.9" r="6.5"></circle><path d="M2.5 29C2.5 23.2 8.5 20.3 16 20.3C23.5 20.3 29.5 23.2 29.5 29"></path></svg>',
    theatre:'<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" aria-hidden="true"><path d="M3.6 13h24.6v11.3a4.1 4.1 0 0 1-4.1 4.1H7.7a4.1 4.1 0 0 1-4.1-4.1ZM3.6 13 2.5 9.3a2.1 2.1 0 0 1 1.4-2.6L23 1.55a2.1 2.1 0 0 1 2.6 1.5l1 3.65L3.6 13ZM8.3 5.5l4.3 5M16.5 3.3l4.3 5"/></svg>',
    plus:'<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 12h15M12 4.5v15"></path></svg>',
    send:'<svg width="25" height="25" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4.2 3.2c-.65-.3-1.33.33-1.08 1l2.8 7.35a1.3 1.3 0 0 1 0 .9l-2.8 7.35c-.25.67.43 1.3 1.08 1l16.9-8.03a.86.86 0 0 0 0-1.54z"></path></svg>',
    back:'<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>',
    tracery:'<svg viewBox="0 0 380 223" class="tracery" aria-hidden="true"><g stroke="#ffe8b8" fill="none" stroke-width=".7"><path stroke-dasharray="2 4" d="M177 2l17 36 33-19 22 37 43-24 43 23"/><path opacity=".45" d="M133 17Q269-35 352 105"/></g><g fill="#fff3ce"><path d="m194 29 1 8 7 1-7 1-1 8-1-8-7-1 7-1Z"/><circle cx="227" cy="19" r="2"/><circle cx="249" cy="56" r="2"/><circle cx="292" cy="32" r="2.4"/><circle cx="335" cy="55" r="2"/></g></svg>'
  }
  const icons={
    back:'M20 12H4m7-7-7 7 7 7',
    go:'M4 12h16m-7-7 7 7-7 7',
    next:'m9 5 7 7-7 7',
    down:'m5 9 7 7 7-7',
    close:'M6 6l12 12M6 18 18 6',
    hide:'m3 3 18 18M9.3 5.4c5.6-1.7 10.4 2.5 12.7 6.6-.7 1.3-1.7 2.6-2.9 3.7M6.1 6.2C4.4 7.6 3 9.6 2 12c3 5 8.9 8.8 14.4 5.8m-6.5-7.9a3 3 0 0 0 4.2 4.2',
    globe:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM2.5 12h19m-9.5 10c5-5 5-15 0-20-5 5-5 15 0 20',
    moon:'M20.8 14A9 9 0 0 1 10 3.2 9 9 0 1 0 20.8 14Z',
    sun:'M12 2v2M12 20v2M2 12h2m16 0h2M5 5l1.5 1.5M17.5 17.5 19 19M5 19l1.5-1.5m11-11L19 5M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0Z',
    shelf:'M4 4v16M8 4v16m4-16v16m3-15 5 14M3 18h10M4 7h8',
    book:'M12 6c-2-2-6-2-10-1v14c3-1 7-1 10 1 3-2 7-2 10-1V5c-3-1-7-1-10 1Zm0 0v14',
    star:'M12 2c1 6 3.5 9 9 10-5.5 1-8 4-9 10-1-6-3.5-9-9-10 5.5-1 8-4 9-10ZM19 2v5m-2.5-2.5h5',
    fork:'M12 21v-7c0-5 6-4 6-11m-4 3 4-3 3 4M12 14c0-5-6-4-6-11m-3 4 3-4 4 3',
    check:'m4 12 5 5L20 6',
    lock:'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 4v3',
    more:'M5 11.7v.6m7-.6v.6m7-.6v.6',
    pause:'M8 5v14m8-14v14',
    play:'M6 4v16l13-8Z',
    send:'M12 20V4m-7 7 7-7 7 7',
    history:'M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v5l4 2',
    list:'M9 6h11M9 12h11M9 18h11M3 6h1M3 12h1M3 18h1',
    info:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 11v5M12 7.5v.2',
    trash:'M4 7h16M9 7V4h6v3m-9 0 1 14h10l1-14M10 11v6m4-6v6',
    chat:'M21 11.5c0 5-4 8-9 8-1.5 0-2.8-.2-4-.8L3 21l1.6-5C3.6 14.7 3 13 3 11.5a9 8.5 0 1 1 18 0Z',
    help:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM9 9a3 3 0 1 1 4 2.8c-.8.3-1 1-1 2.2m0 3v.04',
    stop:'M6 6h12v12H6z',
    bookmark:'M6 3h12v18l-6-4-6 4V3Z',
    flag:'M5 21V4c6-4 8 4 15 0v11c-7 4-9-4-15 0'
  }
  const btn=(action,label,style='secondary',attrs='')=>button('b2-'+action,label,style,attrs)
  const block=(body,kind='')=>'<section class="st-stack '+kind+'">'+body+'</section>'
  const small=s=>'<p class="small">'+s+'</p>'
  const heading=s=>'<h1 tabindex="-1">'+s+'</h1>'
  const safe=s=>'<bdi dir="auto">'+esc(s)+'</bdi>'
  const name=role=>Object.hasOwn(roles,role)?t(...roles[role][0]):''
  const count=n=>Number(n).toLocaleString(locale())
  const when=expires=>Number.isFinite(expires)?small(t('حتى ','Until ')+safe(new Date(expires).toLocaleString(locale(),{
    timeZone:'Asia/Riyadh',dateStyle:'medium',timeStyle:'short'}))+t(' · توقيت الرياض',' · Riyadh time')):''
  const choose=(key,label,on)=>btn(key,label,'','aria-pressed="'+on+'"')
  const group=items=>'<div class="st-switch">'+items+'</div>'
  const info=s=>'<div class="st-info notice">'+s+'</div>'
  const alert=s=>s?'<p role="alert" class="st-alert">'+esc(s)+'</p>':''
  const storyTitle=key=>safe(data.catalog.stories.find(x=>x.storyKey===key)?.title||'')
  const rootPath=id=>'/story-roots/'+valid(id)
  const linePath=id=>'/story-lines/'+valid(id)
  const turnPath=id=>'/story-turns/'+valid(id)
  function valid(id){if(!uuid(id))throw Error('INVALID');return id}
  function fresh(){
    return {page:'loading',routes:[],draft:'',once:'',editing:false,edited:'',expanded:false,
      alert:'',operation:null,command:null,confirming:false}
  }
  let data=fresh(),clock,activity,activityAt=0,interrupted=false
  const active=()=>host.active()
  const path=()=>linePath(data.line.id)
  const story=()=>data.catalog.stories.find(x=>x.storyKey===data.storyKey)
  const settings=()=>data.line?.settings??data.catalog.settings
  const available=()=>data.catalog?.consent?.allowed===true
  const owner=r=>r.role===data.catalog.role
  const playable=r=>available()&&owner(r)&&['active','paused'].includes(r.status)&&r.expires>Date.now()
  const waiting=()=>data.page==='defer'&&!!clock
  const pending=()=>data.command?.turn||data.line?.pendingTurnId
  const same=(value,keys)=>value&&typeof value==='object'&&Object.keys(value).every(k=>keys.includes(k))
  function exportCopy(input,base){
    if(!input||!Object.hasOwn(input,'stories'))return input?.manifest?.story==='included'?undefined:base(input)
    const {stories,...rest}=input,copy=base(rest)
    if(!copy||input.manifest.story!=='included'||!Array.isArray(stories)||!stories.every(r=>
      same(r,['id','rootId','role','storyKey','status','expires','alias','lines'])&&uuid(r.id)&&uuid(r.rootId)&&
      Object.hasOwn(roles,r.role)&&['shop','star'].includes(r.storyKey)&&Number.isSafeInteger(r.expires)&&
      (r.alias==null||typeof r.alias==='string')&&Array.isArray(r.lines)&&r.lines.every(l=>
        same(l,['who','text'])&&['sys','me','ta'].includes(l.who)&&typeof l.text==='string')))return
    return {...copy,stories}
  }
  const localHint=()=>info(small(t('حسابات تجريبية محلية. البريد ','Local test accounts. Email ')+
    '<bdi dir="ltr">nada@example.test</bdi>'+t(' أو استبدال nada بـ leen أو sama. الرمز ',' or replace nada with leen or sama. Code ')+
    '<bdi dir="ltr">123456</bdi>'))
  const entry=()=>t('قصص','Stories')
  const exportNotice=()=>small(t('تشمل النسخة أيضًا القصص المتبقية ومساراتها.','Your copy also includes retained stories and paths.'))
  const modeSwitch=()=>group(choose('guided',t('موجّه','Guided'),settings().mode==='guided')+
    choose('free',t('حرّ','Free play'),settings().mode==='free'))
  const quota=()=>{
    const n=data.line?.remaining??data.catalog.remaining
    const local=data.line?.localAllowance??data.catalog.localAllowance
    if(local&&Number.isInteger(n)&&local.remaining<=n){
      const left=count(local.remaining)
      return '<span class="st-credit">'+(local.state==='PENDING'?t('قيد التحقق','Checking usage'):
        t('متبقي التجربة: '+left,'Test replies left: '+left))+'</span>'
    }
    return '<span class="st-credit">'+(Number.isInteger(n)?t('المتبقي '+count(n)+' ردًا',count(n)+' replies left'):t('الرصيد غير متاح','Balance unavailable'))+'</span>'
  }
  const environment=()=>data.catalog.live?t('ردود الذكاء الاصطناعي مفعّلة','AI replies on'):t('محاكاة محلية','Local simulation')
  // Common display controls. Only the wrapper maps them onto authenticated actions.
  const ico=(id,w=20)=>'<svg aria-hidden="true" class="'+(['go','next'].includes(id)?'flip':'')+'" width="'+w+'" height="'+w+
    '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="'+(id==='more'?3.7:1.7)+
    '" stroke-linejoin="round" stroke-linecap="round"><path d="'+icons[id]+'"/></svg>'
  const label=s=>'aria-label="'+esc(s)+'"'
  const photo=(role,large=false)=>Object.hasOwn(roles,role)?
    '<span class="avatar '+role+(large?' large':'')+'" aria-hidden="true"></span>':''
  const coverAction=(kind='bare')=>host.appearance().shortcut?button('hide',ico('hide'),'cover-action '+kind,
    label(t('إخفاء الشاشة','Hide screen'))):''
  const preferencesOpen=()=>data.panel==='preferences'
  const row=(key,prefix,main,sub='',end='next')=>button(key,prefix+'<span class="grow"><b>'+main+'</b>'+
    (sub?'<small>'+sub+'</small>':'')+'</span>'+ico(end,17),'rowbtn')
  const nav=(page,blocked=false)=>{
    const chat=page==='chat',rooms=page==='rooms'
    const items=[
      ['people',symbol.people,t('الرفيقات','People')],
      [chat?'latest':rooms?'rooms':'b2-chat',ico('chat',26),t('الدردشة','Chat')],
      [chat||rooms?'b2-open':'b2-shelf',symbol.theatre,entry()],
      ['b2-library',symbol.library,t('مكتبتي','Library')],
      ['preferences',symbol.me,t('حسابي','Me')]
    ]
    const selected=page==='library'?3:chat||rooms?1:2
    return '<nav class="film-nav" aria-label="'+t('التنقل','Navigation')+'">'+items.map(([key,svg,caption],i)=>
      button(key,svg+'<span>'+caption+'</span>',i===selected?'active':'',
        (i===selected?'aria-current="page" ':'')+(blocked&&[2,3].includes(i)?'disabled':''))).join('')+'</nav>'
  }
  function roomPage(content,panel,role){
    const title=t('المحادثات','Chats')
    document.title=title
    return wrap('<header>'+heading(title)+coverAction()+'</header><div class="scroll"><section class="sheet">'+
      content+'</section></div>'+nav('rooms'),panel==='preferences'?preferences():panel==='people'?people(role):'')
  }
  function drawer(title,content,close='close'){
    return '<div class="sheetBack"><section class="drawer" role="dialog" aria-modal="true" aria-labelledby="drawer-title">'+
      '<div class="row sheetHead"><h2 id="drawer-title" tabindex="-1">'+title+'</h2>'+coverAction()+
      button(close,ico('close'),'bare',label(t('إغلاق','Close')))+'</div><div class="stack">'+content+'</div></section></div>'
  }
  function preferences(blocked=false){
    document.title=host.brandName()
    const {night,shortcut}=host.appearance()
    const toggle=(key,icon,caption,checked)=>button(key,ico(icon)+'<span class="grow"><b>'+caption+
      '</b></span><i class="setting-switch" aria-hidden="true"></i>','rowbtn','role="switch" aria-checked="'+checked+'"')
    return drawer(t('حسابي','Me'),'<div class="list display-settings">'+
      button('language',ico('globe')+'<span class="grow"><b>'+t('لغة العرض','Display language')+'</b></span>'+
        '<bdi class="alternate" lang="'+t('en','ar')+'">'+t('English','العربية')+'</bdi>'+ico('next',17),'rowbtn')+
      toggle('night','moon',t('الوضع الليلي','Dark mode'),night)+
      toggle('hideToggle','hide',t('إظهار زر الإخفاء','Show “Hide screen” button'),shortcut)+
      (blocked?'':row('b2-privacy',ico('lock'),t('خصوصية القصص','Story privacy')))+
      row('settings',symbol.me,t('الإعدادات والخصوصية','Settings and privacy'))+'</div>'+
      '<div class="app-wordmark">'+host.brandName()+'</div>')
  }
  function people(role,tools='',mode=''){
    return drawer(t('الرفيقات','People'),'<div class="list">'+
      row('close',photo(role,true),name(role),t(...roles[role][1]),'check')+'</div>'+
      (mode?small(t('رفيقة بالذكاء الاصطناعي','AI companion')+' · '+mode):'')+tools)
  }
  const playLabel=()=>t('تشغيل الرد','Play this line')
  const voice=()=>button('readLine','<svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" fill="currentColor" aria-hidden="true">'+
    '<polygon points="6 3 20 12 6 21 6 3"/><path d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg>',
    'voice-trigger',label(playLabel())+' aria-pressed="false"')
  let reading
  function stopReading(){
    if(!reading)return
    const {target,synth}=reading
    reading=null
    target.setAttribute('aria-pressed','false')
    target.setAttribute('aria-label',playLabel())
    synth.cancel()
  }
  function readLine(target){
    const same=reading?.target===target
    stopReading()
    if(same)return
    const text=target.closest('.say').querySelector('p').innerText.trim()
    const code=/\p{Script=Arabic}/u.test(text)?'ar':'en'
    const synth=window.speechSynthesis
    const fallback=()=>{
      const out=app.querySelector('[data-audio-status]')
      if(out)out.textContent=t('لا يتوفر صوت محلي. لم نرسل أي نص.','No offline voice is available. Nothing was sent.')
    }
    try{
      const voice=synth?.getVoices().find(v=>v.localService===true&&v.lang.toLowerCase().split(/[-_]/)[0]===code)
      if(!text||!voice||!window.SpeechSynthesisUtterance)return fallback()
      const utterance=new window.SpeechSynthesisUtterance(text)
      utterance.voice=voice
      utterance.lang=voice.lang
      reading={target,synth,utterance}
      target.setAttribute('aria-pressed','true')
      target.setAttribute('aria-label',t('إيقاف التشغيل','Stop playback'))
      utterance.onend=utterance.onerror=e=>{
        if(reading?.utterance!==utterance)return
        stopReading()
        if(e.type==='error')fallback()
      }
      synth.speak(utterance)
    }catch{stopReading();fallback()}
  }
  const actor=(role,key,caption)=>'<div class="wall" aria-hidden="true"><i class="strip-img '+role+'"></i></div>'+
    '<div class="film-head">'+button(key,photo(role)+'<span>'+name(role)+'<small>'+caption+'</small></span>','film-name')+
    coverAction('glass')+'</div>'
  function composer(role,isStory){
    const key=isStory?'b2-send':'send'
    const text=isStory?(data.editing?data.edited:data.draft):''
    return '<form class="film-input" autocomplete="off">'+
      button(isStory?'b2-menu':'people',symbol.plus,'',label(isStory?t('خيارات القصة','Story options'):t('الرفيقات','People')))+
      '<textarea name="'+(isStory?'storyText':'text')+'" rows="1" dir="auto" autocapitalize="off" autocorrect="off" spellcheck="false" autocomplete="off" '+
        label(isStory?t('رسالة في القصة','Story message'):t('رسالتك','Your message'))+' placeholder="'+
        esc(isStory?t('اكتب إلى '+name(role)+'…','Message '+name(role)+'…'):t('اكتب رسالة…','Write a message…'))+'">'+esc(text)+'</textarea>'+
      '<button type="submit" class="send-now" data-do="'+key+'" '+label(t('إرسال','Send'))+'>'+symbol.send+'</button></form>'+
      '<small dir="ltr" '+(isStory?'data-st-length':'data-count')+'></small><div data-audio-status role="status"></div>'
  }
  const mine=text=>'<div class="mine-msg st-me"><p dir="auto">'+esc(text)+'</p></div>'
  const reply=text=>'<div class="say st-ta">'+voice()+'<p dir="auto">'+esc(text)+'</p></div>'
  const tips=content=>content?'<div class="paper-tips">'+content+'</div>':''
  const wrap=(content,modal='')=>'<div id="page"'+(modal?' inert aria-hidden="true"':'')+'>'+content+'</div>'+modal
  function companion({role,turns,panel,tools,hold,blocked,notice,mode}){
    document.title=t('الدردشة','Chat')
    const modal=panel==='preferences'?preferences(blocked):panel==='people'?people(role,tools,mode):''
    const discussion=turns.map(m=>mine(m.body)+tips(m.save)+reply(m.reply)+tips(m.review)).join('')||
      reply(t('أهلًا، أنا هنا. ما الذي يشغل بالك؟','I’m here. What’s on your mind?'))
    return wrap('<div class="film">'+actor(role,'people',t('دردشة خاصة','Private chat'))+
      '<div class="scroll stream" aria-live="polite">'+(turns.length?'':'<div class="when">'+t('اليوم','Today')+'</div>')+
      discussion+'</div><div class="film-foot">'+(modal?'':alert(notice))+
      (hold?'<div class="hold">'+hold+'</div>':composer(role,false))+nav('chat',blocked)+'</div></div>',modal+(modal?alert(notice):''))
  }
  const shortTitle=key=>key==='star'?t('أطلس النجوم','Star Atlas'):t('آخر مكتبة','The Last Bookshop')
  const artClass=key=>key==='shop'?'book':'star'
  const tracery=key=>key==='star'?symbol.tracery:''
  const badge=key=>'<span class="chip">'+ico('fork',15)+(key==='star'?t('٣ نهايات','3 endings'):t('نهايتان','2 endings'))+'</span>'
  const feature=(key,content)=>'<div class="artwork feature '+artClass(key)+'">'+tracery(key)+content+'</div>'
  const thumb=key=>'<span class="tile '+artClass(key)+'" aria-hidden="true"></span>'
  const privacyLink=()=>btn('privacy',ico('lock',15)+t('خصوصية القصص','Story privacy'),'credit')
  const who=()=>btn('people',photo(data.catalog.role)+'<b>'+t('مع ','With ')+name(data.catalog.role)+'</b>'+ico('down',15),'person')
  const phase=r=>t('المشهد '+count(r.stage)+' من ٥','Scene '+count(r.stage)+' of 5')
  const titleFor=page=>({
    shelf:t('قصص','Stories'),library:t('مكتبتي','Library'),preview:t('التفاصيل','Details'),paths:t('المسارات','Paths'),
    recap:t('الملخص','Recap'),history:t('السجل','History'),menu:t('خيارات القصة','Story options'),
    clues:t('أدلة هذا المسار','Clues on this path'),pause:t('توقف هنا؟','Pause here?'),
    actions:t('الأفعال المتاحة','Available actions'),privacy:t('خصوصية القصص','Story privacy'),
    languages:t('لغة الرد','Reply language'),ending:t('النهاية','Ending'),withdraw:t('إيقاف القصص؟','Turn stories off?')
  })[page]||t('قصص','Stories')
  function header(page){
    const person=data.line&&['play','ending'].includes(page)
    return '<header>'+(!waiting()&&!data.command?btn('back',symbol.back,'app-back',label(t('رجوع','Back'))):'')+
      (person?'<div class="row grow">'+photo(data.line.role)+'<div><b>'+name(data.line.role)+'</b><small>'+
        t('في قصة','In a story')+'</small></div></div>':'<h1 tabindex="-1">'+titleFor(page)+'</h1>')+coverAction()+'</header>'
  }
  function tile({storyKey:key,title}){
    const teaser=key==='star'?t('ورقة بوجهين. أيّهما نكشف قبل أن يختفي الآخر؟','One sheet, two sides. Which one will you reveal?'):
      t('مكان لشيء واحد في الصندوق. ماذا نأخذ معنا؟','One space left in the box. What will you keep?')
    return btn('preview-'+key,tracery(key)+badge(key)+'<span class="card-copy"><b class="title">'+esc(title)+
      '</b><span class="row"><span class="grow desc">'+teaser+'</span><span class="circle">'+ico('go',22)+'</span></span></span>',
      'artwork card '+artClass(key))
  }
  function shelf(){
    const i=data.routes.findIndex(playable),r=data.routes[i]
    const resume=r?btn('line-'+i,thumb(r.storyKey)+'<span class="grow"><small>'+t('متابعة القصة','Continue')+
      ' · '+phase(r)+'</small><b>'+storyTitle(r.storyKey)+'</b></span>'+ico('go',17),'saved'):''
    return '<section class="shelf">'+who()+resume+'<div class="collection">'+data.catalog.stories.map(tile).join('')+'</div>'+privacyLink()+'</section>'
  }
  const routesFor=id=>data.routes.filter(r=>r.rootId===id)
  function library(){
    const list=[...Map.groupBy(data.routes,r=>r.rootId).values()].map(group=>{
      const r=group[0],n=group.length
      return row('b2-paths-'+data.routes.indexOf(r),thumb(r.storyKey),storyTitle(r.storyKey),name(r.role)+' · '+
        count(n)+t(' مسارات',n===1?' path':' paths')+' · '+safe(r.title||r.scene))
    }).join('')
    return '<section class="preview">'+(list?'<div class="list">'+list+'</div>':
      '<div class="empty">'+ico('shelf',43)+'<h3>'+t('لا قصص محفوظة بعد','No saved stories yet')+'</h3><p>'+
      t('ستجد قصصك هنا بعد البدء.','Your stories will appear here once you start.')+'</p></div>')+privacyLink()+'</section>'
  }
  function paths(){
    const r=data.routes[data.pathIndex]
    const group=routesFor(r.rootId)
    return '<section class="preview"><div class="artwork path-hero '+artClass(r.storyKey)+'">'+tracery(r.storyKey)+'<h2>'+
      storyTitle(r.storyKey)+'</h2></div><div class="row">'+photo(r.role)+'<div class="grow"><b>'+name(r.role)+'</b>'+when(r.expires)+'</div></div>'+
      (!available()||!owner(r)?info(t('هذه المسارات للقراءة فقط.','These paths are read only.')):'')+
      '<div class="list">'+group.map((l,i)=>row('b2-line-'+data.routes.indexOf(l),ico(l.status==='completed'?'bookmark':'book',21),
        t('مسار ','Path ')+count(i+1)+' · '+(l.title?safe(l.title):phase(l)),safe(l.scene))).join('')+'</div>'+
      (available()&&owner(r)?btn('replay',ico('history')+t('قصة جديدة من البداية','Play again from the start'),'outline'):'')+
      btn('eraseRoot-'+data.pathIndex,ico('trash',17)+t('حذف القصة وكل المسارات','Delete story and all paths'),'neutral bad')+'</section>'
  }
  function preview(){
    const {storyKey:key,title,summary}=story()
    return '<section class="preview">'+feature(key,badge(key))+'<h2 class="story-title">'+safe(title)+'</h2><p>'+safe(summary)+'</p>'+who()+
      '<div class="orn">'+ico('bookmark',16)+t('٥ مشاهد · توقّف في أي وقت','5 scenes · Pause anytime')+'</div><div class="footer stack">'+
      (available()?info(t('تُحفظ كل المسارات معًا لمدة تصل إلى ٣٠ يومًا من البداية.','All paths share a 30-day limit from the day you start.')):
        small(t('قبل البدء، راجع طريقة حفظ القصة.','Review how stories are saved before starting.')))+
      small(t('الردود من رصيد الدردشة.','Replies share your chat allowance.')+' · '+quota())+
      (available()?btn('start',t('ابدأ القصة','Start story')+ico('go'),'primary'):
        btn('consent',t('متابعة','Continue')+ico('go'),'primary'))+privacyLink()+'</div></section>'
  }
  function privacy(){
    return '<p class="st-pre">'+safe(data.catalog.consent.text)+'</p>'+
      '<p>'+t('تُخصم الردود من رصيد الدردشة.','Replies share your chat allowance.')+'</p>'+
      info(t('لن يؤدي سحب الموافقة إلى حذف المسارات المحفوظة. يمكن حذفها من المكتبة.','Withdrawing pauses stories. You can delete saved paths in your library.'))+
      (available()?btn('withdraw',t('سحب الموافقة على القصص','Withdraw story permission'),'danger')+btn('done',t('تم','Done'),'neutral'):
        btn('accept',t('أوافق على استخدام القصص','Allow stories'),'primary')+btn('decline',t('ليس الآن','Not now'),'neutral'))
  }

  function withdraw(){
    return info(t('يتوقف اللعب. تبقى القصص المحفوظة حتى انتهاء مدتها. لن تتغيّر دردشتك.',
      'Play stops. Saved stories remain until expiry. Your chat stays unchanged.'))+
      btn('revoke',t('إيقاف القصص','Turn stories off'),'primary')+btn('done',t('إلغاء','Cancel'),'outline')
  }
  const caption=()=>small(storyTitle(data.line.storyKey)+' · '+phase(data.line))
  function cluesList(ui){
    const values=[...new Set([...ui.items,...ui.facts])]
    return !values.length?'':'<ul class="st-clues">'+values.map(f=>'<li>'+safe(f)+'</li>').join('')+'</ul>'
  }
  function sceneText(){
    return '<p class="st-narrative">'+safe(data.line.ui.opening[0].text)+'</p>'
  }
  function recap(){
    const r=data.line,n=routesFor(r.rootId).findIndex(l=>l.id===r.id)
    return '<section class="preview">'+feature(r.storyKey,'<span class="chip">'+ico('bookmark',15)+phase(r)+'</span>')+
      '<h2>'+storyTitle(r.storyKey)+'</h2><div class="row">'+photo(r.role)+name(r.role)+
      (n<0?'':' · '+t('مسار ','Path ')+count(n+1))+'</div>'+sceneText()+cluesList(r.ui)+'<div class="footer stack">'+
      (playable(r)?btn('resume',t('متابعة القصة','Resume story')+ico('go'),'primary'):'')+
      (r.status==='completed'?btn('last',t('المشهد الأخير','Last scene'),'primary'):'')+
      btn('history',ico('history')+t('سجل المسار','Path history'),'outline')+
      (r.canFork&&available()&&owner(r)?btn('fork',ico('fork')+t('تجربة مسار آخر','Try another path'),'outline'):'')+
      (!available()?privacyLink():'')+'</div></section>'
  }
  const lineBubble=l=>'<div class="st-bubble '+(l.who==='me'?'st-me':l.who==='ta'?'st-ta':'st-sys')+'">'+
    '<p dir="auto">'+esc(l.text)+'</p></div>'
  const choices=(drawer=false)=>data.line.ui.choices.map(c=>btn('choice-'+c.id,
    (drawer?ico('go'):'')+safe(c.label)+(drawer?'':ico('go',17)),'st-choice'+(drawer?' outline':''))).join('')
  const actions=()=>choices(true)+btn('done',t('العودة للكتابة','Back to writing'),'neutral')
  const storyOptions=()=>btn('menu',ico('more',19)+t('خيارات القصة','Story options'),'link')
  function play(message=''){
    const r=data.line
    if(r.status==='completed')return ending(true)
    const lines=r.lines.slice(-20)
    const hint=lines.at(-1)?.who==='sys'&&lines.at(-1)?.text===r.ui.goal
    if(hint)lines.pop()
    const transcript=lines.map(l=>l.who==='me'?mine(l.text):l.who==='ta'?reply(l.text):
      '<div class="note-line">'+safe(l.text)+'</div>').join('')
    const edit=r.editable&&!data.editing?tips(
      (r.editable.editOnly===true?'':btn('retry',t('رد آخر','New reply'),'st-link'))+
      btn('edit',t('تعديل سطري','Edit my line'),'st-link')):''
    const note=hint&&!data.dismissed?tips(btn('dismiss',safe(r.ui.goal)+' ×','st-link')):''
    const offer=r.localOffer?tips(btn('offer',t('مراجعة الرد المكتوب مسبقًا دون خصم','Review prewritten reply · no charge'))):''
    const guided=settings().mode==='guided'
    const pill=(key,s)=>btn(key,'<span>'+s+'</span>','')
    const options=data.editing?tips(btn('cancelEdit',t('إلغاء التعديل','Cancel edit'))):
      (guided||data.expanded?'<div class="film-options">'+choices()+'</div>':'')+
      '<div class="pills">'+pill(guided?'free':'toggle',guided||data.expanded?t('إخفاء الأفعال','Hide actions'):t('الأفعال','Actions'))+
      pill('clues',t('الأدلة','Clues'))+pill('advance',t('اقتراح','Suggest'))+pill('pause',t('توقّف','Pause'))+'</div>'
    const stamp=btn('clues',t('المشهد ','Scene ')+count(r.stage)+'<i></i>'+safe(r.ui.scene),'when')
    return '<div class="film">'+actor(r.role,'b2-clues',shortTitle(r.storyKey))+
      '<div class="scroll stream st-dialogue" aria-live="polite">'+stamp+transcript+edit+note+offer+
      (r.localAllowance||data.catalog.localAllowance?'<div class="note-line">'+quota()+'</div>':'')+'</div>'+message+
      '<div class="film-foot">'+options+composer(r.role,true)+nav('play')+'</div></div>'
  }
  function ending(lastScene=false){
    const r=data.line,last=r.lines.findLast(l=>l.who==='ta')
    const progress='<div class="progress">'+Array.from({length:5},(_,i)=>'<i class="'+(i<r.stage?'on':'')+'"></i>').join('')+'</div>'
    const quote=last?'<div class="row lastVoice st-dialogue">'+photo(r.role)+'<div class="grow st-ta">'+
      (lastScene?'<small>'+name(r.role)+'</small>':'')+'<p class="reply" dir="auto">'+esc(last.text)+'</p></div></div>':''
    const art=feature(r.storyKey,'<span class="chip">'+ico('book',15)+storyTitle(r.storyKey)+'</span>')
    if(lastScene)return '<section class="preview closing">'+art+progress+sceneText()+quote+
      '<div class="footer stack">'+btn('ending',t('عرض النهاية','View ending')+ico('go'),'primary')+storyOptions()+'</div></section>'
    return '<section class="preview">'+art+'<div class="ending">'+ico('bookmark',16)+titleFor('ending')+'</div>'+
      '<h2 class="story-title">'+safe(r.ui.ending.title)+'</h2>'+sceneText()+quote+info(safe(r.ui.ending.text))+
      '<div class="footer stack">'+btn('chat',t('العودة إلى الدردشة','Return to chat')+ico('chat'),'primary')+
      (owner(r)&&available()&&r.canFork?btn('fork',ico('fork')+t('تجربة مسار آخر','Try another path'),'outline'):'')+
      btn('shelf',ico('book')+t('قصص أخرى','Other stories'),'outline')+
      btn('history',t('سجل المسار','View path history'),'link')+storyOptions()+'</div></section>'
  }
  function menu(){
    const r=data.line
    const item=(key,image,title)=>row('b2-'+key,ico(image),title)
    return '<div class="flowTools">'+modeSwitch()+
      btn('languages',ico('chat',16)+replyLang(data.once||settings().replyLang)+ico('down',13),'flowLang')+'</div>'+
      '<div class="list">'+item('history','history',t('السجل','History'))+item('clues','bookmark',t('الأدلة','Clues'))+
      item('allPaths','fork',t('كل المسارات','All paths'))+
      (owner(r)&&available()&&!pending()?item('restart','play',t('البدء من جديد','Start over')):'')+
      item('languages','globe',t('لغة الرد','Reply language'))+
      item('privacy','lock',t('خصوصية القصص','Story privacy'))+
      item('safety','help',t('المساعدة والسلامة','Help & safety'))+
      item('historyReport','flag',t('الإبلاغ عن رد','Report a reply'))+
      item('eraseCurrent','trash',t('حذف القصة','Delete story'))+'</div>'+
      (r.status==='completed'?btn('shelf',t('قصص أخرى','Other stories'))+button('preferences',t('حسابي','Me')):'')+
      '<small>'+environment()+' · '+quota()+'</small>'
  }
  function pause(){
    const r=data.line
    return info(safe(r.ui.opening[0].text))+when(r.expires)+
      btn('save',t('حفظ والعودة إلى القصص','Save & return to stories'),'primary')+
      btn('chat',ico('chat')+t('إيقاف القصة والعودة إلى الدردشة','Pause & return to chat'),'outline')+
      (r.status==='paused'?btn('resume',t('استئناف القصة','Resume story'),'neutral'):btn('stay',t('البقاء في القصة','Keep playing'),'neutral'))
  }
  const replyLang=l=>l==='ar'?'العربية':l==='en'?'English':t('تلقائي','Auto')
  function languages(){
    const options=(prefix,selected,values)=>group(values.map(l=>choose(prefix+'-'+l,l==='clear'?t('إلغاء','Clear'):replyLang(l),l===selected)).join(''))
    return block(caption()+
      '<h2>'+t('للرد التالي فقط','Next reply only')+'</h2>'+options('once',data.once||'clear',['clear','ar','en'])+
      '<h2>'+t('لغة الرد المعتادة للقصص','Usual story replies')+'</h2>'+options('usual',settings().replyLang,['auto','ar','en'])+
      small(t('لن تتغيّر لغة محادثاتك اليومية.','Everyday chat settings stay the same.'))+btn('done',t('تم','Done'),'primary'))
  }
  function aliasTargets(){
    return data.line.ui.aliasTargets??[]
  }
  function clues(){
    const r=data.line,{ui}=r,targets=aliasTargets(),current=targets.find(x=>x.id===ui.objectKey)
    return block(sceneText()+cluesList(ui)+
      (ui.alias?info((current?safe(current.label)+' · ':'')+safe(ui.alias)+small(t('لهذا المسار فقط','Only this path'))+
        (r.status==='active'?btn('forget',t('نسيان اللقب','Forget nickname'),'st-link'):'')):'')+
      (r.status!=='active'?'':targets.map((x,i)=>block('<h2>'+safe(x.label)+'</h2>'+
        '<div class="st-names">'+x.names.map((word,j)=>btn('alias-'+i+'-'+j,safe(word))).join('')+'</div>')).join(''))+
      when(r.expires)+btn('done',t('العودة إلى القصة','Back to story'),'outline'))
  }
  function aliasPreview(){
    const {alias}=data.line.ui
    return block(heading(data.alias?t('تأكيد اللقب','Confirm nickname'):t('نسيان اللقب؟','Forget nickname?'))+
      (alias?info(t('اللقب الحالي · ','Current nickname · ')+safe(alias)):'')+
      (data.alias?'<p>'+safe(data.target.label)+' · '+safe(data.alias.labelKey)+'</p>':'')+
      small(t('هذا التغيير يخص هذا المسار فقط. تبقى الرسائل السابقة في السجل.','For this path only. Earlier messages stay in history.'))+
      btn('bind',data.alias?t('تأكيد اللقب','Confirm nickname'):t('نسيان اللقب','Forget nickname'),'primary')+
      btn('done',t('إلغاء','Cancel')))
  }
  function quotes(l){
    if(!l.quote||l.who!=='me'||!l.turnId||data.line.status!=='active')return []
    const result=[]
    for(const match of l.text.matchAll(/[\p{L}\p{M}]+(?:[- ][\p{L}\p{M}]+)*/gu)){
      for(const target of aliasTargets())for(const labelKey of target.names){
        const before=match[0].indexOf(labelKey)
        if(before<0||/[\p{L}\p{M}\d]/u.test(match[0][before-1]||'')||/[\p{L}\p{M}\d]/u.test(match[0][before+labelKey.length]||''))continue
        const start=Array.from(l.text.slice(0,match.index+before)).length
        result.push({target,body:{source:'QUOTE',objectKey:target.id,labelKey,sourceTurnId:l.turnId,
          sourceRevision:l.revision,start,end:start+Array.from(labelKey).length}})
      }
    }
    return result
  }
  function history(){
    const r=data.line,seen=new Set()
    return block(caption()+r.lines.map((l,i)=>{
      const first=l.turnId&&!seen.has(l.turnId)
      if(first)seen.add(l.turnId)
      return lineBubble(l)+'<div class="st-edit">'+
        (first?btn('eraseTurn-'+i,t('حذف الدور','Delete turn'),'st-link danger'):'')+
        (l.who==='ta'?btn('report-'+i,t('إبلاغ','Report'),'st-link'):'')+
        quotes(l).map(({target,body},j)=>btn('quote-'+i+'-'+j,safe(target.label)+' · '+safe(body.labelKey),'st-link')).join('')+'</div>'
    }).join('')+when(r.expires))
  }
  function report(){
    return block(heading(t('الإبلاغ عن رد','Report a reply'))+
      lineBubble(data.line.lines[data.index])+small(t('سيرسل نوع البلاغ فقط. لن يُرفق نص القصة أو بيانات اتصال.','Only the report category will be sent. No story text or contact details are attached.'))+
      btn('flagSafe',t('طلب مراجعة السلامة','Request a safety review'))+
      btn('flagPrivacy',t('إبلاغ عن مشكلة خصوصية','Report a privacy issue'))+btn('done',t('إلغاء','Cancel')))
  }
  function confirm(){
    const c=data.line.confirmation
    const activity=c.action==='FORK'||c.action==='RESTART'
    return block(heading(safe(c.label))+caption()+info('<p>'+safe(c.text)+'</p>')+
      (activity?when(data.line.expires):small(c.delivery==='LOCAL'?t('رد مكتوب مسبقًا · لا خصم','Prewritten reply · no charge'):
        t('رد واحد عند النجاح','1 reply if delivered')+' · '+quota()))+
      btn('confirm',safe(c.label),'primary')+btn('cancel',t('ليس الآن','Not yet'))+button('preferences',t('حسابي','Me'),'link'))
  }
  function impact(){
    const {target,impact:p}=data.erase
    const root=target.startsWith('/story-roots/')
    const routes=root?data.routes.filter(r=>rootPath(r.rootId)===target):[]
    return block(heading(root?t('حذف القصة؟','Delete this story?'):t('حذف هذا الدور؟','Delete this turn?'))+
      routes.map(r=>small(storyTitle(r.storyKey)+' · '+name(r.role)+' · '+safe(r.title||r.scene))).join('')+
      data.erase.preview.map(lineBubble).join('')+
      info(t('السجلات · ','Records · ')+count(p.count)+'<br>'+t('المسارات المتأثرة · ','Affected paths · ')+count(p.lines)+
      '<br>'+t('قيد التنفيذ · ','In progress · ')+count(p.pending))+
      small(t('قد تفقد الأحداث المعتمدة على هذه السجلات أيضًا. لديك ٦ ثوانٍ للتراجع قبل إرسال الطلب.','Dependent events may also be lost. You have 6 seconds to undo before the request is sent.'))+
      btn('defer',t('متابعة الحذف','Continue deletion'),'primary danger')+btn('done',t('إلغاء','Cancel')))
  }
  function defer(){
    return '<div class="st-scrim">'+block(heading(t('الحذف معلّق','Deletion pending'))+
      '<p role="status">'+t('٦ ثوانٍ للتراجع. لم يُرسل الطلب بعد.','6 seconds to undo. Nothing has been sent yet.')+'</p>'+
      btn('undo',t('تراجع','Undo'),'primary')+btn('erase',t('حذف الآن','Delete now'),'danger'),'st-dialog')+'</div>'
  }
  function receipt(){
    const p=data.job
    return block(heading(t('قُبل الطلب','Request accepted'))+small(safe(p.id))+
      info(t('السجلات المحلية · ','Local records · ')+(p.stage==='LOCAL_ERASED'?t('حُذفت','Erased'):t('قيد التحقق','Pending'))+
      '<br>'+t('الخدمات المرتبطة والنسخ الاحتياطية بانتظار التحقّق.','Connected services and backups await verification.'))+
      btn('progress',t('تحقّق من الطلب','Check progress'))+btn('library',t('مكتبتي','My library'))+button('help',t('مساعدة','Help')))
  }
  function checking(){
    return block(heading(data.command?.sending?t('لحظة من فضلك…','Just a moment…'):t('لم تتأكد النتيجة','Result unconfirmed'))+
      (data.command?.sending?'<p role="status">'+t('بانتظار الرد…','Waiting for a reply…')+'</p>':
        btn('check',t('تحقق من الطلب','Check request'),'primary'))+
      (pending()?btn('stop',t('إيقاف الرد','Stop reply')):'')+
      (data.command?.turn&&data.command.sending?block(small(t('للرد التالي','For the next turn'))+
        group(['guided','free'].map(mode=>choose('next-'+mode,mode==='guided'?t('موجّه','Guided'):t('حرّ','Free play'),
          mode===(data.nextMode||settings().mode))).join(''))):'')+
      btn('safety',t('مساعدة عاجلة','Urgent help'),'st-link'))
  }
  function safety(){
    return block(heading(t('توقفت القصة','Story stopped'))+
      (data.minor?info(t('القصص متاحة للبالغين فقط.','Stories are for adults only.'))+btn('appeal',t('طلب مراجعة العمر','Request age review')):'')+
      '<p>'+statusMessage('SAFETY')+'</p>'+button('help',t('المساعدة','Help'),'primary')+btn('chat',t('العودة إلى الدردشة','Return to chat')))
  }
  function refresh(){
    return block(heading(t('التحقق من التقدم','Check progress'))+btn('refresh',t('تحديث','Refresh'),'primary')+
      btn('library',t('مكتبتي','My library'))+btn('chat',t('العودة إلى الدردشة','Return to chat'))+button('help',t('مساعدة','Help')))
  }
  function screen(notice){
    const screens={shelf,library,paths,preview,privacy,withdraw,play,recap,ending,menu,actions,pause,languages,clues,aliasPreview,history,report,
      confirm,impact,defer,receipt,checking,safety,refresh,loading:()=>block(heading(t('لحظة من فضلك…','One moment…')))}
    const page=data.page
    const sheet=['privacy','withdraw','menu','actions','pause','languages','clues','aliasPreview','report','confirm','impact'].includes(page)
    const message=alert(data.alert||notice)
    const base=()=>{
      if(['privacy','withdraw'].includes(page)&&['preview','library','shelf'].includes(data.beforePrivacy))return data.beforePrivacy
      if(page==='impact')return data.erase.page==='menu'?'play':data.erase.page
      if(page==='report')return 'history'
      if(page==='confirm'&&data.replayPath)return 'paths'
      if(!data.line)return 'shelf'
      if(data.returnTo==='ending'&&data.line.ui.ending)return 'ending'
      if(data.returnTo==='recap'&&data.page!=='pause')return 'recap'
      return 'play'
    }
    const view=sheet?base():page
    document.title=titleFor(view)
    const dialog=data.panel==='preferences'?preferences():data.panel==='people'?people(data.catalog.role):
      sheet?drawer(titleFor(page),message+screens[page](),'b2-back'):''
    const film=view==='play'&&data.line?.status!=='completed'
    const content=film?play(sheet?'':message):view==='defer'?coverAction()+defer():
      header(view)+'<div class="scroll">'+screens[view]()+'</div>'+(['shelf','library'].includes(view)?nav(view):'')
    return '<div data-st-page="'+page+'" class="st-screen"'+(data.line?' data-stage="'+data.line.stage+'"':'')+
      (data.catalog?' data-live="'+(data.catalog.live===true)+'"':'')+'>'+wrap(content,dialog)+(!sheet&&!film?message:'')+'</div>'
  }
  // Reading a recovered command never replays its body or starts another model call.
  const request=async(...args)=>{
    const mark=data
    try{
      const result=await host.request(...args)
      if(mark!==data||!active())throw Error('STALE')
      return result
    }catch(error){
      if(mark!==data||!active())throw Error('STALE')
      throw error
    }
  }
  const go=page=>{data.page=page}
  function resetDraft(){
    Object.assign(data,{draft:'',editing:false,edited:'',once:'',expanded:false,dismissed:false})
  }
  async function catalog(reset=false){
    const next=await request('/stories')
    if(!Array.isArray(next.stories)||!Object.hasOwn(roles,next.role)||!next.settings||!next.consent||
      next.stories.some(x=>!['star','shop'].includes(x.storyKey)))throw Error('UNAVAILABLE')
    if(data.catalog&&data.catalog.role!==next.role)reset=true
    data.catalog=next
    if(reset){
      data.line=data.alias=data.target=data.erase=data.job=data.returnTo=data.beforePrivacy=undefined
      data.pathIndex=data.replayPath=data.fromPaths=data.panel=undefined
      resetDraft()
    }
  }
  async function home(page='shelf'){
    await catalog(true)
    const result=await request('/story-roots')
    data.routes=result.lines
    if(!Array.isArray(data.routes))throw Error('UNAVAILABLE')
    if(interrupted){
      data.alert=cancelled()
      interrupted=false
      marker(false)
    }
    go(page)
  }
  async function detail(id,page='play'){
    const r=await request(linePath(id))
    if(r.id!==id||!r.ui||!Array.isArray(r.lines)||!Object.hasOwn(roles,r.role)||!Number.isSafeInteger(r.version))throw Error('INVALID')
    if(data.line?.id!==id){
      data.returnTo=undefined
      resetDraft()
    }
    if(data.line?.stage!==r.stage){data.expanded=false;data.dismissed=false}
    data.line=r
    data.storyKey=r.storyKey
    if(r.pendingTurnId){
      data.command={id:r.pendingTurnId,turn:true}
      go('checking')
    }else if(r.confirmation)go('confirm')
    else if(page==='play'&&r.status!=='completed'&&(!playable(r)||r.status!=='active'))go('recap')
    else go(page)
  }
  async function write(url,body,method='POST',kind='update',id=crypto.randomUUID()){
    const command={id,kind,turn:kind==='turn',sending:true}
    data.command=command
    if(command.turn||kind==='erase'){go('checking');render()}
    try{
      const result=await request(url,body,id,method)
      if(data.command!==command)throw Error('STALE')
      command.sending=false
      if(['PENDING','RESERVED','DISPATCHED','UNKNOWN'].includes(result.state)){go('checking');return null}
      data.command=null
      data.completed=command
      return result
    }catch(error){
      if(error.message==='STALE'||data.command!==command)throw Error('STALE')
      command.sending=false
      if(error.status>=400&&error.status<500)data.command=null
      throw error
    }
  }
  function saved(){
    if(data.line)return data.line.status==='active'?'play':'recap'
    return 'shelf'
  }
  async function resolve(status,kind){
    if(!status||['PENDING','RESERVED','DISPATCHED','UNKNOWN'].includes(status.state))return go('checking')
    data.command=null
    if(status.job)return progress(status.job)
    if(status.control==='help'||status.control==='minor'||status.control==='both'){
      resetDraft()
      data.minor=status.control!=='help'
      return go('safety')
    }
    if(kind==='turn'&&(['COMMITTED','CONTROL','PREVIEW'].includes(status.state)||status.control)){
      data.draft=data.edited=''
      data.editing=false
      if(status.language&&!status.control&&!status.confirmation)data.once=''
      data.expanded=!!status.showActions
    }
    if(kind==='turn'&&status.state==='REJECTED'&&status.chargedRounds===0){
      data.alert=t('تعذّر حجز رصيد للرد. لم يُخصم أي رد. يمكنك اختيار أحد أفعال القصة.',
        'AI reply unavailable. No credit was used. Try a story choice.')
    }else if(['CANCELLED','FAILED','REJECTED'].includes(status.state))data.alert=statusMessage('STOP')
    const id=status.lineId??data.line?.id
    if(!id)return home()
    await detail(id)
    if(status.control==='privacy'){
      data.beforePrivacy='recap'
      go('privacy')
    }
    if(status.control==='history'){data.returnTo=saved();go('history')}
    if(['pause','stop'].includes(status.control))go('pause')
    if(status.showActions)data.expanded=true
    const mode=data.nextMode
    data.nextMode=undefined
    if(data.page==='play'&&data.line.status==='active'&&mode)await changeSetting('mode',mode)
  }
  async function turn(kind,extra={}){
    const id=crypto.randomUUID(),r=data.line
    const revision=['RETRY','EDIT'].includes(kind)
    const session={id,kind,expectedVersion:r.version,settingsRevision:settings().revision}
    const body=revision?
      {...session,lineId:r.id,expectedTurnRevision:r.editable.revision,...extra}:
      {...session,uiLocale:locale(),...(data.once&&!extra.confirmationId?{onceLang:data.once}:{}),...extra}
    const target=revision?turnPath(r.editable.id)+'/revisions':path()+'/turns'
    await resolve(await write(target,body,'POST','turn',id),'turn')
  }
  async function makeCard(action,localOfferId){
    const result=await write(path()+'/confirmations',{action,expectedVersion:data.line.version,settingsRevision:settings().revision,
      uiLocale:locale(),...(data.once&&!['RESTART','FORK'].includes(action)?{onceLang:data.once}:{}),...(localOfferId?{localOfferId}:{})})
    if(result)await detail(data.line.id)
  }
  async function cancelCard(){
    const {id,version,confirmation:c}=data.line
    if(!c)return true
    const cancelled=await write('/story-confirmations/'+valid(c.id)+'/cancel',{lineId:id,expectedVersion:version})
    if(!cancelled)return false
    await detail(id)
    return !data.line.confirmation
  }
  async function doConfirm(){
    const r=data.line,c=r.confirmation
    if(c.action==='FORK'||c.action==='RESTART'){
      const fork=c.action==='FORK'
      const result=await write(path()+(fork?'/forks':'/restarts'),{expectedVersion:r.version,confirmationId:c.id,
        ...(fork?{checkpointId:r.checkpointId}:{settingsRevision:settings().revision})},'POST','new')
      if(result)await detail(result.lineId)
    }else{
      await turn('CHOICE',{action:c.action,confirmationId:c.id})
      if(data.page==='play')data.once=''
    }
  }
  async function changeSetting(field,value){
    if(settings()[field]===value)return
    const page=data.page
    const result=await write('/story-settings',{expectedRevision:settings().revision,[field]:value},'PATCH')
    if(!result)return
    if(field==='replyLang')data.once=''
    data.expanded=false
    if(data.line)await detail(data.line.id,page)
    else await catalog()
  }
  async function changeLanguage(){
    const page=data.page
    if(page==='confirm'&&!await cancelCard())return
    host.changeLanguage()
    await catalog()
    if(page==='shelf'||page==='library'){
      data.routes=(await request('/story-roots')).lines
      return
    }
    if(!data.line)return
    if(['impact','aliasPreview'].includes(page))return detail(data.line.id,'recap')
    await detail(data.line.id,page==='confirm'?saved():page)
    if(page==='confirm')data.alert=t('يرجى اختيار الإجراء مجددًا.','Please choose the action again.')
  }
  async function changeConsent(allowed){
    const c=data.catalog.consent
    const result=await write('/story-consents',{allowed,expected:c.revision,locale:locale(),version:c.version,notice:c.notice})
    if(!result)return
    const startOnConsent=data.startOnConsent&&data.beforePrivacy==='preview'
    data.startOnConsent=false
    await home()
    if(startOnConsent&&available()&&story()){
      go('preview')
      return perform('start')
    }
  }
  async function pauseLine(){
    if(data.line?.confirmation&&!await cancelCard())return false
    if(data.line?.status!=='active'||pending())return true
    return !!await write(path()+'/pause',{expectedVersion:data.line.version})
  }
  async function showImpact(target,preview=[]){
    const impact=await request(target+'/deletion-impact')
    data.erase={target,impact,preview,page:data.page}
    go('impact')
  }
  // A navigation marker can only attest to a cancelled local timer. It has no identity or target.
  const marker=on=>{
    try{
      const state={...globalThis.history?.state}
      if(on)state.qiyuUndo=true
      else delete state.qiyuUndo
      globalThis.history?.replaceState(state,'')
    }catch{/* An in-memory cancellation still works if history is blocked. */}
  }
  const cancelled=()=>t('أُلغي الحذف. لم يُرسل الطلب.','Deletion cancelled. No request was sent.')
  function cancelTimer(){
    if(!clock)return
    clearTimeout(clock)
    clock=undefined
  }
  function stopCountdown(){
    cancelTimer()
    marker(false)
    go(data.erase.page)
    data.erase=undefined
    data.alert=cancelled()
  }
  function startCountdown(){
    if(clock||!data.erase||document.hidden)return
    go('defer')
    marker(true)
    data.erase.key=crypto.randomUUID()
    const intent=data.erase
    clock=setTimeout(()=>{
      if(!active()||intent!==data.erase||!waiting())return
      if(document.hidden||host.busy())return conceal()
      run('b2-erase')
    },6000)
  }
  async function erase(){
    if(!waiting()||!data.erase.key||document.hidden)return
    const {key,impact,target}=data.erase
    cancelTimer()
    marker(false)
    data.erase=data.line=undefined
    data.routes=[]
    resetDraft()
    const result=await write(target,{version:impact.version,confirmed:true},'DELETE','erase',key)
    if(result)await progress(result.job)
  }
  async function progress(id){
    data.job={id:valid(id)}
    go('receipt')
    const next=await request('/deletion-jobs/'+id)
    if(next.id!==id||!['story-root','story-turn'].includes(next.scope))throw Error('INVALID')
    data.job=next
  }
  async function perform(key){
    const r=data.line
    const [action,arg,index]=key.split('-')
    if(action==='open')return home()
    if(action==='preferences'||action==='people'){data.panel=action;return}
    if(action==='close'){data.panel='';return}
    if(action==='language')return changeLanguage()
    data.panel=''
    if(action==='back'||action==='done'){
      switch(data.page){
        case 'confirm':
          if(await cancelCard()&&data.replayPath){data.replayPath=false;go('paths')}
          return
        case 'play':return r.status==='completed'?home():go('pause')
        case 'pause':return go(saved())
        case 'history':case 'clues':case 'languages':case 'menu':case 'actions':return go(data.returnTo||saved())
        case 'paths':return home('library')
        case 'recap':return data.fromPaths?go('paths'):home()
        case 'report':return go('history')
        case 'aliasPreview':return go(data.alias?.source==='QUOTE'?'history':'clues')
        case 'impact':return go(data.erase.page)
        case 'privacy':data.startOnConsent=false;return go(data.beforePrivacy||saved())
        case 'withdraw':return go('privacy')
        case 'ending':return go('play')
        case 'shelf':case 'safety':return 'chat'
        default:return home()
      }
    }
    if(action==='safety'){
      const turnId=data.command?.turn&&data.command.id
      resetDraft()
      data.command=null
      go('safety')
      if(turnId){
        render()
        const stopped=await request(turnPath(turnId)+'/cancel',{expectedVersion:r.version})
        if(stopped.state!=='CANCELLED')data.alert=statusMessage('WAIT')
      }
      return
    }
    if(action==='chat'){
      if(data.page==='safety'||await pauseLine())return 'chat'
      return
    }
    if(action==='save'||action==='shelf'||action==='library'){
      if(!await pauseLine())return
      return home(action==='library'?'library':'shelf')
    }
    if(action==='paths'){data.pathIndex=Number(arg);return go('paths')}
    if(action==='allPaths'||action==='eraseCurrent'){
      const rootId=r.rootId
      if(action==='allPaths'){
        if(!await pauseLine())return
        await home('library')
      }else data.routes=(await request('/story-roots')).lines
      const i=data.routes.findIndex(l=>l.rootId===rootId)
      if(i<0)throw Error('NOT_FOUND')
      if(action==='eraseCurrent')return showImpact(rootPath(rootId))
      data.pathIndex=i
      return go('paths')
    }
    if(action==='replay'){
      await detail(data.routes[data.pathIndex].id,'recap')
      if(data.page!=='recap')return
      data.replayPath=true
      return makeCard('RESTART')
    }
    if(action==='preview'){
      data.storyKey=arg
      if(!story())throw Error('INVALID')
      return go('preview')
    }
    if(['privacy','consent'].includes(action)){
      if(!data.catalog)await home()
      data.startOnConsent=action==='consent'&&data.page==='preview'
      data.beforePrivacy=data.page==='menu'?data.returnTo||saved():data.page
      return go('privacy')
    }
    if(action==='withdraw'&&data.page==='privacy'&&available())return go('withdraw')
    if(action==='revoke'&&data.page==='withdraw'&&available())return changeConsent(false)
    if(['decline','accept'].includes(action)&&data.page==='privacy'&&!available())return changeConsent(action==='accept')
    if(action==='start'){
      const {storyKey,revision}=story()
      const result=await write('/story-roots',{storyKey,revision,storyConsentRevision:data.catalog.consent.revision,
        personaVersion:data.catalog.personaVersion},'POST','new')
      if(result)await detail(result.lineId)
      return
    }
    if(action==='line'){
      data.fromPaths=data.page==='paths'
      return detail(data.routes[arg].id,'recap')
    }
    if(action==='resume'){
      if(r.status==='active')return detail(r.id)
      const result=await write(path()+'/resume',{expectedVersion:r.version})
      if(result)await detail(r.id)
      return
    }
    if(action==='last'||action==='stay')return go('play')
    if(action==='pause'||action==='ending')return go(action)
    if(['clues','menu','history','historyReport','languages'].includes(action)){
      if(data.page!=='menu')data.returnTo=data.page
      return go(action==='historyReport'?'history':action)
    }
    if(action==='once'){data.once=arg==='clear'?'':arg;return}
    if(action==='usual')return changeSetting('replyLang',arg)
    if(['guided','free'].includes(action)){
      await changeSetting('mode',action)
      if(data.page==='menu')go(data.returnTo||saved())
      return
    }
    if(action==='toggle'){
      if(data.expanded){data.expanded=false;return}
      data.returnTo='play'
      return go('actions')
    }
    if(action==='dismiss'){data.dismissed=true;return}
    if(action==='advance')return turn('ADVANCE')
    if(action==='choice'){
      const chosen=r.ui.choices.find(c=>c.id===arg)
      if(!chosen)throw Error('INVALID')
      return chosen.dynamic?makeCard(arg.toUpperCase()):turn('CHOICE',{action:arg.toUpperCase()})
    }
    if(action==='restart'||action==='fork')return makeCard(action.toUpperCase())
    if(action==='offer')return makeCard(r.localOffer.action,r.localOffer.id)
    if(action==='cancel')return perform('back')
    if(action==='confirm'){data.replayPath=false;return doConfirm()}
    if(action==='check'){
      const command=data.command
      return resolve(await request(command.turn?turnPath(command.id):'/story-commands/'+valid(command.id)),command.kind)
    }
    if(action==='stop'){
      const id=data.command?.id||r.pendingTurnId
      data.command={id,turn:true,kind:'turn'}
      const result=await request(turnPath(id)+'/cancel',{expectedVersion:r.version},crypto.randomUUID())
      return resolve(result,'turn')
    }
    if(action==='edit'){data.editing=true;data.edited=r.editable.text;return}
    if(action==='cancelEdit'){data.editing=false;data.edited='';return}
    if(action==='retry'&&r.editable&&r.editable.editOnly!==true)return turn('RETRY')
    if(action==='send'){
      const text=data.editing?data.edited:data.draft
      if(data.editing&&r.editable?.editOnly===true&&text.trim()===r.editable.text.trim())
        return void(data.alert=t('اكتب سطرًا جديدًا دون اللقب السابق.','Write a new line without the previous nickname.'))
      if(!/[^\p{White_Space}\p{Default_Ignorable_Code_Point}]/u.test(text))
        return void(data.alert=t('اكتب نصًا مرئيًا أولًا.','Write a visible message first.'))
      if([...text].length>4000)return void(data.alert=statusMessage('LONG'))
      return turn(data.editing?'EDIT':'TEXT',{text})
    }
    if(action==='alias'||action==='quote'||action==='forget'){
      if(action==='quote'){
        const {target,body}=quotes(r.lines[arg])[index]
        data.target=target
        data.alias=body
      }else if(action==='alias'){
        const target=aliasTargets()[arg]
        data.target=target
        data.alias={source:'LIST',objectKey:target.id,labelKey:target.names[index]}
      }else data.alias=null
      return go('aliasPreview')
    }
    if(action==='bind'){
      const result=await write(path()+'/alias',{expectedVersion:r.version,expectedAliasRevision:r.aliasRevision,
        confirmed:true,...data.alias},data.alias?'PUT':'DELETE')
      if(result)await detail(r.id,'clues')
      return
    }
    if(action==='report'){data.index=Number(arg);return go('report')}
    if(action==='flagSafe'||action==='flagPrivacy'||action==='appeal'){
      const result=action==='appeal'?await request('/age/appeals',{}):
        await request('/complaints',{category:action==='flagSafe'?'SAFETY_REVIEW':'PRIVACY'})
      data.alert=t('رقم الطلب · ','Request number · ')+valid(result.id)
      return go(action==='appeal'?'safety':'history')
    }
    if(action==='eraseRoot')return showImpact(rootPath(data.routes[arg].rootId))
    if(action==='eraseTurn'){
      const {turnId}=r.lines[arg]
      return showImpact(turnPath(turnId),r.lines.filter(x=>x.turnId===turnId))
    }
    if(action==='defer')return startCountdown()
    if(action==='undo')return stopCountdown()
    if(action==='erase')return erase()
    if(action==='progress')return progress(data.job.id)
    if(action==='refresh'){
      await catalog()
      if(!data.line)return home()
      return detail(data.line.id,'recap')
    }
  }
  async function act(key){
    data.alert=''
    data.completed=null
    try{
      const outcome=await perform(key)
      data.completed=null
      return outcome
    }
    catch(error){
      if(error.message==='STALE')return
      if(['AUTH','DENIED'].includes(error.message))throw error
      if(data.completed&&!data.command&&!data.job){
        // The write succeeded, but the subsequent read failed. Keep the command ID,
        // never restore the button that would send a second create/turn.
        data.command=data.completed
        data.completed=null
      }
      if(data.command){
        data.command.sending=false
        go('checking')
      }else if(['VERSION','KEY_CONFLICT','ELIGIBILITY','REAUTH','NOT_FOUND','DELETION_IMPACT_CHANGED','EXPIRED','PAUSED'].includes(error.message)){
        resetDraft()
        data.erase=undefined
        go('refresh')
      }else if(['LIMIT','CONFIRM'].includes(error.message)&&data.line){
        go('refresh')
        await detail(data.line.id)
      }else if(data.page==='checking'&&data.line)go(saved())
      else if(data.page==='loading'||data.page==='checking')go('refresh')
      data.alert=({
        CONFIRM:t('راجع الخيار من جديد. لم تتغير القصة.','Review your choice again. Nothing changed.'),
        VERSION:t('تغيّر التقدّم. راجع آخر حالة محفوظة.','Progress changed. Check the latest saved scene.'),
        DELETION_IMPACT_CHANGED:t('تغيّر نطاق الحذف. راجعه مجددًا.','The deletion scope changed. Review it again.'),
        ELIGIBILITY:t('هذه القصة غير متاحة الآن.','This story is unavailable.'),
        EXPIRED:t('انتهت المهلة.','This request has expired.'),
        LIMIT:data.line?.localAllowance?.state==='PENDING'?t('نتحقق من الطلب السابق. لم يُرسل هذا الطلب.','Checking the previous request. This one was not sent.'):
          data.line?.localAllowance?.state==='BUDGET'?t('انتهى رصيد التجربة. يمكنك متابعة القصة بالخيارات المكتوبة مسبقًا.','Test limit reached. You can continue with prewritten choices.'):
          t('بلغت الحد. تحقّق من الرصيد في الدردشة.','Limit reached. Check Usage in chat.'),
        INVALID:data.editing?t('للقيام بخطوة، أرسلها في القصة.','Send actions from the scene instead.'):statusMessage('INVALID')
      })[error.message]||statusMessage(error.message)
    }
  }
  function updateLength(){
    const out=app.querySelector('[data-st-length]')
    if(!out)return
    const n=[...(data.editing?data.edited:data.draft)].length
    out.textContent=n>=3800?n+' / 4000':''
  }
  function painted(){
    updateLength()
    const dialog=app.querySelector('[role=dialog]')
    if(dialog)app.querySelector('#drawer-title')?.focus({preventScroll:true})
    else app.querySelector('h1')?.focus({preventScroll:true})
    if(!dialog&&data.editing&&data.page==='play')app.querySelector('[name=storyText]')?.focus()
    const stream=app.querySelector('.stream')
    if(stream)stream.scrollTop=stream.scrollHeight
    const history=app.querySelector('[data-st-page=history] .scroll')
    if(history&&!data.alert)history.scrollTop=history.scrollHeight
  }
  function clear(){
    if(waiting()){
      interrupted=true
      marker(true)
    }
    cancelTimer()
    data=fresh()
    activity=undefined
  }
  function escape(){
    if(!waiting())return false
    run('b2-undo')
    return true
  }
  function interrupt(key){
    if(data.command?.turn&&data.command.sending&&['b2-next-guided','b2-next-free'].includes(key)){
      data.nextMode=key.slice(8)
      render()
      return false
    }
    return !!data.command?.sending&&data.command.turn&&['b2-stop','b2-safety','help'].includes(key)
  }
  app.addEventListener('input',event=>{
    if(!active()||event.target.name!=='storyText')return
    data[data.editing?'edited':'draft']=event.target.value
    updateLength()
  })
  app.addEventListener('keydown',event=>{
    if(!active()||event.target.name!=='storyText'||event.key!=='Enter'||event.shiftKey||event.isComposing||event.keyCode===229)return
    event.preventDefault()
    if(!event.repeat)run('b2-send')
  })
  app.addEventListener('pointerdown',event=>{
    if(event.target.classList?.contains('sheetBack')){
      const close=app.querySelector('.drawer .sheetHead button:last-child')
      if(close){event.preventDefault();run(close.dataset.do)}
      return
    }
    if(active()&&waiting()&&event.target.classList.contains('st-scrim'))run('b2-undo')
  })
  // Only this anonymous flag can survive navigation, never the selected story or draft.
  interrupted=globalThis.history?.state?.qiyuUndo===true
  for(const event of ['keydown','pointerdown','input','wheel'])app.addEventListener(event,()=>{
    activityAt=Date.now()
  },{passive:true})
  async function heartbeat(a){
    a.working=true
    try{
      const result=await host.request('/interaction-activity/heartbeat',{page:a.page,tick:++a.tick,continuous:a.continuous})
      if(a!==activity||document.hidden)return
      a.continuous=true
      if(result.remind&&Number.isSafeInteger(result.sequence)){
        if(a.shown!==result.sequence){
          const tip=document.createElement('aside')
          tip.className='st-rest'
          tip.setAttribute('role','status')
          tip.textContent=t('مرّت ساعتان. هل نأخذ استراحة؟','It’s been two hours. Time for a break?')
          app.querySelector('header')?.after(tip)
          a.shown=result.sequence
        }
        await host.request('/interaction-activity/reminders/ack',{page:a.page,sequence:result.sequence})
      }
    }catch(error){
      if(a!==activity)return
      a.continuous=false
      if(['AUTH','DENIED','ELIGIBILITY'].includes(error.message))conceal()
    }finally{a.working=false}
  }
  function tick(activeView){
    const now=Date.now()
    if(active()&&data.line?.expires<=now){
      conceal()
      return
    }
    if(!activeView||document.hidden||now-activityAt>30000||now<activityAt||navigator.onLine===false){
      if(activity)activity.continuous=false
      return
    }
    if(host.busy())return
    activity??={page:crypto.randomUUID(),tick:0,last:0,continuous:false}
    if(!activity.working&&now-activity.last>=15000){
      activity.last=now
      void heartbeat(activity)
    }
  }
  return {entry,localHint,companion,preferencesOpen,roomPage,stopReading,readLine,exportCopy,exportNotice,screen,act,painted,tick,clear,interrupt,escape}
}
