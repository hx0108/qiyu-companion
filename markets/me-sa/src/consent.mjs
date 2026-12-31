import {createHash} from 'node:crypto'
import {requireThat as check} from './identity.mjs'

// Only the isolated lab. Never represent these texts as approved legal notices.
const copy={
  SERVICE:{
    'ar-SA':'تجربة محلية للبالغين مع شخصيات خيالية بالذكاء الاصطناعي. نستخدم الرسائل التجريبية للردّ ونحتفظ بها حتى ٣٠ يومًا. سحب الموافقة يوقف الدردشة واستخدام التفضيلات دون حذفها. تبقى حقوقك متاحة. للعودة، تحقّق من بريدك ووافق مجددًا، ثم اختر ما تودّ تفعيله من تفضيلاتك.',
    en:'This local trial uses fictional AI characters for adults. We process sample messages to reply and keep them for up to 30 days. Withdrawal stops chat and pauses preferences without deleting them. Your data rights remain available. To return, verify your email and agree again. Restore preferences individually.'
  },
  MEMORY:{
    'ar-SA':'الحفظ اختياري. نستخدم فقط تفضيلات الحديث التي تؤكدها يدويًا. تبقى حتى تحذفها. إيقاف الحفظ يوقف استخدامها فورًا ولا يعيد تفعيلها تلقائيًا.',
    en:'Saving is optional. Only conversation preferences you confirm manually can be used. They stay until deleted. Turning memory off pauses their use immediately. They will not resume automatically.'
  },
  ANALYTICS:{
    'ar-SA':'إحصاءات الاستخدام اختيارية ولا تؤثر على الدردشة. في هذه التجربة نسجّل اختيارك فقط، ولا نجمع إحصاءات أو بيانات بحثية.',
    en:'Usage statistics are optional and do not affect chat. This trial records only your choice. It collects no analytics or research data.'
  }
}
const pilotCopy={
  SERVICE:{
    'ar-SA':'الدردشة اختيارية مع شخصية خيالية بالذكاء الاصطناعي. نرسل رسائلك والسياق اللازم إلى نموذج نصي من OpenAI لإعداد الردود. خادمنا في الولايات المتحدة. نحتفظ بالمحادثات لمدة تصل إلى ٣٠ يومًا. يمكنك اختيار «ليس الآن» أو سحب موافقتك من الإعدادات. يتوقف عندها الحوار واستخدام التفضيلات دون حذفها، وتبقى حقوقك متاحة. للعودة، تحقّق من بريدك ووافق مجددًا، ثم أعد تفعيل كل تفضيل تريده على حدة.',
    en:'Chat with a fictional AI character is optional. We send your messages and the necessary context to an OpenAI text model to prepare replies. Our server is in the United States. Chats are kept for up to 30 days. You can choose “Not now” or withdraw in Settings. Withdrawal stops chat and pauses preferences without deleting them. You can still exercise your data rights. To return, verify your email and agree again. Resume each preference separately.'
  },
  MEMORY:{
    'ar-SA':'الحفظ اليدوي اختياري. قد نرسل تفضيلات الحديث التي تؤكدها إلى OpenAI ضمن سياق الرد. إيقاف الحفظ يوقف استخدام التفضيلات دون حذفها. لا نعيد تفعيلها تلقائيًا.',
    en:'Manual memory is optional. Preferences you confirm may be sent to OpenAI as context for replies. Turning memory off pauses their use without deleting them. They will not resume automatically.'
  },
  ANALYTICS:{
    'ar-SA':'إحصاءات الاستخدام اختيارية. يمكنك رفضها أو سحب موافقتك عليها دون أن يؤثر ذلك في الدردشة.',
    en:'Usage statistics are optional. Declining or withdrawing permission does not affect chat.'
  }
}
function catalogue(translated,version,policy){
  return Object.freeze(Object.fromEntries(Object.entries(translated).map(([purpose,translations])=>
    [purpose,Object.freeze(Object.fromEntries(Object.entries(translations).map(([locale,text])=>{
      const evidence=[purpose,version,locale,text]
      // Bind the public details shown alongside the decision, not just its short text.
      if(policy)evidence.push(policy.operator,policy.contact,locale==='ar-SA'?policy.ar:policy.en)
      const notice=createHash('sha256').update(JSON.stringify(evidence)).digest('hex')
      return [locale,Object.freeze({text,notice,version})]
    })))])))
}
export const notices=catalogue(copy,'lab-3')
export function noticesFor(policy){
  if(policy===null)return notices
  check(['SA-PILOT-1','SA-PUBLIC-1'].includes(policy?.version)&&['operator','contact','ar','en'].every(k=>
    typeof policy[k]==='string'&&policy[k].trim().length>0)&&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(policy.contact)&&/\p{Script=Arabic}/u.test(policy.ar)&&
    /[a-z]/i.test(policy.en),'SITE_CONFIG')
  return catalogue(pilotCopy,policy.version,policy)
}
export function decision(purpose,allowed,expected,locale='ar-SA'){
  const n=notices[purpose][locale]
  return {purpose,allowed,expected,locale,notice:n.notice,version:n.version}
}
export function validateDecision(b,displayed=notices){
  check(typeof b.purpose==='string'&&Object.hasOwn(displayed,b.purpose)&&['ar-SA','en'].includes(b.locale)&&
    typeof b.allowed==='boolean'&&Number.isSafeInteger(b.expected)&&b.expected>=0)
  const n=displayed[b.purpose][b.locale]
  check(b.version===n.version&&b.notice===n.notice,'VERSION')
}
export async function latestChoices(c){
  const {rows}=await c.query(`select distinct on (purpose) purpose,allowed,version,locale,changed,revision,reason
    from sa.consents where revision is not null order by purpose,revision desc`)
  return Object.fromEntries(rows.map(({purpose,reason,...value})=>[purpose,reason?{...value,reason}:value]))
}
