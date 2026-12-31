// Editorial samples only. No chat, identity, saved preferences or provider in this entry.
const people = [
  {id:'leen', name:['لِين','Leen'], role:['صاحبة مكتبة','Bookseller'],
    style:['مستمعة هادئة','Quiet listener'], scene:['بين الكتب','Book nook'],
    reply:['يبدو أن اليوم كان ثقيلًا. أنا هنا لأسمعك، وعلى مهلك.', 'It sounds like it’s been a long day. Take your time. I’m listening.']},
  {id:'sama', name:['سَما','Sama'], role:['رسّامة','Illustrator'],
    style:['صديقة مرحة','Easygoing friend'], scene:['بين الألوان','In colour'],
    reply:['نترك زحمة اليوم عند الباب شوي؟ ولو كان يومك لونًا، أي لون بيكون؟','Let’s leave the rush at the door for a moment. What colour would you give today?']},
  {id:'nada', name:['نَدى','Nada'], role:['باحثة في الفلك','Astronomer'],
    style:['شريكة تفكير','Thinking partner'], scene:['تحت النجوم','Under the stars'],
    reply:['كأن أشياء كثيرة تراكمت اليوم. ما أكثر شيء يشغل بالك الآن؟','Sounds like a lot piled up today. Which part is still on your mind?']}
]
const app = document.querySelector('#app')
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('qiyu-me-sa-local') : null
let ar = true
let ready = false
let view = 'welcome'
let selected = null
const t = (arabic, english) => ar ? arabic : english
const pick = pair => pair[ar ? 0 : 1]
const art = person => '<span aria-hidden="true" class="art '+person.id+'"></span>'
const button = (action,label,css='') =>
  '<button type="button" class="'+css+'" data-action="'+action+'">'+label+'</button>'
const locale = () => t('<bdi lang="en">English</bdi>','<bdi lang="ar">العربية</bdi>')
const header = () => '<header>'+button('language',locale(),'subtle')+
  '<strong>'+t('سَمَرنا','Samarna')+'</strong>'+button('cover',t('إخفاء','Hide'),'subtle')+'</header>'
const notice = () => '<small>'+t('معاينة محلية للبالغين · أمثلة ثابتة فقط','Local preview · 18+ · Fixed samples only')+'</small>'

function welcome() {
  const prints = [people[0],people[2]].map(p =>
    button(p.id,art(p)+'<bdi>'+pick(p.scene)+'</bdi>','print')).join('')
  return '<section class="arrival"><h1>'+t('لكلّ حكايةٍ بداية','Every story begins somewhere')+'</h1><p>'+
    t('مساحة هادئة للحديث مع رفيقة بالذكاء الاصطناعي','A quiet place to talk with an AI companion.')+
    '</p></section><div class="prints" dir="ltr">'+prints+'</div><footer>'+
    button('browse',t('اكتشاف الرفيقات','Meet the companions'),'primary')+notice()+'</footer>'
}

function browse() {
  return '<section class="panel"><h1>'+t('أيّ رفيقة تناسبك اليوم؟','Who feels right today?')+
    '</h1><p>'+t('ثلاث شخصيات خيالية بالذكاء الاصطناعي','Three fictional AI companions')+
    '</p><div class="list">'+people.map(p=>button(p.id,art(p)+'<span><strong>'+pick(p.name)+
      '</strong><span>'+pick(p.style)+'</span></span><span aria-hidden="true">›</span>','person')).join('')+
    '</div></section><footer>'+button('welcome',t('العودة إلى البداية','Back to the start'),'link')+notice()+'</footer>'
}

function sample() {
  const p=selected
  const tabs=people.map(item=>'<button type="button" data-action="'+item.id+'" aria-pressed="'+
    (p===item)+'">'+pick(item.name)+'</button>').join('')
  return '<section class="panel">'+art(p)+'<h1>'+pick(p.name)+'</h1><p>'+pick(p.role)+' · '+pick(p.style)+
    '</p><div class="choices" role="group" aria-label="'+t('مقارنة الأساليب','Compare styles')+'">'+tabs+
    '</div><div class="messages"><span>'+t('مثال للمقارنة','Same sample, different styles')+'</span><p class="mine">'+
    t('كان يومي طويلًا، وما أدري من وين أبدأ.','It’s been a long day. I don’t know where to start.')+
    '</p><p class="theirs" aria-live="polite">'+pick(p.reply)+'</p></div></section><footer>'+
    button('browse',t('العودة إلى الرفيقات','Back to companions'),'primary')+notice()+'</footer>'
}

function render() {
  document.documentElement.lang=ar?'ar-SA':'en'
  document.documentElement.dir=ar?'rtl':'ltr'
  const hidden=view==='cover'
  document.title=hidden?t('خاص','Private'):t('سَمَرنا','Samarna')
  app.className=view
  // Output is made exclusively from the fixed local catalogue above, never from a URL or request.
  app.innerHTML=hidden ? '<div class="private">'+button('welcome',t('العودة إلى البداية','Return to start'),'subtle')+'</div>'
    : header()+(view==='welcome'?welcome():view==='browse'?browse():sample())
  app.scrollTop=0
  app.focus({preventScroll:true})
}
function hide(broadcast) {
  if (!ready) return
  selected=null
  view='cover'
  render()
  if (broadcast) channel?.postMessage('cover')
}
if (channel) channel.onmessage=e=>{if(e.data==='cover') hide(false)}
app.addEventListener('click',e=>{
  if (!ready) return
  const action=e.target.closest('button')?.dataset.action
  if (!action) return
  if (action==='cover') return hide(true)
  if (action==='language') ar=!ar
  else if (action==='welcome'||action==='browse') {
    selected=null
    view=action
  } else {
    const item=people.find(p=>p.id===action)
    if (!item) return
    selected=item
    view='sample'
  }
  render()
  if (action==='language') app.querySelector('[data-action="language"]')?.focus({preventScroll:true})
})
addEventListener('pagehide',()=>hide(false))
addEventListener('keydown',e=>{if(e.key==='Escape')hide(true)})

try {
  const res=await fetch('/me/v1/bootstrap',{credentials:'omit',cache:'no-store'})
  if (!res.ok) throw new Error('PROFILE_UNAVAILABLE')
  const cfg=await res.json()
  if (cfg.market!=='SA'||cfg.environment!=='LOCAL_SYNTHETIC'||cfg.capabilities?.preview!==true ||
      Object.keys(cfg.capabilities).length!==6 ||
      ['registration','memory','chat','voice','payment'].some(key=>cfg.capabilities[key]!==false)) {
    throw new Error('PROFILE_MISMATCH')
  }
  ready=true
  render()
} catch {
  ready=false
  app.textContent='المعاينة غير متاحة · Preview unavailable'
}
