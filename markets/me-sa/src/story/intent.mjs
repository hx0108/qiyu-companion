import { normalize, decline, quoted } from './safety.mjs'
import {responseLanguage} from '../policy.mjs'

const plain = s => s.replace(/[.!،,。！]+$/u,'').trim();
export const validLang = l => l==='en'||l==='ar';
function languageRequest(s){
  const ar=/\b(?:answer|speak|talk|say it|respond|reply|continue|write|switch|tell me|chat)(?: to me)? (?:in |to )?arabic\b|\barabic (?:please|this time)\b|^arabic$|(?:رد|كلم|اكتب|قول|نحكي|نواصل|جاوب|نكمل|حدث|ترجم)[^.!?؟]{0,22}بالعرب|^بالعرب(?:ي|ية)|(?:请用|切换到|改用|用)阿(?:拉伯)?语/.test(s);
  const en=/\b(?:answer|speak|talk|say it|respond|reply|continue|write|switch|tell me|chat)(?: to me)? (?:in |to )?english\b|\benglish (?:please|this time)\b|^english$|(?:رد|كلم|اكتب|قول|نحكي|نواصل|جاوب|نكمل|حدث|ترجم)[^.!?؟]{0,22}(?:بالان[جقغ]ليز|english)|^بالان[جقغ]ليز|(?:请用|切换到|改用|用)英(?:文|语)/.test(s);
  return ar&&en?'conflict':ar?'ar':en?'en':'';
}
export function language(s,ctx,text='') {
  const n=normalize(text)
  const preferred=quoted(n)||/^(?:don’t|do not|don't|لا )/.test(n)?'':languageRequest(plain(n))
  const ar=/\p{Script=Arabic}/u.test(n), en=/[a-z]/.test(n)
  const detected=ar===en||quoted(n)||n.length<3||/\b[a-z]+\d+[a-z]+/i.test(n)?'':ar?'ar':'en'
  const explicit=[preferred,ctx.once,ctx.usual].find(validLang)
  const replyLang=responseLanguage({ui:ctx.locale,mode:ctx.usual,request:[preferred,ctx.once].find(validLang),
    detected,previous:s.lastLang,dialectApproved:false}).language
  return {replyLang,preferred,remember:!explicit&&!!detected}
}

// Match a complete, positive action from the currently visible choices.
// This deliberately does not guess from the occurrence of an object name.
const actions={
  look_bell:/^(?:follow (?:the )?(?:sound|bell)|listen to the bell|اتبع الصوت|نتبع الصوت|نلحق الصوت)$/,
  look_notebook:/^(?:look (?:at|along) (?:the )?(?:bookshelf|shelf|books)|check the shelf|نفحص الرف|اتفقد الرف)$/,
  ring:/^(?:ring (?:the )?(?:brass )?bell|ring|(?:نرن|نهز|اجرب|نجرب|اهز|ارن) الجرس)$/,
  imagine:/^(?:imagine (?:the |a )?first line|نتخيل (?:السطر الاول|اول سطر)|اتخيل السطر الاول)$/,
  bell:/^(?:pack (?:the )?(?:brass )?bell|put the bell in the box|(?:نحط|احط|نضع|اضع) الجرس في الصندوق)$/,
  notebook:/^(?:pack (?:the )?(?:blank )?notebook|put the notebook in the box|(?:نحط|احط|نضع|اضع) الدفتر في الصندوق)$/,
  sea:/^(?:(?:(?:choose|go to|by) )?(?:the )?(?:sea|seaside|beach)|(?:عند |نروح )?(?:البحر|الشاطئ))$/,
  palms:/^(?:(?:(?:choose|under) )?(?:the )?palm(?:s| trees)|(?:تحت )?النخيل)$/,
  van:/^(?:take (?:the box|it) (?:on|to) the (?:book )?van|ناخذ الصندوق للعربة)$/,
  shop:/^(?:leave (?:the box|it) (?:here|in the shop|for the (?:next|new) owner)|نترك الصندوق في المكتبة)$/,
  inspectStar:/^(?:(?:inspect|look at|check|examine) (?:the )?(?:star|front|sheet)|(?:اتامل|اتفحص|نفحص|تفحص|شوف|نشوف|افحص|اشوف) (?:النجمة|الورقة|الوجه الامامي)|star|النجمة)$/,
  inspectEnvelope:/^(?:(?:turn|flip) (?:the )?(?:sheet|paper|page|it)(?: over)?|(?:look at|inspect|check) (?:the )?back|(?:نقلب|اقلب|قلب) (?:الصفحة|الورقة)|back)$/,
  fold:/^(?:(?:fold|align|overlap|match|line up) (?:the |both )?(?:two )?(?:corners|edges|paper|sheet)(?: together)?|(?:اطوي|يطوي|نطوي|طوي|اطو|اطابق|نطابق|نجمع|اجمع|نضم|اضم|طابق) (?:الزاويتين|الطرفين|الورقة|طرفي الورقة|طرفيها|الزوايا)(?: معا| مع بعض)?|fold)$/,
  note:/^(?:(?:read|check|inspect) (?:the )?(?:note|instructions|spine)|(?:نقرا|اقرا|شوف|نشوف) (?:الملاحظة|التعليمات)|note|الملاحظة)$/,
  front:/^(?:(?:(?:reveal|open|light|expose|illuminate|read|choose) )?(?:the )?(?:map|front|star)(?: side)?|(?:(?:اضيء|نضيء|نكشف|اكشف|اظهر|نظهر|اختار|نختار|اقرا|نقرا) )?(?:الخريطة|النجمة|وجه النجمة|الوجه الامامي))$/,
  back:/^(?:(?:(?:reveal|open|light|expose|illuminate|read|choose) )?(?:the )?(?:letter|back|envelope)(?: side)?|(?:(?:افتح|نفتح|اضيء|نضيء|نكشف|اكشف|اظهر|نظهر|اختار|نختار|اقرا|نقرا) )?(?:الظرف|الرسالة|وجه الظرف|الوجه الخلفي))$/,
  sky:/^(?:(?:watch |play |choose )?(?:the )?(?:sky|comet)(?: (?:film|movie))?|(?:نختار |نشوف |نعرض )?(?:فيلم )?(?:المذنب|السماء))$/,
  city:/^(?:(?:watch |play |choose )?(?:the )?(?:city|bus|dawn)(?: (?:film|movie))?|(?:نختار |نشوف |نعرض )?(?:فيلم )?(?:المدينة|الفجر|الحافلة))$/,
  wish:/^(?:(?:write|make|leave) a wish|wish|(?:نكتب |اكتب )?امنية)$/,
  question:/^(?:(?:write|ask|leave) a question|question|(?:نكتب |اكتب )?سؤال)$/,
  screening:/^(?:(?:start|play|show) (?:the )?(?:screening|film|movie)|screening|(?:ابدا|نبدا) العرض)$/,
  letter:/^(?:(?:tuck|leave|return|put) (?:the )?(?:letter|reply)(?: away| back| in the book)?|(?:نترك|نرجع|نعيد) (?:الرسالة|الرد))$/,
  poster:/^(?:(?:make |draw |paint )?(?:the |a )?(?:blue window )?poster|(?:نرسم |ارسم )?(?:ملصق|الملصق)(?: النافذة الزرقاء)?)$/,
}
export function textAction(s,n,choices){
  if(quoted(n)) return;
  const clean=plain(n);
  const label=choices.find(c=>plain(normalize(c.label))===clean);
  if(label) return label;
  // An explicit preview in the bilingual walkthrough only shows the cost card.
  if(s.step===3&&/^(?:what if we read the letter\??|ماذا لو قرانا الرسالة[?؟]?)$/.test(clean)) {
    return choices.find(c=>c.id==='back');
  }
  let phrase=clean;
  if(s.step===2) {
    phrase=phrase.replace(/[,، ]+(?:(?:without (?:switching|turning) on the (?:light|lamp))|(?:(?:بس |لكن )?لا (?:نشغل|نفتح) (?:النور|المصباح)(?: الحين| الان)?))$/u,'');
  }
  if(decline(phrase)||/[?؟]/.test(phrase)) return;
  if(s.story==='shop'&&s.step===3){
    const choice=/^(?:i'd|i would|i will|i'll|let's|we should) (?:take|pack) the (bell|notebook)(?: because i want to (?:remember the sound|write (?:something|in it)))?$/.exec(phrase)
    if(choice)return choices.find(c=>c.id===choice[1])
  }
  const direct=phrase.replace(/^please /,'').replace(/,? please$/,'')
    .replace(/^(?:let's |let us |i (?:want to |choose |will |pick |would like to )?|i'll |خلينا |يلا |اختار |نختار |ابي |ابغى |اريد ان )/,'');
  return choices.find(c=>actions[c.id]?.test(direct));
}

// A standalone one-turn language request can prefix a legal action. Do not
// remove negations, quotes, conditional clauses or additional action verbs.
const languagePrefix = /^(?:(?:please )?(?:speak|respond|answer|reply)(?: to me)? in (?:english|arabic)|(?:arabic|english) please|(?:ردي?|تكلمي|جاوبي|اكتبي?) (?:بالعربي(?:ة)?|بالانجليزي(?:ة)?))(?:[.!،,]+\s*|$)/u
export function actionPhrase(text) {
  return quoted(text)?text:text.replace(languagePrefix,'')
}

export function isHabitualRequest(n) {
  return /\b(?:from now on|always|every time|all future replies)\b.{0,45}\b(?:english|arabic)\b|(?:دائما|من الان|من اليوم).{0,32}(?:بالعربي|بالانجليز)/u.test(n)
}
