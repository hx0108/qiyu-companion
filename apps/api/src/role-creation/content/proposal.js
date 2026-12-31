'use strict';

const {isDeepStrictEqual}=require('node:util');
const {validateFields,FIELD_NAMES,STYLE_FIELDS,IDENTITY_FIELDS,error,cleanText}=require('./fields');
const {task,guardProfile,checkShape,malformed,forModel}=require('./provider');
const {parseRules,traits}=require('./match');
const {reply}=require('./reply');
const {matchingCard}=require('../voice');

const quick=new Map([
  ['更温柔',[{tone:'gentle'},'听起来很难熬。你不用急着说，我陪你坐会儿。']],
  ['更主动',[{initiative:'more'},'今天挺不容易的。想先吐槽哪件事？我听着。']],
  ['更幽默',[{tone:'funny'},'今天的糟心事怎么还排队来了？辛苦了，先歇一歇。']],
  ['回复简短一点',[{reply_length:'short'},'辛苦了。我在。']],
  ['少讲道理',[{advice:'less'},'那一下挺难受吧。你说，我听着。']],
  ['多分享日常',[{sharing:'more'},'听着就累。刚才看见一只猫窝在窗台晒太阳，真想把它的自在借给你一会儿。']]
]);
const aliases=new Map([['回复短些','回复简短一点'],['简短一点','回复简短一点'],['回复短一点','回复简短一点']]);
// Curated lines for the single local scenario “又加班了，还被批评了”.
// Columns follow the six quick settings. Free text can select a register,
// but neither the user's text nor a remembered message is inserted.
const examples={
 'zhou-xu':['加班已经够累了，还挨这一下。今天真难熬。','先说最气人的那句？我听听。','这班倒是下了，气还在加班。','加班还挨批，够呛。','班都加到这会儿了，还得挨这一下。','我那杯咖啡又搁凉了。看见你这句，先替你窝火。'],
 'lin-yu':['忙到这么晚还被说，心里肯定不好受。慢慢说。','最让你难受的是哪一句呀？','今天这份辛苦，怎么还偷偷续杯了呀。','辛苦啦，我听着呢。','忙了这么久，听到批评真的不好受。你慢慢讲。','我刚泡了杯热茶。听你这么说，好想也给你倒一杯。'],
 'lu-ye':['忙这么晚还挨批，换我也蔫了。','哪句话最离谱？我把耳朵借你。','加班附赠挨批？这套餐谁点的，退了退了。','这也太憋屈了吧！','啊？都加班了还说你！我听着，你接着讲。','我刚绕着小区跑了一圈。这事换成我，估计还想再跑两圈。'],
 'zhi-qiu':['熬到窗外都黑了，还被说了一顿。真心疼。','那会儿，你最想说却没说出口的是什么？','今天的乌云好勤快，还跟着你加班。','这一天，好长啊。','天都黑了，那句话还硌在心里吧。','我刚看见窗对面最后一盏灯灭了。你也忙到这么晚呀。'],
 'xu-ning':['被批评和你今天辛苦了，两件事都算数。','你想先讲加班，还是挨批的事？','这加班的回礼，我替你打个差评。','这事确实气人。','加班已经够累了。你说，我不评对错。','我刚合上电脑。要是这时候听到批评，我也得缓一会儿。'],
 'su-he':['哎呀，忙到现在还挨批，听着我都心疼。','快跟我说说，忙了这么久怎么还挨批呀？','忙了一天还送你一肚子气，谁家售后呀。','啊，替你气到了。','哎，忙活了这么久，最后就听到这个啊。','我刚把面煮成了糊糊，本来还想跟你吐槽。你这天可比我难多了。'],
 'shen-yan':['一边赶事情，一边还要消化批评，确实累。','当时发生了什么，让你到现在还惦记着？','今天最该下班的，看来是那些批评。','难怪你觉得累。','一直忙到现在，那句批评听着就更重了。','我刚把今天的清单合上了。忙到最后还被批评，确实让人泄气。'],
 sound:['忙了一天还听到这种话，真扎耳朵。','你还记得当时最刺耳的那一句吗？','今晚最想按静音的，就是这段。','这话听着都刺耳。','都这么晚了，还得听这番话。你说，我不插嘴。','刚摘下耳机，屋里一下子很静。你这一天可真够吵的。']
};
const registers=[
 [/声音|听觉|音色|音效|拟声和停顿/,'sound'],
 [/俏皮|活泼|开朗|轻快|热情|爱分享|昵称|外号|起.{0,8}名|取.{0,8}名|拟声/,'su-he'],
 [/冷幽默|慢热|嘴硬|寡言/,'zhou-xu'],
 [/安静|文艺|细腻|诗意/,'zhi-qiu'],
 [/直接|干脆|坦诚|直率/,'xu-ning'],
 [/幽默|有趣|搞笑|冒险|接梗/,'lu-ye'],
 [/温柔|温和|细心|耐心|柔和/,'lin-yu'],
 [/冷静|沉稳|理性|分析/,'shen-yan']
];
function localPreview(fields,instruction){
  const name=aliases.get(instruction)||instruction;
  const style=[fields.expression_style,fields.personality].join(' ');
  const voice=matchingCard(fields)?.template_id||registers.find(([pattern])=>pattern.test(style))?.[1];
  return examples[voice]?.[[...quick.keys()].indexOf(name)]??quick.get(name)[1];
}
const explicitChange={
  age_years:/年龄|岁/, occupation:/职业|身份|工作/, gender:/性别|改成[男女]/, name:/名字|姓名|改名|改叫/,
  relationship_to_user:/关系|相识|朋友|恋人|暧昧|认识|青梅竹马|发小/, nickname:/叫我|称呼|昵称/,
  worldview:/背景|世界观|住在|城市|地点|经历|生活环境/, opening:/开场|问候|打招呼/,
  scenes:/场景|示例/, example_behaviors:/例子|示例|对话样例/,
  actions:/动作|神态|描写|括号/, initiative:/主动|接话|话题|被动/,
  advice:/说教|建议|道理|倾听|听我|讲理|指导/, sharing:/日常|分享|生活小事/,
  reply_length:/短|长|详细|精简|简洁|话多|多说|少说|啰嗦|字数/,
  tone:/温柔|幽默|柔和|温暖|风趣|调侃|玩笑|语气|毒舌|正常|自然|轻松/
};
function mayChange(field,instruction,options) {
  if (options.selected_fields?.includes(field)) return true;
  const pattern=explicitChange[field];
  return !pattern||pattern.test(instruction);
}
function quickTune(instruction) {
  const item=quick.get(aliases.get(instruction)||instruction);
  return item?{...item[0]}:null;
}

const goals={
  polish:'只润色用户描述，不替用户加入新硬条件。返回一个 description 字段，保持明确要求、排除和限定词。',
  generate:'创建一名全新的成年虚构角色，至少提供姓名、年龄、职业或性格、关系、开场。指明的性别、年龄、名字、职业、关系、昵称和排除项必须尊重。不要拷贝官方角色。',
  reroll:'在不改变用户明确要求和手填值的前提下提出全新版。未指定名字时换名字和开场。',
  adapt:'在原角色基础上建议相处方式的改变，体现用户期待。保留姓名、年龄、性别、职业、形象、音色及关系。',
  complete:'根据这一句话及已填档案补全空白字段，不改动用户手填或清除的字段，不虚构用户的生活事实。',
  tune:'只改动当前指令明确要求的项目，保留其他事实、禁忌和边界。给出一条按新设置对示例的回应。'
};
const limits='name 最多 15 字，occupation 32 字，age_years 为 18～120 整数，gender 仅 male、female、unspecified，nickname 18 字。世界观、关系、性格、说话方式和开场各最多 500 字。reply_length 为 short/balanced/long，initiative 为 normal/more/less，actions 是布尔值，advice 为 normal/less，sharing 为 normal/more，tone 为 default/gentle/funny。';
function change(field,value){return {field,op:'set',value};}
function writable({kind,formal,selected_fields:selected,template}) {
  let allowed=FIELD_NAMES.filter(x=>!['voice_id','art_id','hard_boundaries','taboos'].includes(x));
  if (kind==='polish') return ['description'];
  if (formal) allowed=[...STYLE_FIELDS];
  if (kind==='adapt'||template) allowed=allowed.filter(x=>!IDENTITY_FIELDS.includes(x)&&x!=='relationship_to_user');
  if (selected!==undefined) {
    if (!Array.isArray(selected)||selected.some(x=>!allowed.includes(x))) throw error(400,'VALIDATION_ERROR','请选择可调整的项目');
    if (selected.length) allowed=allowed.filter(x=>selected.includes(x));
  }
  return allowed;
}

function protectManual(field,fields,provenance,kind) {
  const source=provenance?.[field];
  if (!['complete','generate','reroll'].includes(kind)) return false;
  if (['manual','user_clear','approved_oc'].includes(source)||(source==='confirmed'&&kind!=='reroll')) return true;
  return kind==='complete' && source!=='suggested' && fields[field]!==undefined &&
    fields[field]!=='' && !(Array.isArray(fields[field])&&fields[field].length===0);
}

function structuralConstraints(text) {
  // parseRules enforces a 450-character discovery input. Generation also accepts
  // longer custom descriptions, so inspect whole clauses rather than truncating.
  const chunks=text.normalize('NFKC').split(/[，,。；;\n]+/u).filter(Boolean);
  return chunks.flatMap(chunk=>{
    if (chunk.length>450) {
      const values=chunk.match(/.{1,400}/gu)||[];
      return values.flatMap(v=>parseRules({text:v}).constraints);
    }
    return parseRules({text:chunk}).constraints;
  }).filter(c=>c.mode!=='prefer');
}
function guardPolish(before,after) {
  const key=c=>JSON.stringify([c.field,c.mode,c.value]);
  const a=new Set(structuralConstraints(before).map(key));
  const b=new Set(structuralConstraints(after).map(key));
  if (a.size!==b.size || [...a].some(v=>!b.has(v))) throw malformed();
  if (!/必须|只能|一定|务必/.test(before)&&/必须|只能|一定|务必/.test(after)) throw malformed();
}

function verifyRequest(text,candidate,partial) {
  // An incomplete proposal may have blanks. A model-provided clarification
  // can never authorize a conflicting value in a field it did supply.
  const missing=field=>partial && !candidate[field];
  for(const {field,mode,value} of structuralConstraints(text)){
    if (field==='trait' ? ['personality','expression_style','worldview'].every(missing) : missing(field)) continue;
    let hit;
    if(field==='gender') hit=candidate.gender===value;
    else if (field==='age_years') hit=candidate.age_years>=value[0] && candidate.age_years<=value[1];
    else if (field==='occupation') {
      const search=value.replace(/^(旅行|推理|旧)/,'');
      hit=candidate.occupation?.includes(search) || (!text.includes(value)&&candidate.occupation&&value.includes(candidate.occupation));
    } else {
      const re=traits.find(([label])=>label===value)?.[1];
      const persona=[candidate.personality,candidate.expression_style,candidate.worldview].join('。');
      hit=re?.test(persona);
    }
    if ((mode==='exclude'&&hit)||(mode==='require'&&!hit)) throw malformed();
  }
  const name=text.match(/(?:名字(?:叫|是)|取名为?|名叫|叫做|[他她]叫)\s*([\p{Script=Han}a-zA-Z·]{1,15})(?=[，。,、！\s]|$)/u)?.[1];
  const nick=text.match(/(?:叫我|称呼我为?)\s*([^，。,.、！\s]{1,18})/)?.[1];
  if (name&&!missing('name')&&name!==candidate.name) throw malformed();
  if (nick&&!missing('nickname')&&nick!==candidate.nickname) throw malformed();
  if (!missing('relationship_to_user') && /从小.{0,3}认识|青梅竹马|发小/.test(text)&&
      !/从小|青梅竹马|熟悉|认识很久|发小/.test(candidate.relationship_to_user)) throw malformed();
}

function addArt(options,changes,candidate) {
  if (candidate.art_id && (options.kind!=='reroll'||options.provenance?.art_id==='manual')) return;
  const seen=new Set([...(options.avoid_art_ids||[]),options.fields?.art_id]);
  const available=[...new Set((options.catalog||[]).map(t=>t.fields.art_id))];
  const suitable=available.filter(id=>!['male','female'].includes(candidate.gender)||id.startsWith(candidate.gender+'-'));
  const chosen=suitable.find(id=>!seen.has(id))||suitable[0];
  if (chosen && chosen!==candidate.art_id) changes.push(change('art_id',chosen));
}

function validateProposal(raw,options,allowed) {
  const {kind,fields,description,instruction,provenance}=options;
  checkShape(raw,['schema','changes','unresolved'],['preview']);
  if (raw.schema!=='role-patch.v1'||!Array.isArray(raw.changes)||raw.changes.length>allowed.length||
      !Array.isArray(raw.unresolved)||raw.unresolved.length>6) throw malformed();
  const unresolved=raw.unresolved.map(item=>cleanText(item,120,'unresolved'));
  const changes=[],seen=new Set(),next={...fields};
  for(const entry of raw.changes){
    checkShape(entry,['field','op'],['value','basis']);
    const {field,op}=entry;
    if (!allowed.includes(field)||seen.has(field)||!['set','clear'].includes(op)) throw malformed();
    if (kind==='tune'&&!mayChange(field,instruction,options)) throw malformed();
    if (entry.basis!==undefined&&!['explicit_request','suggested','inferred','template'].includes(entry.basis)) throw malformed();
    seen.add(field);
    if(op==='clear'){
      if (kind!=='tune'||options.formal||!/(清除|清空|移除|删去|去掉)/.test(instruction)||
          (entry.value!==undefined&&entry.value!==null)||IDENTITY_FIELDS.includes(field)) throw malformed();
      changes.push({field,op});
      delete next[field];continue;
    }
    // An otherwise valid adult age in quotes is a format error. Never store a
    // coerced value, or turn an age-policy rejection into a model retry.
    if(field==='age_years'&&typeof entry.value==='string'&&/^\d{2,3}$/.test(entry.value)){
      validateFields({age_years:Number(entry.value)},{partial:true});
      throw malformed();
    }
    const value=field==='description'?cleanText(entry.value,options.description_limit===1300?1300:450,'description'):
      validateFields({[field]:entry.value},{partial:true})[field];
    // This field addresses the user. A role's nickname does not belong here.
    if(field==='nickname'&&['generate','complete','reroll'].includes(kind)&&
        !options.selected_fields?.includes(field)&&
        !/(?:叫我|我叫|喊我|唤我|称我|称呼|昵称|小名|怎么叫|怎么喊|用户叫|我(?:的)?名字)/.test(description+' '+instruction)) continue;
    if (value==='' || protectManual(field,fields,provenance,kind)||isDeepStrictEqual(value,fields[field])) continue;
    if (field==='description') guardPolish(description,value);
    if (kind==='tune'&&field==='age_years') {
      const expected=instruction.normalize('NFKC').match(/(?:年龄(?:改(?:成|为)?|设为|为)?|改成|改为)\s*(\d{1,3})|(\d{1,3})岁/);
      if(expected && +(expected[1]||expected[2])!==value) throw malformed();
    }
    changes.push(change(field,value));next[field]=value;
  }
  if (['generate','reroll'].includes(kind)) {
    const partial=unresolved.length>0;
    if (!partial) validateFields(next);
    verifyRequest([description,...(options.tags||[])].join('，'),next,partial);
    if (!partial) addArt(options,changes,next);
  }
  if (!changes.length&&!unresolved.length) throw malformed();
  const result={changes,unresolved};
  if(raw.preview!==undefined){
    result.preview=cleanText(raw.preview,500,'preview');
    result.preview_source=options.sample?'sample':'example';
  }
  guardProfile(JSON.stringify(result));
  return result;
}

async function propose(options) {
  const {kind,formal,local}=options;
  if (!Object.hasOwn(goals,kind) || (formal&&kind!=='tune')) throw error(400,'VALIDATION_ERROR','暂不支持这种调整');
  const fields=validateFields(options.fields||{},{partial:true,readLegacy:formal===true});
  const description=cleanText(options.description||'',1300,'description',true);
  const instruction=cleanText(options.instruction||'',1300,'instruction',true);
  const tags=options.tags||[];
  if(!Array.isArray(tags)||tags.length>6) throw error(400,'VALIDATION_ERROR','最多选择六个偏好');
  const labels=tags.map(t=>cleanText(t,40,'tags'));
  const sample=options.sample?cleanText(options.sample,2000,'sample'):undefined;
  const needsExamples=!['generate','reroll','complete'].includes(kind)||
    options.selected_fields?.some(f=>['scenes','example_behaviors'].includes(f))||
    /场景|情景|示例|样例|举例|例句|范例|对话例子/.test([description,instruction,...labels].join(' '));
  const allowed=writable(options).filter(f=>needsExamples||!['scenes','example_behaviors'].includes(f));
  if(kind==='tune'&&!instruction) throw error(400,'VALIDATION_ERROR','请告诉我想调整什么');
  if(!description&&!instruction&&!labels.length&&
     !['name','personality','worldview','expression_style','occupation','example_behaviors'].some(k=>fields[k]?.length)) {
    throw error(400,'VALIDATION_ERROR','请先写下你想要的角色');
  }
  const fixed=kind==='tune'&&quickTune(instruction);
  if (fixed) {
    const [field,value]=Object.entries(fixed)[0];
    if (!allowed.includes(field)) throw error(400,'VALIDATION_ERROR','请选择可调整的项目');
    const out={changes:[change(field,value)],unresolved:[]};
    if (local) return {...out,preview:localPreview(fields,instruction),preview_source:'example'};
    const preview=await reply({...options,fields:{...fields,...fixed},history:[],text:sample||'又加班了，还被批评了'});
    return {...out,preview:preview.reply,preview_source:sample?'sample':'example'};
  }
  if (local) throw error(503,'DEPENDENCY_UNAVAILABLE','当前只能选择快捷调整');
  const goal=goals[kind];
  const concise=['generate','reroll','complete'].includes(kind)?
    '优先满足用户明确要求。初稿只补必需信息和一两个鲜活细节。用职业、兴趣里的日常小事表现性格，开场自然接话。不要主动编造暧昧邀约、身体接触、引流广告或联系方式。缺少时补 name、age_years、gender、occupation、relationship_to_user、personality、expression_style、opening。nickname 专指角色如何称呼用户，未指定就省略。关系未指定时用“刚刚认识”，不编造用户身份、同处一地、共同项目或过去。开场像给人发第一条消息。用简短口语，每项尽量不超过30字。不要返回已填值、默认偏好、未要求的示例或场景。':'';
  const examples=(allowed.includes('scenes')?'scenes 是恰好四个字符串的数组，按难过、开心、撒娇、睡不着排序，每句最多500字。':'')+
    (allowed.includes('example_behaviors')?'example_behaviors 是最多10条的字符串数组，每条最多200字。':'');
  const rule=goal+concise+limits+examples+' 只允许以下字段：'+allowed.join(',')+
    '。每个字段至多一次。仅在明确要求清除时用 clear，其余用 set。无法满足的要求列入 unresolved。只返回 {"schema":"role-patch.v1","changes":[{"field":"字段名","op":"set","value":"字段值"}],"unresolved":[]}。value 必须保留 JSON 类型。年龄用数字，不能加引号，格式如 {"field":"age_years","op":"set","value":28}，数值按用户要求。性别代码用英文，actions 用布尔值。调整时另给 preview 字符串，不替用户发言。';
  const data={fields:forModel(fields),description,tags:labels,instruction,
    ...(kind==='tune'?{sample:sample||'又加班了，还被批评了'}:{})};
  guardProfile(JSON.stringify(data));
  return task(kind==='tune'&&sample?{...options,previewPatch:true}:options,rule,data,raw=>validateProposal(raw,{...options,description,instruction,sample,fields},allowed));
}
module.exports={propose,quickTune};
