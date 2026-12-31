// Only public, reviewed data may be embedded in a release. No environment fallback.
export const pilotDisclosure=Object.freeze({
  version:'SA-PILOT-1',operator:'hexing · United States / الولايات المتحدة',contact:'he643988@gmail.com',
  en:'For invited adults in Saudi Arabia. This account is separate from the China service. To send your sign-in code we need your email address. Resend delivers it. We use protected identifiers and network information for login, fraud prevention and account security. Without an email you cannot sign in. The code expires in 10 minutes. We keep a protected account identifier while the account is active. Our server is in the United States. Your email, messages or support requests may be processed outside Saudi Arabia by our hosting, delivery, AI and support providers. Different data protection rules may apply. If you separately consent to chat, we send your messages and necessary context to OpenAI for text replies. Do not share health, religious, third-party or other sensitive details. The characters are fictional and cannot offer professional advice or emergency help. We keep chats for up to 30 days and only save conversation preferences you explicitly confirm until you remove them. You can decline chat, withdraw consent, view or export your data, and request correction or deletion. To exercise your rights or complain, use Help or contact the operator above. Do not email passwords or codes. We may need to verify your identity. We may retain records required by law. You may also complain to the competent authority in Saudi Arabia.',
  ar:'هذه التجربة للبالغين المدعوين في السعودية. الحساب مستقل عن الخدمة في الصين. نحتاج إلى بريدك لتسجيل الدخول، وترسل Resend رمز التحقق الذي تنتهي صلاحيته بعد عشر دقائق. نستخدم معرّفات محمية ومعلومات الاتصال بالشبكة للتحقق ومنع إساءة الاستخدام وحماية الحساب. لا يمكنك تسجيل الدخول دون بريد إلكتروني. نحتفظ بمعرّف محمي ما دام الحساب نشطًا. خادمنا في الولايات المتحدة. قد يعالج مقدمو الاستضافة والبريد والذكاء الاصطناعي والدعم بريدك أو رسائلك أو طلباتك خارج السعودية، وقد تختلف أنظمة الحماية هناك. إذا وافقت على الدردشة بشكل منفصل، نرسل رسائلك والسياق اللازم إلى OpenAI لإعداد ردود نصية. لا تشارك معلومات صحية أو دينية أو بيانات الآخرين أو أي تفاصيل حساسة. الشخصيات خيالية ولا تقدم استشارة مهنية أو مساعدة طارئة. نحتفظ بالمحادثات لمدة تصل إلى ٣٠ يومًا، ولا نحفظ من تفضيلات الحديث إلا ما تؤكده بنفسك حتى تحذفه. يمكنك رفض الدردشة أو سحب موافقتك أو الاطلاع على بياناتك أو تصديرها أو طلب تصحيحها أو حذفها. لممارسة حقوقك أو تقديم شكوى استخدم المساعدة أو راسل المشغّل أعلاه. لا ترسل كلمات مرور أو رموز تحقق. قد نحتاج إلى التحقق من هويتك، وقد نحتفظ بالسجلات التي يوجبها النظام. يمكنك أيضًا تقديم شكوى إلى الجهة المختصة في السعودية.'
})

// Separate consent and authorization hashes. Public access never derives from an empty list.
export const publicPolicy=Object.freeze({profile:'SA_PUBLIC_EMAIL_V1',minimum:18,
  dailyMailLimit:60,providerPlan:'RESEND_FREE',maxNanoUSD:1000000000,maxFen:1000})
export const publicDisclosure=Object.freeze({...pilotDisclosure,version:'SA-PUBLIC-1',
  en:pilotDisclosure.en.replace('For invited adults in Saudi Arabia.',
    'For adults aged 18 or older. Your first successful email verification creates a new account. Email codes and AI replies are subject to shared service limits.'),
  ar:pilotDisclosure.ar.replace('هذه التجربة للبالغين المدعوين في السعودية.',
    'لمن بلغوا ١٨ عامًا فقط. يُنشأ حسابك عند التحقق من بريدك الإلكتروني لأول مرة. تخضع رموز التحقق وردود الذكاء الاصطناعي لحدود استخدام مشتركة.')})

export function validDisclosure(value){
  if(!value||Object.getPrototypeOf(value)!==Object.prototype||value.version!=='SA-PILOT-1'||
    Reflect.ownKeys(value).length!==5||!['operator','contact','ar','en'].every(k=>
      Object.hasOwn(value,k)&&typeof value[k]==='string'&&value[k].trim()===value[k]&&
      value[k].length>0&&value[k].length<=16000&&!/[\u0000-\u0008\u000b-\u001f\u007f<>]|(?:placeholder|to be confirmed|\bTBD\b|\{\{|\[\[|待填|待核)/i.test(value[k])))return false
  return value.operator.length<=160&&value.contact.length<=254&&
    /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(value.contact)&&
    !/@(?:.*\.)?example\.(?:com|net|org)$|\.(?:test|invalid|example|localhost)$|^verify@auth\.me\.qualisense\.top$/i.test(value.contact)&&
    /\p{Script=Arabic}/u.test(value.ar)&&/[a-z]/i.test(value.en)&&
    [value.ar,value.en].every(t=>/Resend/i.test(t)&&/OpenAI/i.test(t))
}
