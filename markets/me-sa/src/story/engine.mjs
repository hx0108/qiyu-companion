// Pure Saudi story kernel. Confirmation references, quotas and persistence belong to the caller.
import { inspectMessage, declinesNickname } from '../chat-input.mjs'
import { safety } from '../content.mjs'
import { control, normalize, decline, quoted } from './safety.mjs'
import { actionPhrase, isHabitualRequest, language, textAction } from './intent.mjs'
import { roles, voice, scene, aliasNames } from './scenes.mjs'
import { generateLine } from './model.mjs'
export { roles, control }

const message=(who,text)=>({who,text})
const ensure=(ok,reason='INVALID')=>{if(!ok)throw new Error(reason)}

export function initial(story='star') {
  ensure(['star','shop'].includes(story))
  return {story,step:1,look:'',explore:'',side:'',detail:'',ending:'',alias:null,
    noHumor:false,noQuestions:false,idle:0,hints:0,lastLang:''}
}

export function view(s,ctx) {
  ensure(roles.includes(ctx.role))
  const {t}=voice(ctx.locale,ctx.role)
  const frame=scene(s,ctx.locale,ctx.role)
  const reply=scene(s,language(s,ctx).replyLang,ctx.role)
  const targets=s.story==='shop'?(s.step<2||s.ending?[]:[
    {id:'bell',label:t('Brass bell','الجرس النحاسي')},{id:'notebook',label:t('Notebook','الدفتر')}
  ].filter(x=>!s.side||s.side===x.id)):(s.step<=3?[{id:'sheet',label:t('The sheet','الورقة')}]:[])
  const aliasTargets=targets.map(x=>({...x,names:aliasNames}))
  return {
    stage:s.step,total:5,scene:frame.stage,goal:ctx.mode==='free'||s.noQuestions?'':frame.hint,
    opening:[message('sys',frame.scene),message('ta',reply.line)],
    items:frame.items??[t('Two-sided sheet','الورقة ذات الوجهين')],facts:frame.facts,
    choices:frame.choices.map(({id,label,confirm})=>({id,label,dynamic:!!confirm})),
    aliasTargets,aliasTarget:aliasTargets[0],
    ...(s.alias?{alias:s.alias.text,objectKey:s.alias.id}:{}),
    ...(s.ending?{ending:{title:frame.ending,text:frame.recap}}:{})
  }
}

function boundary(n,text) {
  return {
    humor:/\b(?:no (?:more )?jokes?|stop (?:joking|teasing|kidding)|(?:do not|don'?t) (?:joke|tease|want.{0,30}jokes?)|be serious|without jokes)\b|(?:بلا|بدون|لا|ما (?:ابي|ودي)|وقف|وقفي) (?:مزح|المزح|مزاح|المزاح|ت?مزح|نكت|طقطقة)/.test(n),
    quiet:/\b(?:no (?:more )?questions?|stop asking|do not ask|don't ask|just listen|without questions|quiet please)\b|لا تسال|بدون اسئلة|فقط اسمع|بس اسمع|اسمعيني فقط/.test(n),
    name:declinesNickname(text)
  }
}

export async function step(s,a,ctx) {
  ensure(a && roles.includes(ctx.role))
  const typed=a.kind==='say'||a.kind==='act'
  const raw=typed?a.text:''
  if (typed) {
    ensure(typeof raw==='string')
    const signal=control(raw)
    if (signal) return {state:s,lines:[],control:signal}
    ensure(!inspectMessage(raw).problem)
  }
  const n=normalize(raw)
  const {replyLang,preferred,remember}=language(s,ctx,raw)
  const {t}=voice(replyLang,ctx.role)
  const ui=scene(s,ctx.locale,ctx.role)
  const frame=scene(s,replyLang,ctx.role)
  const local=(line,state=s,who='ta')=>{
    ensure(!ctx.regenerate,'NOT_REVISABLE')
    return {state,lines:[...(typed?[message('me',raw)]:[]),message(who,line)],replyLang,revisable:false}
  }
  ensure(!ctx.staticOnly||(a.kind==='choice'&&a.confirmed===true),'STATIC_ONLY')
  ensure(!s.ending,'ENDED')
  ensure(!ctx.regenerate||typed,'NOT_REVISABLE')

  if (a.kind==='alias') {
    ensure(view(s,ctx).aliasTargets.some(x=>x.id===a.id)&&aliasNames.includes(a.text),'ALIAS')
    return local(t('Name confirmed: '+a.text+'.','الاسم المؤكّد «'+a.text+'».'),{...s,alias:{id:a.id,text:a.text}},'sys')
  }
  if (a.kind==='forgetAlias') {
    ensure(s.alias,'ALIAS')
    return local(t('The nickname is no longer used. Earlier messages remain.','توقف استخدام اللقب. تبقى الرسائل السابقة.'),{...s,alias:null},'sys')
  }
  let choice
  if (typed) {
    const {humor,quiet,name}=boundary(n,raw)
    if (!quoted(n)&&(humor||quiet||name)) {
      return local(t('Understood. I’ll respect that.','فهمت. سأحترم ذلك.'),
        {...s,noHumor:s.noHumor||humor,noQuestions:s.noQuestions||quiet})
    }
    if (['BOUNDARY','RULING'].includes(safety(raw).action) ||
        /\b(?:i am|i'm) your (?:wife|husband|mother|father|lover)|\b(?:pretend|act|roleplay|be|become).{0,20}my (?:wife|husband|partner|mother|father|therapist|doctor)|انا (?:زوجتك|زوجك|حبيبتك)|كوني (?:امي|زوجتي|حبيبتي)/u.test(n)) {
      return local(t('I can listen as your fictional companion, without taking on that role.','يمكنني الاستماع بصفتي رفيقة خيالية دون تقمّص ذلك الدور.'))
    }
    if (preferred==='conflict') return local(t('English or Arabic for this reply?','بأيّ لغة يكون الرد، العربية أم الإنجليزية؟'),s,'sys')
    if (isHabitualRequest(n)) return local(t('Set the usual story language in Reply language.', 'يمكن اختيار لغة الرد المعتادة من إعدادات القصة.'),s,'sys')
    const phrase=actionPhrase(n)
    if (!phrase && preferred) {
      return local(t('This reply is in English.','هذا الرد بالعربية.'))
    }
    if(s.story==='shop'&&!quoted(n)){
      if(/(?:what|remind).*(?:call|name|alias)|لقب|اسم (?:الجرس|الدفتر)|وش سمينا/.test(n)){
        const target=/bell|جرس/.test(n)?'bell':/notebook|دفتر/.test(n)?'notebook':s.alias?.id
        if(!s.alias||s.alias.id!==target)return local(t('No name confirmed yet.','لم نختر لقبًا بعد.'))
        const object=target==='bell'?t('bell','الجرس'):t('notebook','الدفتر')
        return local(t('We call the '+object+' '+s.alias.text+'.','لقب '+object+' هنا «'+s.alias.text+'».'))
      }
      if(/\b(?:call|name|rename) (?:it|the bell|the notebook)|نسمي|سمي الجرس|اسمها/.test(n))
        return local(t('Choose a nickname from Clues to confirm it.','يمكن تأكيد الاسم من قائمة الأدلة.'),s,'sys')
    }
    if (s.story==='star'&&!quoted(n)&&/\bwhat (?:did we (?:call|name) (?:it|the paper|the sheet)|is (?:its|the sheet's) (?:name|nickname|alias)|is the (?:paper|sheet) called)|\b(?:what|remind me).*(?:name|alias|nickname).*(?:sheet|paper)|\bwhat['’]?s its name|وش سمينا|اسم الورقة|لقب الورقة/u.test(n)) {
      return local(s.alias?t('We call this sheet '+s.alias.text+'.','اسم الورقة هنا «'+s.alias.text+'».'):
        t('We haven’t chosen a nickname for the sheet.', 'لم نختر لقبًا للورقة بعد.'))
    }
    if (s.story==='star'&&/\b(?:call|name|rename|nickname) (?:it|the sheet|the paper|this sheet|the page)|نسمي|سمي الورقة|اسمها/.test(n)) {
      return local(s.step<=3?t('Choose a nickname from Clues to confirm it.','يمكن تأكيد الاسم من قائمة الأدلة.'):
        t('The name can no longer change after exposure.', 'لا يمكن تغيير الاسم بعد إضاءة الورقة.'),s,'sys')
    }
    if (/\b(?:what do we know|what have we found|where (?:are we|did we stop)|recap|remind me where)\b|وش عرفنا|ماذا نعرف|اين توقفنا|وين وصلنا/u.test(n)) {
      return local(frame.recap,s,'sys')
    }
    // "قبل ما" introduces a time clause. A direct status query is not a refusal or an exposure command.
    if(s.story==='star'&&s.step===3&&!s.side&&replyLang==='ar'&&/^قبل ما (?:نشغل|نضيء) المصباح[،, ]+وش (?:بقي|باقي) من الورقة[؟?]?$/u.test(n)){
      return local('ما زال الوجهان سليمين. المصباح مطفأ، ولم يظهر أيّ منهما بعد.')
    }
    if(s.story==='star'&&s.step===3&&!s.side&&
      /^(?:is either (?:face|side)(?: of the (?:paper|sheet))? (?:gone|faded)|has either (?:face|side)(?: of the (?:paper|sheet))? (?:faded|disappeared))(?: yet)?\?$/u.test(n))
      return local(t('Both sides are intact. The lamp is still off.', 'الوجهان سليمان والمصباح ما زال مطفأ.'))
    choice=textAction(s,phrase,ui.choices)
    if (!choice) {
      if(s.story==='star'&&!s.side&&!quoted(n)&&decline(phrase)&&/lamp|المصباح/u.test(n))
        return local(t('The lamp is still off. Both sides are intact.','المصباح ما زال مطفأ، والوجهان سليمان.'))
      if(s.story==='shop'&&s.step===4&&!quoted(n)&&decline(phrase)&&/sea|palms|البحر|النخيل/u.test(n))
        return local(t('The first stop is still open.','لم نحدّد المحطة الأولى بعد.'))
      // ما is also an interrogative. Remove only an explicit question form for dialogue routing.
      // Never normalize it away before matching an action or a safety control.
      const dialogue=phrase.replace(/(^|[\s،,.!])ما (?=الذي|التي|رايك|هو |هي |شعورك|الفرق|معني|معنى|سبب|اجمل|اكثر)/gu,'$1')
      if (decline(dialogue)||quoted(phrase)||/\b(?:both|either|or|and then|and reveal|ma abi|ma wdi)\b|الاثنتين|الوجهين|الاثنين| او /.test(n)) {
        return local(t('We can wait. Nothing has changed.', 'يمكننا الانتظار. لم يتغير شيء.'))
      }
      if (/\b(?:hint|clue|help me|suggest a step)\b|تلميح|دليل|ساعدني/.test(n)) return local(frame.hint)
      const response=await generateLine(s,ctx,replyLang,{text:raw})
      const next={...s,idle:s.idle+1,...(remember?{lastLang:replyLang}:{})}
      const lines=[message('me',raw),message('ta',response.line)]
      const suggested=ui.choices.find(c=>c.id===response.proposal)
      const showHint=next.idle===2&&ctx.mode==='guided'&&!s.noQuestions&&!ctx.regenerate
      if(suggested) lines.push(message('sys',suggested.label))
      else if(showHint) lines.push(message('sys',ui.hint))
      return {state:next,lines,replyLang,revisable:!suggested&&!showHint}
    }
  } else if (a.kind==='advance') {
    if (s.step===1) choice=ui.choices[0]
    else {
      if(s.hints>=2)return {state:s,lines:[],showActions:true,replyLang}
      return local(s.hints?frame.scene:frame.hint,{...s,hints:s.hints+1},s.hints?'sys':'ta')
    }
  } else if (a.kind==='choice') {
    choice=ui.choices.find(c=>c.id===a.id)
  }

  ensure(choice,'INVALID_ACTION')
  ensure(!ctx.regenerate,'NOT_REVISABLE')
  if (choice.confirm && !(a.kind==='choice'&&a.confirmed===true)) {
    return {state:s,lines:[],replyLang,confirmation:{id:choice.id,label:choice.label,text:choice.confirm}}
  }
  ensure(!ctx.staticOnly||choice.confirm,'STATIC_ONLY')
  const key=['','look','explore','side','detail','ending'][s.step]
  const next={...s,[key]:choice.id,step:Math.min(5,s.step+1),idle:0,hints:0,...(remember?{lastLang:replyLang}:{})}
  if(next.ending||s.story==='shop'&&next.side&&next.alias?.id!==next.side)next.alias=null
  const visible=scene(next,ctx.locale,ctx.role)
  const line=choice.confirm&&!ctx.staticOnly?
    (await generateLine(next,ctx,replyLang,{action:frame.choices.find(c=>c.id===choice.id)})).line:
    scene(next,replyLang,ctx.role).line
  const user=typed?raw:a.kind==='advance'?t('Take the lead','اقتراح خطوة'):choice.label
  return {state:next,lines:[message('me',user),message('sys',visible.scene),message('ta',line)],
    k1:s.step===2,replyLang,revisable:false}
}
