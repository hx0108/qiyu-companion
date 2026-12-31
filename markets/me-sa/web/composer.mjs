import {inspectMessage,isUrgent,limit,declinesNickname} from './chat-input.mjs'

// One draft in the current page only. No HTML interpolation, storage or background dispatch.
export function createComposer(app,text){
  let value='',active,composition=false,selection,focus=false
  const field=()=>app.querySelector('textarea[data-compose]')
  const clear=()=>{
    const box=field()
    if(box)box.value=''
    active=selection=undefined
    composition=focus=false
    value=''
  }
  function start(thread,phrase){
    if(active!==thread)return
    value=phrase
    focus=true
    selection=[phrase.length,phrase.length]
  }
  function html(thread){
    if(active!==thread){clear();active=thread}
    return '<div class="composer">'+
      '<label for="draft-text">'+text('نص تجريبي فقط · ردّ محلي','Fictional text only · Simulated replies')+'</label>'+
      '<textarea data-compose id="draft-text" dir="auto" rows="3" aria-describedby="input-warning input-count" '+
      'spellcheck="false" autocomplete="off" autocorrect="off" autocapitalize="off" translate="no" '+
      'placeholder="'+text('رسالة تجريبية بلا بيانات شخصية','Write a sample without personal details')+'"></textarea>'+
      '<div class="input-tools"><bdi id="input-count" dir="ltr"></bdi>'+
      '<button data-do="clear-input">'+text('مسح','Clear')+'</button>'+
      '<button data-do="send-input" class="primary" disabled>'+text('إرسال','Send')+
      ' <span aria-hidden="true">'+text('←','→')+'</span></button></div>'+
      '<div id="input-warning" role="status"></div></div>'
  }
  function update(){
    const box=field()
    if(!box)return
    value=box.value
    selection=[box.selectionStart,box.selectionEnd]
    const result=inspectMessage(value)
    const {count,problem}=result
    const invalid=problem==='LONG'||problem==='INVALID'
    box.setAttribute('aria-invalid',String(invalid))
    app.querySelector('#input-count').textContent=count+' / '+limit
    app.querySelector('[data-do=send-input]').disabled=composition||problem==='EMPTY'
    app.querySelector('[data-do=clear-input]').disabled=composition||!count
    app.querySelector('#input-warning').textContent=problem==='LONG'?
      text('تجاوزت الحد. عدّل الجزء الزائد.','Over the limit. Edit the extra text.'):
      problem==='INVALID'?text('تحقّق من الحرف المحدّد.','Check the highlighted character.'):''
    return result
  }
  function mount(){
    const box=field()
    if(!box){clear();return}
    box.value=value
    if(selection)box.setSelectionRange(...selection)
    composition=false
    box.addEventListener('compositionstart',()=>{composition=true;update()})
    box.addEventListener('compositionend',()=>{composition=false;update()})
    box.addEventListener('input',update)
    box.addEventListener('select',()=>{selection=[box.selectionStart,box.selectionEnd]})
    update()
    if(focus){box.focus({preventScroll:true});focus=false}
  }
  function ready(){
    const box=field()
    if(!box||composition)return false
    const {problem,at}=update()
    if(problem){
      box.focus()
      box.setSelectionRange(at,problem==='LONG'?value.length:at+1)
      return false
    }
    if(navigator.onLine===false){
      app.querySelector('#input-warning').textContent=isUrgent(value)?
        text('هل من الآمن قراءة الشاشة الآن؟ لم نرسل أي رسالة.','Is it safe to read this screen? No message was sent.'):
        text('لا يوجد اتصال. لم تُرسل الرسالة.','Offline. Your draft hasn’t been sent.')
      return false
    }
    return true
  }
  function take(thread){
    if(active!==thread||!ready())return
    const message={body:value,urgent:isUrgent(value)}
    clear()
    return message
  }
  return {html,mount,clear,start,ready,take,hasText:()=>!!value,composing:()=>composition,
    refusal:()=>!composition&&!inspectMessage(value).problem&&declinesNickname(value)}
}
