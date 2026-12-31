'use strict';
const {cleanText,error} = require('./fields');

// Facts are located in approved text, not inferred from a portrait, name or occupation.
// A synonym can trigger retrieval, but the displayed label names the fact actually found.
const traits = [
  ['慢热', /高冷|慢热|话不多|寡言|外冷|清冷/, 'personality', /慢热/],
  ['嘴硬心软', /嘴硬|傲娇|外冷内热|反差/, 'personality', /嘴硬心软/],
  ['温柔', /温柔|温暖|治愈|柔软|体贴|内热/, 'expression_style', /柔和|轻声/],
  ['成熟稳重', /成熟|稳重|沉稳|可靠|靠谱|有分寸/, 'personality', /沉稳|清醒/],
  ['耐心倾听', /倾听|听我|听人|聆听|耐心|善解人意|听你说/, 'personality', /耐心|会倾听/],
  ['阳光', /阳光|开朗|活泼|元气|乐观|外向/, 'personality', /阳光|热情/],
  ['幽默', /幽默|有趣|搞笑|玩笑|逗我|风趣/, 'personality', /幽默|有趣/],
  ['主动分享', /主动|分享|健谈|话多|热情|话题/, 'expression_style', /分享/],
  ['理性', /理性|冷静|分析|逻辑|清醒/, 'personality', /理性|清醒/],
  ['安静', /安静|文艺|内向|安稳/, 'personality', /安静/],
  ['细心', /细心|细腻|细致/, 'personality', /细心|细腻/],
  ['坦诚', /坦诚|独立(?!书店|插画|咖啡|设计|音乐)|直率|直白|直接/, 'personality', /坦诚/],
  ['爱读书', /读书|阅读|看书|书籍|书香|书店|文学/, 'worldview', /喜欢.*读书/],
  ['爱摄影', /摄影|拍照|拍风景/, 'bio', /爱拍/],
  ['爱旅行', /旅行|旅游|远行/, 'bio', /爱旅行/],
  ['爱画画', /插画|绘画|画画|美术/, 'bio', /喜欢.*画/],
  ['养猫', /猫咪|养猫|猫奴|爱猫|喜欢猫/, 'worldview', /养了.*猫/],
  ['经营咖啡店', /咖啡店/, 'worldview', /开咖啡店/],
  ['喜欢咖啡', /咖啡(?!店)/, 'worldview', /喜欢.*咖啡/],
  ['爱爬山', /爬山|登山|徒步/, 'bio', /爬山|徒步/],
  ['护短', /护短/, 'personality', /护短/],
  ['毒舌', /毒舌/, 'personality', /毒舌/],
  ['喜欢电影', /电影|看剧/, 'bio', /喜欢.*电影/],
  ['爱音乐', /听歌|音乐/, 'bio', /爱音乐|喜欢.*听歌/]
];

const occupations = [
  ['建筑设计师',/建筑设计师|建筑师/], ['旧书店店主',/书店(?:店主|老板)|(?:开|经营|打理)(?:着|了)?(?:一家)?(?:独立|旧|小)?书店/],
  ['旅行摄影师',/摄影师/], ['插画师',/插画师/], ['纪录片导演',/导演/],
  ['咖啡店主',/咖啡店(?:店主|主|老板)|(?:开|经营|打理)(?:着|了)?(?:一家)?咖啡店/],
  ['推理小说家',/小说家|作家/], ['花店店主',/花店(?:店主|老板)|(?:开|经营|打理)(?:着|了)?(?:一家)?(?:小)?花店/]
];
const otherJobs=/植物学家|天文学家|生物学家|物理学家|科学家|宇航员|航天员|考古学家|研究员|大提琴手|钢琴老师|图书管理员|游戏开发者|产品经理|漫画家|调香师|服装师|小说编辑|游戏主播|配音演员|宠物医生|兽医|中学老师|大学教授|图书编辑|心理咨询师|花艺师|医生|教师|老师|教授|护士|律师|程序员|工程师|音乐人|钢琴家|画家|厨师|歌手|记者|调酒师|诗人|设计师/;
const negative=/不能|不要|不想要?|不太|不喜欢|不希望|不需要|不是|不爱|不接受|不那么|不够|(?<!特|性|区|分)别(?:太|那么)?|拒绝|排除|讨厌|不(?=高冷|主动|热情|幽默|成熟|温柔|安静)/;
function ageDigits(age) {
  const digits='零一二三四五六七八九';
  const value=d=>d?digits.indexOf(d):0;
  const m=/^(一百)?(?:([一二三四五六七八九])?十)?([一二三四五六七八九])?$/.exec(age);
  if (!m) return age;
  return String((m[1]?100:0)+(age.includes('十')?(value(m[2])||1)*10:0)+value(m[3]));
}
function normalize(input) {
  return input.normalize('NFKC').replace(/\s+/g,'')
    .replace(/[一二三四五六七八九十百]+(?=岁)/g,ageDigits)
    .replace(/男女(?:都可以|都行|不限)|不限性别|不[限分]男女/g,'')
    .replace(/(?:我是|本人是?|我今年)(?:一[个位名])?\d{1,3}岁的?[^,。;!?]*?(?=[,。;!?]|想找|想认识|希望|$)/g,'')
    .replace(/(?:我是|本人是?|我今年)(?:一[个位名])?(?:\d+岁)?(?:男生|女生|男孩|女孩|男性|女性|男|女)?/g,'');
}
function ageRange(phrase) {
  let m=phrase.match(/(\d{1,3})岁?(?:到|至|[-~])(\d{1,3})岁/);
  if (m) return [+m[1],+m[2]];
  m=phrase.match(/(\d{1,3})(多)?岁(以上|以下|以内|左右)?/);
  if (!m) return null;
  const v=+m[1];
  if (m[2]) return [v,v+9];
  if (m[3]==='以上'||/至少|不小于|不低于/.test(phrase)) return [v,120];
  if (m[3]==='以下'||m[3]==='以内'||/至多|不大于|不超过/.test(phrase)) return [18,v];
  if (/大于|超过/.test(phrase)) return [v+1,120];
  if (/小于|不到/.test(phrase)) return [18,v-1];
  return m[3]==='左右'?[Math.max(18,v-2),Math.min(120,v+2)]:[v,v];
}

function parseRules({text='',tags=[]}={}) {
  text=cleanText(text,450,'text',true);
  if (!Array.isArray(tags)||tags.length>6) throw error(400,'VALIDATION_ERROR','最多选择六个偏好');
  const conditions=new Map(), clarify=new Set();
  let unknown=false;
  function add(field,value,mode,strong=false) {
    const key=field+':'+JSON.stringify(value);
    const prior=conditions.get(key);
    if (prior && (prior.mode==='exclude')!==(mode==='exclude')) {
      clarify.add('同一条件同时要求和排除，请确认后再试');
    }
    if (!prior||mode==='require'||(prior.mode==='prefer'&&strong)) conditions.set(key,{field,value,mode,strong});
  }
  function clause(phrase,excluded,fromTag) {
    if (!phrase) return;
    const hard=/必须|一定|只能|只要|务必|非得/.test(phrase), strong=fromTag||/特别|更喜欢|很喜欢|尤其|优先/.test(phrase);
    const mode=excluded?'exclude':'require';
    let known=false,uncovered=phrase;
    for (const [word,gender] of [['男','male'],['女','female']]) {
      if (phrase.includes(word)) {
        add('gender',gender,mode);
        uncovered=uncovered.replace(/[男女](?:孩子|孩|生|人|性)?/g,'');
        known=true;
      }
    }
    const age=ageRange(phrase);
    if (age) {
      if (!excluded && (age[0]<18||age[1]>120||age[0]>age[1])) clarify.add('角色年龄需在 18～120 岁之间，请检查范围');
      add('age_years',age,mode);
      uncovered=uncovered.replace(/\d{1,3}岁?(?:[-~至到]\d{1,3})?(?:多)?岁?(?:以上|以下|以内|左右)?/g,'');
      known=true;
    }
    let hasJob=false;
    for (const [name,re] of occupations) if (re.test(phrase)) {
      add('occupation',name,mode);
      uncovered=uncovered.replace(name,'').replace(re,'');
      known=hasJob=true;
    }
    if (!hasJob) {
      const job=phrase.match(otherJobs)?.[0];
      if (job) { add('occupation',job,mode);known=true;uncovered=uncovered.replace(job,''); }
      else if (/师|学家|专家|工作者|经纪人|运动员/.test(phrase)) {
        unknown=true;
        clarify.add('这个职业还没有可核实的匹配，可以换个说法或直接创建');
      }
    }
    for (const [label,re] of traits) if (re.test(phrase)) {
      add('trait',label,excluded||hard?mode:'prefer',strong);
      uncovered=uncovered.replace(new RegExp(re.source,'g'),'');
      known=true;
    }
    // A recognised adjective must not hide an explicit but unverified requirement.
    const residue=uncovered.replace(negative,'')
      .replace(/必须|一定|只能|只要|务必|非得|同时|至少|大于|小于|不小于|不大于|年龄|左右|希望|一个|一位|一名|想要|认识|[的是和及或着又太很能会有找在]/g,'');
    if ((hard||excluded)&&residue.length) {
      unknown=true;
      clarify.add('部分必要或排除条件没有明确含义，请再描述一下');
    } else if (!known) {
      unknown=true;
      if (hard||excluded) clarify.add('部分必要或排除条件没有明确含义，请再描述一下');
    }
  }
  const parts=[text,...tags.map(t=>cleanText(t,40,'tags'))];
  parts.forEach((raw,i)=>{
    let continuing=false;
    for(const part of normalize(raw).split(/([、,。！？；;！!?]|但是?|而是|(?<!不)(?:希望|想要|想找|想认识)|最好)/)){
      if (!part||part==='、') continue;
      if (/^(,|。|！|？|；|;|!|\?|但是?|而是|希望|想要|想找|想认识)$/.test(part)) {continuing=false;continue;}
      if (part==='最好') { continuing=false;continue; }
      const at=part.search(negative);
      if(at>=0) {
        clause(part.slice(0,at),continuing,i>0);
        clause(part.slice(at),true,i>0);
        continuing=true;
      } else clause(part,continuing,i>0);
    }
  });
  const constraints=[...conditions.values()];
  const required=field=>constraints.filter(c=>c.field===field&&c.mode==='require');
  if(required('gender').length>1)clarify.add('请确认希望的性别，或选择不限');
  if(required('occupation').length>1)clarify.add('请确认希望的主要职业');
  const ranges=required('age_years');
  if (ranges.length>1 && Math.max(...ranges.map(c=>c.value[0]))>Math.min(...ranges.map(c=>c.value[1]))) clarify.add('请确认角色的年龄范围');
  return {constraints,clarify:[...clarify],needs_model:unknown};
}

function fact(card,condition) {
  const {field,value}=condition;
  if (field==='gender') return card.fields.gender===value ? {field,label:value==='male'?'男生':'女生'} : null;
  if (field==='age_years') return card.fields.age_years>=value[0]&&card.fields.age_years<=value[1] ? {field,label:card.fields.age_years+'岁'} : null;
  if (field==='occupation') return card.fields.occupation===value?{field,label:value}:null;
  const rule=traits.find(([key])=>key===value);
  if (!rule) return null;
  const [label,,source,pattern]=rule;
  return pattern.test(source==='bio'?card.bio:card.fields[source])?{field:source,label}:null;
}

function rank(catalog,intent) {
  const {constraints,clarify}=intent;
  const candidates=[];
  if (clarify.length===0) for (const card of catalog) {
    const evidence=[],fits=[],gaps=[];
    let rejected=false, strong=0, regular=0;
    for(const c of constraints){
      const hit=fact(card,c);
      if (c.mode==='exclude') {
        if(hit) rejected=true;
        continue;
      }
      if (!hit) {
        if (c.mode==='require') rejected=true;
        else gaps.push(c.value);
        continue;
      }
      if(c.field==='gender') continue;
      fits.push(hit.label);
      evidence.push({...hit,id:[card.template_id,card.revision,hit.field].join(':')});
      if(c.strong) strong++; else regular++;
    }
    if(!rejected&&fits.length) candidates.push({
      strong,regular,template_ref:{template_id:card.template_id,revision:card.revision},fits,gaps,evidence
    });
  }
  candidates.sort((a,b)=>b.strong-a.strong||b.regular-a.regular||a.gaps.length-b.gaps.length);
  return {...intent,matches:candidates.slice(0,3).map(({strong,regular,...match})=>match)};
}

function match(input) {
  return rank(input.catalog,parseRules(input));
}
module.exports={match,parseRules,rank,traits};
