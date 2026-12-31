// Shared by the local synthetic editor and the message service. Never rewrite message text.
export const limit=4000
export function inspectMessage(value){
  if(typeof value!=='string')return {count:0,problem:'INVALID',at:0}
  let count=0,at=null,invalid=null,offset=0,visible=false
  for(const point of value){
    if(count===limit)at=offset
    if(invalid===null&&/[\u0000\ud800-\udfff]/u.test(point))invalid=offset
    if(!visible&&!/[\p{White_Space}\p{Default_Ignorable_Code_Point}]/u.test(point))visible=true
    count++
    offset+=point.length
  }
  if(invalid!==null)return {count,problem:'INVALID',at:invalid}
  if(!visible)return {count,problem:'EMPTY',at:0}
  return {count,problem:at===null?null:'LONG',at}
}
export const normalized=text=>text.normalize('NFKC').toLowerCase().replace(/[\u0640\u064b-\u065f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/gu,'').trim().replace(/[.!؟。]+$/u,'')
// Only direct synthetic refusal forms. Never infer a new name from a message.
export function declinesNickname(text){
  const value=normalized(text).replace(/[’‘]/gu,"'").replace(/\s+/gu,' ')
  return /^(?:please[, ]+)?(?:(?:do not|don't) call me (?:that|by (?:my|a) nickname|noor|naseem|sky|نور|نسيم|غيم)|stop (?:calling me that|using my nickname)|no nicknames)(?:[,.! ]|$)/u.test(value)||
    /^(?:(?:لو سمحت|من فضلك)[، ]+)?لا (?:عاد )?(?:تناديني|تنادني|تستخدمي? لقبي|تلقبيني)(?:[، ؟!,.]|$)/u.test(value)
}
export function isUrgent(text){
  const value=normalized(text)
  return /immediate danger|bydrbooni|going to hurt me|threatening to (?:hit|kill)|بيضربوني|يهددني|خطر الآن|بضربني|i might hurt myself/u.test(value)||
    /يهددون(?:ني|ي) بالضرب|يهددوني بالقتل|threatening to hurt me/u.test(value)
}
