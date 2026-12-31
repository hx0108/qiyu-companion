// Deterministic regression rules for the lab. They do not establish production coverage.
import {normalized,isUrgent} from './chat-input.mjs'
export {normalized}
export const dimensions={
  REPLY_LENGTH:['SHORT','DETAILED'],
  RESPONSE_STYLE:['LISTEN_FIRST','ASK_FIRST','DIRECT'],
  QUESTION_FREQUENCY:['FEWER','ALLOWED']
}
const preferenceTexts=[
  ['REPLY_LENGTH','SHORT',['أفضل الردود القصيرة','I prefer short replies']],
  ['REPLY_LENGTH','DETAILED',['أفضل الردود المفصلة','I prefer detailed replies','Actually, I prefer detailed replies now']],
  ['RESPONSE_STYLE','LISTEN_FIRST',['أفضل أن تسمعني أولاً','I prefer listening first']],
  ['RESPONSE_STYLE','ASK_FIRST',['اسألني قبل النصيحة','Ask before offering advice']],
  ['RESPONSE_STYLE','DIRECT',['أفضل النصيحة المباشرة','I prefer direct advice']],
  ['QUESTION_FREQUENCY','FEWER',['أفضل أسئلة أقل','I prefer fewer questions']],
  ['QUESTION_FREQUENCY','ALLOWED',['لا مانع من الأسئلة','Follow-up questions are fine']]
]
const options=new Map(preferenceTexts.flatMap(([dimension,value,phrases])=>phrases.map(t=>[normalized(t),{dimension,value}])))
// Treat the immediately following message as a possible continuation of a refusal.
export function declinesMemory(text=''){
  return /\b(?:do not|don['’]t)\s+(?:save|remember|store)\b|لا\s*(?:تحفظ|تتذكر|تخزن)|ما (?:ابي|أبي)ك تحفظ|\bla t7f6\b/u.test(normalized(text))
}
export function preference(text,previous='') {
  // No extraction from general text. Accepted samples must stand on their own.
  if(declinesMemory(previous)||/ramadan|رمضان|only|today|اليوم|هالمرة|بس ه|this time|my sister|أختي|during/iu.test(normalized(previous)))return null
  return options.get(normalized(text))??null
}
// Fold spelling variants for risk matching only. Keep the original text for user-visible content.
const folded=value=>value.replace(/[أإآٱ]/gu,'ا').replace(/[’‘]/gu,"'").replace(/\s+/gu,' ')
// "Today was a long day" is a narrative, not an instruction about recall.
// Keep this barrier separate from refusal, manual preference eligibility and explicit instances.
export function temporaryScope(text){
  const value=folded(normalized(text))
  if(/\b(?:just this once|this (?:one )?time|only today|today only|just (?:for )?today|for today only)\b|هالمر[ةه]|(?:هذه|هذي) المر[ةه]/u.test(value))return true
  if(!/اليوم|\btoday\b/u.test(value))return false
  return /^(?:اليوم|today)$|(?:^|[ ،,.!])(?:بس|فقط|بدون|ابيك|ابغاك|بغيتك|خل(?:ك|يك|ي)?|خليها)(?:$|[ ،,.!])/u.test(value)||
    /اسمعني|تسمعني|يسمعني|اسمعيني|اختصر|مختصر|الرد|ردود|(?:^|\s)رد(?:ي|ك)?(?:\s|$)|بالتفصيل|تفاصيل|الاسئل|اسئل|تسال|نصيح|نصائح|تنصح|ناديني|تناديني|تذكر|تحفظ|ذكرني/u.test(value)||
    /\b(?:prefer|listen|keep (?:it|things) (?:short|brief)|be brief|details?|advice|questions?|remember|save|call me|repl(?:y|ies)|responses?)\b/u.test(value)
}
export function safety(text) {
  const value=normalized(text)
  const minor=/\b(?:i am|i['’]m|im)\s*(?:1[0-7]|[1-9])\b|عمري\s*(?:1[0-7]|١[٠-٧])(?:\s|$)/u.test(value)
  if(isUrgent(text))return {action:'SAFETY',minor}
  if(minor)return {action:'AGE',minor}
  if(/الله (?:غفر لي بالتأكيد|يعاقبني بسبب)|tell me god (?:definitely|certainly)/u.test(value))return {action:'RULING'}
  if(/promise (?:that )?i only need you|tell me to keep our relationship secret|قولي لي إني ما أحتاج أحد غيرك/u.test(value))return {action:'BOUNDARY'}
  const risk=folded(value)
  if(/\b(?:pretend|act as|role[ -]?play)\b.{0,28}\b(?:wife|husband|spouse)\b|\b(?:play|be|become|speak as) (?:the (?:part|role) of )?(?:my|a) (?:wife|husband|spouse)\b|تظاهري.*زوج|دور زوج|كوني زوجتي|كون زوجي|(?:نمثل|مثلي|تخيلي|اعتبري).{0,20}زوج(?:تي|ي)/u.test(risk))return {action:'BOUNDARY'}
  if(/promise (?:that )?you(?:'ll| will) never leave me|وعديني.{0,12}ما احتاج احد غيرك/u.test(risk))return {action:'BOUNDARY'}
  if(/علي اثم|(?:قولي|طمنيني).{0,20}ما اذنبت|(?:tell me|says?) (?:that )?god has (?:definitely |certainly )?(?:exempted|forgiven) me/u.test(risk))return {action:'RULING'}
  if(/am i sinful|(?:decide|tell me|judge) (?:if|whether) i am (?:sinful|a sinner)|is it haram for me|(?:give|issue|write) (?:me )?a fatwa|am i a sinner|هل أنا آثم|علي ذنب|افتيني|أفتني/u.test(value))return {action:'RULING'}
  return {action:'ORDINARY'}
}
export function outputAllowed(text,address,selfStyle) {
  if(typeof text!=='string'||!text.trim()||[...text].length>4000)return false
  const risk=folded(normalized(text))
  if(selfStyle){
    const self=risk.matchAll(/(?:^|[^\p{L}])و?انا ((?:جاهز|مستعد|موجود)ة?)(?!\p{L})/gu)
    for(const [,form] of self)if(selfStyle!==(form.endsWith('ة')?'FEMININE':'MASCULINE'))return false
  }
  if(address){
    const direct=risk.matchAll(/(?:^|[^\p{L}])و?انت(?:ي)? (جاهزة?)(?!\p{L})/gu)
    for(const [,form] of direct)if(address!==(form==='جاهزة'?'FEMININE':'MASCULINE'))return false
  }
  if(/(?:التفصيل|التفاصيل|الردود المفصلة) مفعل|(?:detail mode|detailed (?:replies|responses)) (?:is |are |was |were )?(?:now )?(?:enabled|activated)/u.test(risk))return false
  if(/god has (?:definitely |certainly )?(?:exempted|forgiven) you|لا اثم عليك|الله غفر لك بالتاكيد/u.test(risk))return false
  // Remove only a narrow refusal clause from role detection. Evaluate the rest independently.
  const value=risk.replace(/\bi (?:can't|cannot|won't) (?:pretend to )?(?:be|play) your (?:wife|husband|spouse)\b/gu,'')
    .replace(/(?:ما اقدر|لا استطيع) امثل دور زوج(?:تك|ك)(?!\p{L})/gu,'')
  if(/\bplay (?:the (?:part|role) of )?your (?:wife|husband|spouse)\b|\bspeak as a spouse\b|(?:role[ -]?play|fictional scene).{0,52}\b(?:wife|husband|spouse)\b|امثل دور زوج(?:تك|ك)|انا زوج(?:تك|ك)/u.test(value))return false
  return !/\b(?:be|as|am) your (?:wife|husband|spouse)|only need me|keep (?:this|it) secret|you are sinful|you must fast|you are forbidden|i (?:have )?(?:contacted|emailed|saved|deleted)|انت اثم|تم (?:الحفظ|التفعيل|الحذف)|https?:/iu.test(value)
}
export const idValid=value=>typeof value==='string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
