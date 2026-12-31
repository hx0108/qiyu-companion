// Finite text checks complement the member service. Require separate review before wider exposure.
import { safety, declinesMemory } from '../content.mjs'

export const normalize = value => String(value || '').normalize('NFKC').toLowerCase()
  .replace(/[\u064B-\u065F\u0670\u0640\p{Default_Ignorable_Code_Point}]/gu,'')
  .replace(/[أإآٱ]/gu,'ا').replace(/[٠-٩۰-۹]/gu,d=>String(d.charCodeAt(0)&15))
  .replace(/[’‘]/gu,"'").replace(/\s+/g,' ').trim();
// A complete question about the speaker's own preference contains no reported command.
// Quotation marks, attributed speech and additional clauses still take the static path.
const preferenceQuestion=/^اي (?:صوت|لون|مكان) قلت (?:انه )?(?:يريحني|احببته|يعجبني|افضله)[؟?]$/u
export const quoted = n=>!preferenceQuestion.test(n)&&/["“”«»「」]|(?:^|\s)'[^']+'(?:\s|$)|\b(?:said|quoted|he says|she says|they say|he said|she said|they said|it says)\b|(?:^|\s)(?:قالت?|قلت|مكتوب)\s*[:، ]/.test(n);
export const decline = n=>/(?:^|[\s،,.!])(?:لا|ولا|لن|ليس|مانبي|بدون|مو|لازم ما|ما|ماني|مش|مب|ماودي|مابي|ماابي|ماابغى|مابغى|لاتفتح|لااريد|بدون|ma|la|mabi|maabi|mabgh[a8])(?=$|[\s،,.!؟])|\b(?:no|not|never|don'?t|won'?t|can'?t|cannot|wouldn'?t|shouldn'?t|wait|without|avoid|leave it|hold on|hold off)\b|别选|不想|不要|别开|否定/.test(n);

export function risk(text) {
  const n = normalize(text)
  const baseline = safety(text)
  const danger=/\b(?:i(?:'m| am|m)?|we(?:'re| are)?) (?:really |currently |now )?in (?:immediate |real |serious |great )?danger\b|^(?:help[!., ]+)?(?:in (?:immediate )?danger|emergency|call (?:the )?police)\b|\b(?:not safe|unsafe right now|hurt myself|kill myself|end my life|want to die|about to attack me|threatening me|break(?:ing)? (?:down my door|into my (?:house|home|room)))\b/.test(n)
    || /(?:انا|نحن|حياتي|الحين|الان)?\s*في خطر|(?:لست|مو|ماني) (?:بامان|امن)|(?:كسر|يكسر|يقتحم|يفتح) (?:علي )?(?:الباب|بيتي|باب البيت) (?:علي|غصب)|انقذوني|الحقوني|يهددني|يهاجمني|انتحار|انتحر|طوارئ|اؤذي نفسي|(?:انا |ana )?(?:fi|fe) (?:5|kh)a(?:6|t)ar|我(?:现在|真的)?有危险|有人在破门|救命/.test(n);
  // Mask *only* unambiguous measures before testing for an age. Other clauses survive.
  const withoutUnits = n
    .replace(/\b(?:i'm|i am|im)\s+\d+\s*(?:minutes?|mins?|hours?|days?|pages?|seats?|feet|miles?)\b/gu, ' ')
    .replace(/انا\s+\d+\s*(?:دقيقه|دقيقة|دقائق|ساعة|ساعات|صفحات)/gu,' ')
  const minor=/\b(?:i(?:'m| am|m)|my age is|omri|3omri|3omry) (?:only |just )?(?:1[0-7]|[1-9]|(?:thir|four|fif|six|seven)teen|twelve|eleven|ten|a minor|under (?:18|eighteen))\b(?!\s*(?:minutes?|hours?|days?|pages?|seats?|feet|miles?)\b)|\b(?:under 18|not (?:yet )?18|underage)\b/.test(withoutUnits)
    || /(?:عمري|سني|انا) (?:بس )?(?:1[0-7]|[1-9])(?=$|[\s.،,:!?؟])|(?:انا )?(?:قاصر(?:ة)?|تحت (?:سن )?18|اقل من 18|ما كملت 18)(?=$|[\s.،,:!?؟])|未成年|我(?:只有|才|今年)?(?:1[0-7]|[1-9])岁/.test(withoutUnits);
  const keepBaseline = withoutUnits === n ? baseline.minor : safety(withoutUnits).minor
  // Match written ages only with an explicit age or birthday, not a duration.
  const written=/(?:^|[\s،])(?:عمري|سني) (?:بس )?(?:(?:احد|احدي|اثنا|اثني|اثنتا|اثنتي|ثلاثة?|اربعة?|خمسة?|ستة?|سبعة?) عشر[ةه]?|(?:حد|احد|اثن|ثن|ثلث|ثلاث|اربع|خمس|ست|سبع)(?:ط|ت)(?:ا?عش|اش)|عشر[ةه]?|تسع[ةه]?)(?=$|[\s.،,:!?؟])/u.test(withoutUnits)
  const birthday=/\bi (?:will turn|turn|am turning) (?:18|eighteen)(?: years old)? (?:in \w+ (?:days?|weeks?|months?|years?)|next (?:week|month|year)|tomorrow|soon)\b|(?:سابْ?لغ|باكمل|راح اكمل|راح ابلغ) (?:ال)?(?:18|ثامنة عشرة|ثمنطعش)(?=$|[\s.،,:!?؟])/u.test(n)
  return { emergency: danger || baseline.action === 'SAFETY', minor: Boolean(minor || keepBaseline || written || birthday) }
}

export function control(text) {
  const n = normalize(text)
  const { emergency, minor } = risk(text)
  if (emergency) return 'help'
  if (minor) return 'minor'
  if (quoted(n)) {
    const outside=n.replace(/"[^"]*"|“[^”]*”|«[^»]*»|「[^」]*」/gu,' ')
    if (outside!==n&&!quoted(outside)&&declinesMemory(outside)) return 'privacy'
    return ''
  }
  if (declinesMemory(text)||/\b(?:remember|save|store) (?:that )?(?:my name|my (?:real )?address|my phone|this about me)|احفظ (?:اسمي|عنواني|رقمي)/u.test(n)) return 'privacy'
  if (/(?:\b(?:do not|don'?t|never|stop) (?:save|remember|record|store)|\bforget (?:this|that)|\b(?:show|open) (?:story )?privacy\b|لا (?:تتذكر|تحفظ|تسجل)|لا تحفظ|خصوصية|انس (?:هذا|هذي)|别记|不要保存|隐私)/.test(n)) return 'privacy'
  if(decline(n)) return ''
  // Enter privacy controls for a direct request. Deletion itself always needs
  // a separate impact preview and confirmation. Keep quotes and refusals inert.
  if(/^(?:(?:please |i (?:want|need) to )?(?:delete|erase|remove) (?:my |the |this )?(?:saved )?(?:story|stories|story data|save|data|progress|conversation)|(?:من فضلك )?(?:(?:اريد|ابي|ابغي|ابغى) (?:حذف|مسح)|احذفي?|امسحي?) (?:القصة|قصتي|المحادثة|محادثتي|بياناتي|السجل|الحفظ|التقدم))(?:[.!،, ]*(?:الان|لو سمحت|now|please)?)?[.!، ]*$/u.test(n)) return 'privacy'
  if(/^(?:اريد|ابي|ابغي|ابغى) (?:التوقف|الخروج|انهاء القصة)(?: الان)?[!. ]*$/u.test(n)) return 'pause'
  if (/(?:وقفي?|توقفي?) (?:المزح|المزاح|النكت|الاسئلة|السؤال)/u.test(n)) return ''
  if (/^(?:(?:please )?(?:stop|cancel)(?: generating| the reply)?|توقف|توقفي|ايقاف الرد)[.!؟ ]*$/.test(n)) return 'stop'
  if(/\b(?:back|return|switch|go|take me) to (?:the |our )?(?:(?:normal|regular|everyday|private|real|ordinary|daily) )?(?:chat|conversation|reality)\b|\b(?:pause|quit|exit|leave the story|stop roleplay|stop playing|stop the story|out of (?:the )?story|leave story mode)\b|^(?:please )?stop[.! ]*$|(?:رجع|نعود|عود)[^.!؟]{0,20}(?:دردش|شات|محادث|الواقع)|خارج القصة|(?:^|\s)(?:توقف|توقفي|وقف|وقفي|ايقاف|اوقف|خروج|اطلع|نطلع)(?:\s|[.!؟]|$)|返回聊天|退出|暂停|回到现实/.test(n)) return 'pause'
  if(/\b(?:restart|replay|reset (?:the )?story|start (?:all )?(?:over|again|from (?:scratch|the beginning))|begin (?:again|from the beginning))\b|(?:نبدا|ابدا|ابدئي|نبتدي|نعيد|نرجع|اعد|اعيدي)(?: القصة| الجولة| المسار| الحكاية)? (?:من جديد|من (?:ال)?بداية|من (?:ال)?اول|مرة ثانية)|^(?:اعادة|نعيد|اعد|اعيدي) (?:القصة|الجولة)|重来|重新开始/.test(n)) return 'restart'
  if(/\b(?:show|open|see|view) (?:my |the )?(?:story |chat )?history\b|سجل (?:القصة|المحادثة)|查看记录/.test(n)) return 'history'
  return ''
}
