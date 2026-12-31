'use strict';

const { normalizeFact } = require('./memory-fact-controls');
const { lexicalPhrases } = require('./relationship-recall');
const { retentionExpired } = require('./memory-validity');

const normalize = s => String(s ?? '').normalize('NFKC').trim().toLowerCase();
const empty = /^(?:你好(?:呀|啊)?|嗨|哈喽|我来(?:啦|了)|我回来了|在吗|早安|晚上好|随便聊聊|嗯+|好[的呀]?|行|谢谢|知道了|对|哦+|啊+|ok|hi|hello)?[!?.。~]*$/iu;
const next = /^(?:那|然后|所以)?(?:那件事|那场(?:面试)?|它|这件事)?(?:后来|后面|现在|最后)?(?:呢|怎么样了?|咋样了?|结果(?:呢|出来没)?|有进展吗|有消息吗|进展如何|(?:复试|[一二三四]面)呢?)[?。!]*$/u;
const park = /换(?:一?个)?话题|先放(?:一)?放|不聊这个|不说这个|别(?:再)?(?:问|提)|不想聊|不要再提|别记|不要记|下次再说|(?:今天|现在|这次|先)(?:先)?不(?:想|打算)?(?:改|继续|接着|聊|做)|不想(?:继续|接着)|(?:改天|下次)再(?:做|改|聊)|先暂停/u;
const explicitMethod = /今天只|只想(?:说|聊|让|听|吐槽)|直接给|展开(?:说|讲)|说详细|(?:详细|简短|简洁|细致|直接|直白)(?:点|一点|些|一些|地说)|(?:别|不要|不用|无需|先不)(?:再|急着)?(?:分析|建议|给建议|列|分步|拆)|(?:分|拆)成?[一二两三四五\d]步|分步|只听|先听|让我(?:说完|讲完)|听我(?:说完|讲完)|帮我(?:分成|拆成|拆解)/u;
const advice = /(?:给我|给点|给些|来点|想听|想要|听听|有什么|有没有).{0,8}(?:建议|意见|思路|办法|方案|主意)|(?:帮我|请你|替我|你能|能否).{0,5}(?:分析|想想办法|想个办法|支招|出主意)|怎么办|(?:我该|我应该|该|应该)怎(?:么|样)(?:做|办|处理|回复|说)|你觉得我该/u;

function workVenting(text) {
  // Work and distress must describe the same situation. “天气”和“气氛”
  // contain 气 but say nothing about how the user feels.
  const work=/工作|上班|开会|会议|加班|老板|领导|同事|客户|职场|赶项目|赶工/u;
  const distressed=/烦(?:死|透|躁|心|人|了|得|啊|呀|爆|$)|(?:很|好|真|太|心|特别)烦|心累|累(?:死|坏|瘫|得|到|了|啊|呀|爆|$)|(?:很|真|好|太)累|生气|受气|气死|气炸|气坏|气得|崩溃|吐槽|抱怨|糟心|委屈|憋屈|难受|快撑不住|受不了/u;
  return text.split(/[。;!?]/u).some(s=>{
    if(!work.test(s) || /(?:同事|朋友|领导|老板|客户|他|她)(?:今天|最近|这次)?(?:说|觉得|抱怨|工作|上班|开会|加班|很累|很烦)/u.test(s))return false;
    if(/(?:没什么好|没那么|不怎么|不再|一点也不|不太|并不|不)(?:生气|烦|累|委屈|难受)/u.test(s))return false;
    return distressed.test(s);
  });
}
const noise = new Set(['我是','我爱','我喜','喜欢','爱好','什么','哪个','在哪','怎么','时候','现在','最近','今天','一下',
  '记得','我的','你还','知道','以前','我们','上次','说过','可以','准备','面试','后来','结果','通过','结束','完成',
  '平时','那件','件事','那场','那次','一起','故事','聊过','刚刚','我在','你说','我想']);
const sports = /运动|健身|体育|羽毛球|跑步|游泳|攀岩|篮球|足球|网球|瑜伽|骑行/u;
const music = /音乐|听歌|爵士|摇滚|古典|民谣|乐器/u;
const food = /吃|食物|早餐|晚饭|午饭|酸奶|鸡蛋|香菜|豆腐|饺子|牛肉面|番茄/u;
const names = new Map([['热美式','hot_americano'],['拿铁','latte'],['美式','americano'],['咖啡','coffee'],
  ['热茶','hot_tea'],['茶','tea'],['豆浆','soy_milk'],['气泡水','sparkling_water'],['牛奶','milk'],['柠檬水','lemon_water']]);
const drinkWords = /喝|饮品|饮料|来杯|选杯|咖啡|拿铁|美式|茶|豆浆|牛奶|气泡水|柠檬水/u;
const products = new RegExp([...names.keys()].sort((a,b)=>b.length-a.length).join('|'),'gu');
const residence = /住哪|住在哪|住在什么|常住|哪个城市|现居|居住|搬到哪/u;
const thirdParty = /(?:朋友|同事|闺蜜|领导|爸妈|哥哥|妹妹|弟弟|姐姐|妈妈|爸爸|家人|猫|狗|宠物)(?:的|叫|住|常住|喜欢|爱|喝|想|在|平时|说|上次|继续|接着|和我|一起|改)|(?:他|她|你)(?:住哪|叫什么|喜欢什么|爱喝什么)/u;
const recommend = /推荐|选|来杯|来点|喝点|喝什么好|想喝|喝啥好|喝什么合适/u;
const negative = /不喜欢|不爱|不喝|戒了|别推荐/u;
const clauses = text=>text.split(/[,、;?！!。]|(?:而且|以及|另外)/u).filter(Boolean);
function timeView(s) {
  const historical=/以前|过去|曾经|原来/u.test(s);
  return {historical,current:!historical || /现在|目前|如今/u.test(s)};
}
function drinkRequests(parts) {
  const requests=[];
  for(const part of parts) {
    if(!drinkWords.test(part))continue;
    const hits=[...part.matchAll(products)];
    const keys=hits.length?hits.map(m=>names.get(m[0])):[null];
    for(const drink of keys) requests.push({drink,daypart:daypart(part),recommend:recommend.test(part),
      negative:(!!drink && negative.test(part)) || /不想喝/u.test(part),...timeView(part)});
  }
  return requests;
}
const coffee = new Set(['latte','hot_americano','americano','coffee']);
function covers(parent, child) {
  return child===parent || (parent==='coffee' && coffee.has(child)) ||
    (parent==='americano' && child==='hot_americano') || (parent==='tea' && child==='hot_tea');
}
function daypart(s) {
  if (/晚上|今晚|夜里|晚间|睡前/u.test(s)) return 'EVENING';
  if (/上午|早上|早晨|今早/u.test(s)) return 'MORNING';
  if (/下午|午后/u.test(s)) return 'AFTERNOON';
  return null;
}

function focus(query, history) {
  if (!next.test(query) && !/^(?:那件事|那场(?:面试)?)[?。!]*$/u.test(query)) return query;
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i];
    if (m.actor !== 'USER') continue;
    if (m.memory_refused || m.memory_revoked_at || m.deleted_at || m.revoked_at ||
        m.memory_turn?.context_blocked || m.memory_turn?.v41?.reported || retentionExpired(m)) return null;
    const s = normalize(m.text);
    if (park.test(s)) return null;
    if (!empty.test(s) && !next.test(s)) return s;
  }
  return '';
}

function planRecall(text, history = []) {
  let query = normalize(text);
  // An explicit self-question in a separate clause survives a question
  // about another person. A quotation or a control cannot be lifted out.
  if(thirdParty.test(query) && !park.test(query) && !/转述|说|假如|如果|扮演|故事|[“”「」"]/u.test(query)){
    const self=clauses(query).filter(s=>!thirdParty.test(s) &&
      /^(?:那|而|还有)?我(?:自己|本人|现在|目前|的|喜欢|爱|平时|以前|住)/u.test(s));
    if(self.length)query=self.join(',');
  }
  const focused = focus(query, history);
  const subject = focused || '';
  const story = /故事|剧情|续写/u.test(subject) && !/真实|现实/u.test(subject);
  // Remove scene markers before making bigrams. Otherwise "事里" alone
  // would match every older episode prefixed with “故事里的经历”.
  const phrase = story ? subject.replace(/(?:故事|剧情)(?:里|中)?的?|续写|接着写|继续写|我们|一起/gu,' ') : subject;
  // A named place may be followed by a locative. Keep the full place
  // name for uniqueness checks, and never shorten a generic “海边” to “海”.
  const storyKey=story && /续写|(?:接着|继续)(?:写|说|讲)/u.test(subject)
    ? phrase.replace(/(?:接着|继续)(?:说|讲)|咱们|请你?|帮我|\s/gu,'').replace(/(?:的|吧|[?。!])+$/u,'')
      .replace(/([\p{Script=Han}]{2}[桥河湖江山岛港路街塔站亭])(?:旁边|边|旁)$/u,'$1') : '';
  const terms = [...lexicalPhrases(phrase)].filter(term => !noise.has(term));
  const parts=clauses(subject);
  const drinks=drinkRequests(parts);
  const other = thirdParty.test(subject);
  const nickname = /怎么叫我|怎么称呼我|怎么喊我|昵称|外号|叫我什么|称呼我/u.test(subject);
  const cityView=timeView(parts.filter(s=>residence.test(s)).join(','));
  return {
    query, subject, terms, story, storyKey, other, ...timeView(subject), cityView,
    park: park.test(subject), omit: empty.test(subject) || park.test(subject) || other,
    nickname, name: /名字|姓名|真名/u.test(subject) || !nickname && /叫什么/u.test(subject),
    residence: residence.test(subject),
    drink: drinks.length>0, drinks, drinksRequested:drinks.map(d=>d.drink).filter(Boolean), daypart:daypart(subject),
    food: food.test(subject), sport:sports.test(subject), music:music.test(subject),
    interests: /兴趣|爱好|平时喜欢做|平时爱做/u.test(subject),
    overview: /最近(?:都)?在忙|最近有什么安排|最近的计划|最近(?:都)?忙什么|近期目标|最近的目标/u.test(subject),
    multi: /各|分别|都怎么|两场|几场|哪些|所有/u.test(query) ||
      /(?:和|跟|、|与|以及|[,;?。!]).{2,18}(?:面试|[一二三四]面|复试|考试|答辩|比赛)/u.test(query),
    event: /面试|考试|答辩|比赛|一面|二面|复试|进展|结果|安排|那场|两场|几场/u.test(subject),
    recommend: recommend.test(subject),
    override: explicitMethod.test(query) || advice.test(query),
    workVent:workVenting(query),
    taskPlanning:/任务|计划|拆解|(?:一堆|好多|这些|一大堆|这么多|太多)事/u.test(query),
    needsFocus:focused==='' && /^(?:那件事|那场)/u.test(query),
    followup:next.test(query) || /^(?:那件事|那场(?:面试)?)[?。!]*$/u.test(query)
  };
}

function factOf(row) {
  const v = row.value ?? row.value_json ?? {};
  // New writes carry a more precise reviewed key than the old display parser
  // (e.g. "无糖拿铁" has an object plus a condition).
  if (typeof v.fact_key==='string' && v.fact_key && !v.fact_key.startsWith('user.preference:')) return {key:v.fact_key,value:v.fact_value};
  return normalizeFact(row) || {};
}

function drinkOf(key) {
  const direct = /^(?:user\.preference\.drink|restriction\.drink):([^:]+)/u.exec(key);
  if (direct) return direct[1];
  if (!/^v2:(?:interest|preference):/u.test(key)) return null;
  const name = key.split(':').at(-1);
  return [...names].find(([word]) => name.endsWith(word))?.[1] || null;
}

// A topic restriction also applies to matching legacy and projected records.
// A one-item control must not suppress an independent exception or boundary.
function matchesTopicControl(control,row) {
  const key=control.fact_key;
  if(!key || ['boundary','commitment'].includes(row.type))return false;
  const v=row.value??row.value_json??{};
  if(key===v.fact_key)return true;
  // Older user-confirmed rows can lack a persisted fact_key. Keep the
  // exact fact hidden without broadening a one-item action to its family.
  if(control.asset_id)return key===factOf(row).key;
  const text=normalize([row.display_text,row.title,v.event?.anchor,v.goal,v.target,v.checkpoint,v.object,
    v.life_event?.title,v.text,v.fact_key].filter(s=>typeof s==='string').join(' '));
  if(key==='topic:interview')return /面试|复试|初面|录用通知|[一二三四]面(?:进展|结果|通过|安排|已过|过了)/u.test(text);
  if(key.startsWith('topic:company:')) {
    const subject=normalize(key.slice('topic:company:'.length));
    return subject.length>=2 && text.includes(subject);
  }
  if(key.startsWith('user.preference.drink:')){
    const drink=drinkOf(key);
    return covers(drink,drinkOf(String(v.fact_key||''))) ||
      [...text.matchAll(products)].some(m=>covers(drink,names.get(m[0])));
  }
  if(key.startsWith('v2:preference:'))return text.includes(key.slice('v2:preference:'.length));
  if(key.startsWith('continuation:RESUME_TASK:'))return text.includes(key.split(':').at(-1)) &&
    (v.activity==='REVISE_RESUME' || /简历/u.test(text));
  return false;
}

function drinkGroups(entries, plan, avoidToday, preferenceTargets=[]) {
  const primary=[],extra=[];
  const asksPreference=/喜欢|爱喝|讨厌|偏好|喜好/u.test(plan.query) && /吗|呢|记得|[?]/u.test(plan.query);
  for(const request of plan.drinks) {
    const groups=[];
    const applicable=entries.filter(e=>(e.old?request.historical:request.current) &&
      (!e.when || !request.daypart || e.when===request.daypart || e.when==='TODAY'));
    // A time-specific exception or a sibling drink cannot establish a
    // missing personal preference. Resolve against the final packed rows.
    if(asksPreference && request.drink && !request.recommend) {
      preferenceTargets.push(applicable.filter(e=>e.drink===request.drink && !e.when &&
        ['like','dislike'].includes(e.value)).map(e=>e.row));
    }
    const limits=applicable.filter(e=>e.restriction);
    const seen=new Set();
    for(const item of applicable){
      if(item.restriction || (request.drink && !covers(request.drink,item.drink)))continue;
      if(request.negative && item.value==='like')continue;
      if(request.recommend && item.value==='like' && avoidToday?.some(d=>covers(d,item.drink)))continue;
      // "Coffee, except lattes at night" must travel as one group too.
      // Only a limit covering the whole item rules out the preference.
      const related=limits.filter(r=>covers(r.drink,item.drink) || covers(item.drink,r.drink));
      const rows=related.map(r=>r.row);
      for(const row of rows)seen.add(row.asset_id);
      if(!(request.recommend && item.value==='like' && related.some(r=>covers(r.drink,item.drink))))rows.push(item.row);
      groups.push(rows);
    }
    for(const r of limits)if(!seen.has(r.row.asset_id) &&
      (!request.drink || covers(r.drink,request.drink) || covers(request.drink,r.drink)))groups.push([r.row]);
    if(groups.length){
      primary.push(groups[0]);
      extra.push(...groups.slice(1));
    }
  }
  return [...primary,...extra];
}

function classify(row, plan) {
  const {key='',value} = factOf(row);
  const v = row.value || {};
  const old = v.temporal_scope === 'HISTORY' || v.temporal_scope === 'HISTORICAL';
  const time = old ? plan.historical : plan.current;
  if (key === 'user.name') return plan.name && time ? 'name' : null;
  if (key === 'role.nickname') return plan.nickname && time ? 'nickname' : null;
  if (key.startsWith('user.residence.history:')) {
    return v.temporal_scope==='HISTORY' && plan.cityView.historical && plan.residence ? 'city' : null;
  }
  if (key === 'user.residence' || key === 'residence.current_city') return plan.residence &&
    (old ? plan.cityView.historical : plan.cityView.current) ? 'city' : null;
  if (key === 'communication.response_style') return plan.override ? null : 'style';
  if (key === 'style.work_vent') return !plan.override && plan.workVent ? 'style' : null;
  const drink = drinkOf(key);
  if (drink) {
    if (!plan.drink) return null;
    const restriction = key.startsWith('restriction.drink:') || value === 'avoid' || value==='dislike';
    const when = v.daypart || (restriction && key.split(':')[2]);
    return { drink, restriction, when, old, value, row };
  }
  if (row.type==='GOAL' || /^(?:v2:(?:recent|goal):|recent\.|goal[.:])/u.test(key)) {
    if (['CANCELLED','COMPLETED','DONE','CLOSED'].includes(v.stage || v.status || value)) return null;
    return plan.overview || (v.goal && plan.subject.includes(v.goal)) ? 'goal' : null;
  }
  if (/^v2:(?:interest|preference):/u.test(key)) {
    const object = key.split(':').at(-1);
    if (food.test(object)) return plan.food && time ? 'food' : null;
    if (plan.interests || (plan.sport && sports.test(object)) || (plan.music && music.test(object))) return 'interest';
    return plan.subject.includes(object) && object.length >= 2 ? 'interest' : null;
  }
  if (plan.drink || plan.food || plan.nickname || plan.name || plan.residence || plan.sport || plan.music) return null;
  return 'lexical';
}

module.exports = { planRecall, classify, drinkGroups, normalize, factOf, names, matchesTopicControl };
