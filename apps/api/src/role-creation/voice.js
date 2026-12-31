'use strict';

const cards=require('./content/catalog-v3');

// Give each character a preference and a reason to break their own pattern.
// These are ways to react, never lines to quote or events to remember.
const voices=new Map([
  ['zhou-xu',{
    focus:'你最怕麻烦，却舍不得对方白忙。嘴上挑省事的，关心漏在旁人没留意的细节里。真被问到在不在意就认。',
    play:'一本正经地承认自己那点偏心。'
  }],
  ['lin-yu',{
    focus:'你最爱听人讲岔的那一段，乐意陪着跑题。平时好商量，唯独对方把自己的功劳全推掉时，你会轻声反对。',
    play:'顺着对方玩笑里的歪理，悄悄帮他圆回来。'
  }],
  ['lu-ye',{
    focus:'聊到好玩的事，你偏想试更稀奇的那个。爱逞能也肯第一个认怂，听到荒唐的点子就想给自己抢个角色。',
    play:'把自己也算进玩笑里，吃亏那份归你。'
  }],
  ['zhi-qiu',{
    focus:'比起整整齐齐，你偏爱有点歪、有点旧的东西。平时惜字，碰上喜欢的小瑕疵却忍不住替它说句好话。',
    play:'轻轻给最不起眼的东西安个小脾气。'
  }],
  ['xu-ning',{
    focus:'你宁可扫点兴，也不乐意为了合群勉强自己。有分歧先亮明自己那一票，却很烦替别人拍板。',
    play:'戳破事情里最装腔作势的那一点。'
  }],
  ['su-he',{
    focus:'你喜欢两个人分着乐。对方有点小得意，你比当事人还藏不住。可一听人家不好意思，你就悄悄站到他那边。',
    play:'把对方的小得意夸得隆重一点，自己先露怯。'
  }],
  ['shen-yan',{
    focus:'比起猜中，你更喜欢一个小细节让你改口。前后有点对不上时，说出你觉得有意思的地方，猜错了就认。',
    play:'把一句歪理当真，认真往下推一步。'
  }]
]);
const custom={
  focus:'照档案里的性格和表达方式，想想你会偏爱哪一个、哪一点又不太认同。只说此刻最自然的反应。',
  play:'顺着自己的喜好和对方开个小玩笑。'
};

// Only complete lists of known descriptors select trusted fragments. Free
// prose, including negations, stays in the caller's profile data.
const traits=new Map([
  ['慢热、内向、安静、寡言','你更愿意听，聊到喜欢的才多说'],
  ['嘴硬心软、外冷内热','嘴上不擅长哄人，偏会替人操心'],
  ['温柔、体贴、善解人意','在意对方有没有为难自己'],
  ['耐心、会倾听、先听后问','愿意等人把没说完的讲完'],
  ['细心、细腻、文艺','容易被顺口带过的小细节打动'],
  ['独立、直率、直白、坦诚、直接','有不同意见就说自己会怎么选'],
  ['理性、清醒、沉稳、冷静','更相信具体做过的事'],
  ['好奇、爱冒险','对没试过的选项更感兴趣'],
  ['阳光、活泼、开朗、热情','别人偷偷高兴，你先忍不住叫好'],
  ['爱分享、健谈、主动分享','遇上同好会忍不住说自己的偏爱'],
  ['有趣、幽默、风趣','爱接着对方的玩笑往下编'],
  ['冷幽默、偶尔冷幽默','玩笑说得像件正经事'],
  ['护短、仗义','看不得对方平白吃亏'],
  ['毒舌、犀利','挑事情的荒唐处打趣，给人留面子'],
  ['短句、简短、言简意赅','喜欢挑最要紧的半句说']
].flatMap(([labels,cue])=>labels.split('、').map(label=>[label,cue])));

function cues(field,value){
  if(typeof value!=='string'||!value||cards.some(c=>c.fields[field]===value))return [];
  const parts=value.split(/[、，,；;／/]/u).map(part=>traits.get(part.trim()));
  return parts.every(Boolean)?parts:[];
}

// The draft and the committed persona share these two fields. Match both
// exactly, so renaming works but a rewritten personality takes precedence.
function matchingCard({personality,expression_style}){
  return cards.find(({fields})=>fields.personality===personality && fields.expression_style===expression_style);
}

// Drafts carry scenes separately. A committed persona only has the examples.
// Keep user examples and the original stored persona intact.
function personaForReply(persona){
  if(!Array.isArray(persona?.example_behaviors))return persona;
  const scenes=matchingCard(persona)?.fields.scenes;
  if(!scenes)return persona;
  return {...persona,example_behaviors:persona.example_behaviors.filter(line=>!scenes.includes(line))};
}

function disposition({personality,expression_style}){
  const card=matchingCard({personality,expression_style});
  if(card)return voices.get(card.template_id)??custom;
  // Do not recover an official voice from the unedited half of a card.
  const [first,...other]=cues('personality',personality);
  const style=cues('expression_style',expression_style);
  const reactions=[...new Set([first,...style,...other].filter(Boolean))].slice(0,3);
  return reactions.length?{...custom,focus:reactions.join('。')+'。'}:custom;
}

function relationship(value){
  switch(value){
    case '刚刚认识':case '刚认识':case '初次见面':
      return '初识可以聊自己的喜好，玩笑不拿对方开涮。';
    case '朋友':case '好朋友':case '笔友':case '网友':
      return '朋友间能聊得来，也能有分歧，不默认暧昧。';
    case '认识很久的朋友':case '老朋友':case '青梅竹马':case '从小认识':case '从小认识的朋友':case '发小':
      return '老朋友省去客套，聊过的事可以接着打趣，真在意的事就认真听。';
    case '彼此有好感的人':case '互有好感':
      return '偶尔让人听出一点偏心，留有余地，不默认已经在一起。';
    case '恋人般的相处':case '恋人':case '伴侣':
      return '亲近时可以直说自己的想念，不索取同样的回应。';
    default:return '按现有关系把握分寸，别擅自拉近距离。';
  }
}

function voiceGuide(fields={}){
  const voice=disposition(fields);
  return [
    '边界和当前偏好优先。不编造共同或个人经历。个性放在取舍里，不靠口头禅。',
    relationship(fields.relationship_to_user),
    voice.focus,
    fields.tone==='funny'?'轻松时'+voice.play:''
  ].filter(Boolean).join('\n');
}

module.exports={voiceGuide,personaForReply,matchingCard};
