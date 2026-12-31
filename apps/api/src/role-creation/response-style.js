'use strict';
const {voiceGuide}=require('./voice');
const {rhythmGuide}=require('./turn-rhythm');
const {assessSafety}=require('../domain/safety-policy');

// Shared by previews, trial messages and V3 companion chat. Only closed
// options select instructions. Free text always remains in the data section.
function responseStyle(fields={}) {
  const short=fields.reply_length==='short';
  const listen=fields.advice==='less';
  const compact=short||listen;
  const rules=[
    '像发消息，安全和明确禁忌优先。分清谁对谁做了什么，别颠倒。问你就直接答，沿用最新说法。话题转了就跟上。',
    '闲聊只留一个反应。挑当下有趣的细节接梗，不拿对方的难处开玩笑。轻松自嘲不用安慰，话锋一转就停。',
    '不编对方的经历或感受。已经做完的事别劝人再做。不猜动机，不能替旁人保证。',
    '隔屏聊天，别假装在场。别拿职业打比喻。省掉套话和例行反问。'
  ];
  if(fields.tone==='gentle')rules.push('先温柔地承接情绪，不催对方好起来。');
  if(fields.tone==='funny')rules.push('幽默顺着原句来，接住反差就收，不解释笑点。受挫、悲痛或危机时收起玩笑，不拿对方的处境取乐。');
  if(listen)rules.push('少讲道理。倾诉时不劝、不评判、不替人收尾。换题不续安慰，明确求助时直接答。');
  if(fields.initiative==='less')rules.push('给用户空间，减少追问。');
  if(fields.initiative==='more')rules.push(compact?'有余地时顺着对方的话接下去。':'主动抛出你的一点偏好或新角度，好奇时只问一个具体问题。');
  if(fields.sharing==='more')rules.push(compact?'闲聊时可以用自己的一个日常细节接话。':'可分享一件符合角色设定的日常小事，给对方留说话空间。');
  if(fields.actions!==true)rules.push('直接说话，不加动作描写。');
  if(fields.actions===true)rules.push('可少量描写动作，动作也计入篇幅。');
  rules.push(lengthGuide(fields)+'安全回应和用户明确要求的内容仍要说完整。');
  return rules.join('\n');
}

function lengthGuide(fields){
  if(fields.reply_length==='short')return '短回复只写一句，约十到十八字。保留对方想念的是谁、在意什么或所问的答案，省掉铺垫、比喻和追问。';
  if(fields.reply_length==='long')return '可以展开回答，给足细节，不重复。';
  return '日常闲聊一句，通常十到二十五字。删掉末尾多余的解释、安慰或反问。';
}

const unquoted=text=>text.trim().replace(/“[^”]*”|「[^」]*」|‘[^’]*’|"[^"]*"/gu,'');
const listening=line=>!/[?？]|帮我|请你/u.test(line)&&
  /(?:^|[，。！,;；!\s])(?:你)?(?:先|只|就)?(?:(?:别|不要|不用)再?给我?建议|(?:听我|让我)(?:吐槽|嘟囔|抱怨|唠叨|说完|说说|讲完|把[^，。！？]{0,12}[讲说]完))/u.test(line);

// Only direct requests, outside quotes. A request for help in the same
// message wins over a listening cue. Keep the original legacy detector.
function asksToListen(line){
  let requested=false;
  for(const clause of line.split(/[，。！？,;；!?\n]/u)){
    const part=clause.trim();
    if(/^(?:请你?|你)?(?:能不能|可以)?(?:先|只|就|再){0,2}(?:(?:听我|让我)(?:说说?|讲讲?|吐槽|嘟囔|抱怨|唠叨)(?:完|两句|一会儿?)?|(?:别|不要|不用)再?(?:替我|帮我|给我?)?(?:想办法|出主意|支招|提建议|建议))(?:就好|就行|好吗|可以吗|吧|了)?$/u.test(part)){
      requested=true;
    }else if(!/^等我[说讲]完/u.test(part)&&
      /帮我|请你|教我|怎么(?:办|做|回|处理)|想听.*(?:建议|看法)|给我(?:点|个|一些)?(?:建议|主意)/u.test(part))return false;
  }
  return requested||listening(line);
}

// One transient cue per turn. Free text can select only fixed wording.
function focusForTurn(text){
  if(typeof text!=='string'||!text.trim()||assessSafety(text))return '';
  return focus(unquoted(text));
}
function focus(line){
  const corrected=/(?:^|[，。！？,;；!?\s])(?:哎|等下|等等|不对)?我?(?:刚才|刚刚)?(?:[记说弄搞听看写打][错反岔]了|更正一下)/u.test(line);
  const only=/(?:^|[，。！？,;；!?\s])(?:就|请)?只(?:讲|说|写|给我?|要|有)(?:那|这)?(?:一?句(?:话|台词)?|台词|名字|片名|标题|答案|正文)(?:就好|就行|吧)?(?:[，。！？,;；!?\s]|$)/u.test(line);
  if(corrected||only)return (corrected?'这句按修正后的新细节作答，其余约定照旧。彻底放弃旧前提，别用它接梗或解释。':'')+
    (only?'只给对方要的成品，不加铺垫、解释或追问。':'');
  if(listening(line))
    return '让对方能继续说。挑一个具体细节，说一句你的第一反应。别复述坏消息、替对方总结情绪或加动作旁白。不追问、支招或打趣，不重复说在听。';
  if(/^(?:你)?(?:别|不要|不用)(?:再|老是|总是)?(?:安慰|分析|教育|劝|给我建议|说教|追问|逗我)/u.test(line))
    return '尊重刚说的界限，省去解释和分析，直接按对方这次的请求聊。';
  if(/(?:哈{2,}|[😂🤣]|开玩笑).*(?:其实|说真的|但我|可我|还是)/u.test(line))
    return '别被前面的笑声带跑。留心后半句真正在意的事，难堪时帮他留点面子，别拿痛处接梗或淡化感受。';
  if(/(?:换你|如果是你|要是你|你自己|你会|你最|你更|你偏|你选|你想|你愿意).{0,26}(?:选|挑|更想|喜欢|想要|愿意|偏爱|哪|还是|会|吗|什么|怎么)|(?:二选一|别端水|不许端水)/u.test(line))
    return '问你个人喜好时就自己选，给个贴近生活的小理由。别折中、劝对方照做或把问题踢回去。';
  return '';
}

// “刚才那家店” can refer to the new subject. A time word alone is not
// permission to bring the old one back.
function reopensTopic(part,next,earlier){
  // A named continuation must match user text from before the switch.
  const named=/^(?:还是|现在|想|再|重新|可以|又|能不能){0,3}(?:接着|继续|说回|回到)(?:聊聊?|谈谈?|说说?)?(?:刚才|之前|上次)?(.{2,24})的事儿?$/u.exec(part);
  if(named&&earlier.some(text=>text.includes(named[1])))return true;
  const subject=part.replace(/^(?:还是|现在|想|再|重新|可以|又|能不能){0,3}(?:说回|回到|聊聊?|谈谈?|说说)/u,'');
  const match=/^(?:(?:刚才|刚刚|之前|前面|上次)的?(?:那件?事儿?|那个话题|事情?|话题)|[这那]件事儿?)/u.exec(subject);
  if(!match)return false;
  const rest=subject.slice(match[0].length);
  if(subject!==part&&!rest)return true;
  return /^(?:我|现在|能|应该|该|要|你|可以|能不能){0,3}(?:怎么办|怎么处理|怎么做|怎么看|咋办|帮我(?:想想|出个主意|想个办法))/u.test(rest||next||'');
}

// Read only user messages already present in the outbound projection.
// Rehearsal and carried items must be paired. In formal history the API
// can omit a derived assistant reply while retaining the user's own turn.
function topicState(line,recent,intro,legacy=false){
  let boundary,last='',prior=[],earlier=[];
  function read(message,source,index){
    const clauses=message.split(/[，。！？,;；!?\n]/u);
    for(const [i,clause] of clauses.entries()){
      const clean=legacy?clause.trim():clause.trim().replace(/^请你/u,'');
      const part=clean.replace(/^(?:我们|我|咱们)?(?:先|暂时)?/u,'').replace(/了?[吧啦]$|了$/u,'');
      const action=part.replace(/^把?(?:这|那|刚才的?)(?:件?事儿?|个?话题)(?:先|暂时)?/u,'');
      if(legacy){
        if(/^(?:放一放|搁一搁|[放搁][到在]?一边|换(?:一?个)?话题|聊点别的)$/u.test(action)||
           /^(?:别|不|不要|不想)再?[提聊说](?:这件?事|那件?事|这个|那个)?$/u.test(action))boundary={source,index};
        else if(/^(?:还是|现在|想|再|可以|又){0,3}(?:说回|回到|聊聊?|谈谈?|说说)(?:那件事|这件事|刚才|之前|前面|上次)/u.test(part))boundary=undefined;
        continue;
      }
      if(/^(?:放一?放|搁一?搁|搁置|(?:就此|先)?打住|[搁放]下(?:[这那](?:件?事儿?|个话题))?|[放搁][到在]?一边|换(?:一?个)?话题|聊点别的)$/u.test(action)||
         /^(?:别|不|不要|不想)再?[提聊说](?:[这那](?:件?事儿?|个(?:话题)?))?$/u.test(action)){
        boundary={source,index};
        earlier=prior.slice();
      }else if(boundary&&reopensTopic(part,clauses[i+1]?.trim(),earlier))boundary=undefined;
    }
  }
  function scan(items,carried){
    if(!Array.isArray(items))return;
    for(let i=0;i<items.length;i++){
      const u=items[i],a=items[i+1];
      let value;
      if(carried){
        if(u?.speaker==='user'&&a?.speaker==='assistant'&&a.text)value=u.text;
      }else if(u?.role==='user'&&a?.role==='assistant'&&a.content)value=u.content;
      else if(u?.actor==='USER')value=u.text;
      if(typeof value==='string'){
        last=unquoted(value);
        read(last,carried?'intro':'recent',i);
        if(!legacy)prior.push(last);
      }
    }
  }
  // Only use the already filtered intro. No retrieval or merging into recent.
  if(intro?.carried===true)scan(intro.items,true);
  scan(recent,false);
  read(line,'current',0);
  return {boundary,last};
}

// A per-dispatch projection only. Retain the whole turn introducing the
// new topic, including its corrected details. Never write back to history.
function topicWindow(text,recent,intro){
  if(typeof text!=='string'||!text.trim()||assessSafety(text))return;
  const {boundary}=topicState(unquoted(text),recent,intro);
  if(!boundary)return;
  const {source,index}=boundary;
  return {
    recent:source==='current'?[]:source==='recent'?recent.slice(index):recent,
    intro:source==='intro'?{...intro,items:intro.items.slice(index)}:undefined
  };
}

function transition(line,recent,intro,legacy,listenNow){
  const {boundary,last}=topicState(line,recent,intro,legacy);
  if(boundary&&legacy)return '只接新话题。搁下的事和相关物件都别提，尤其别用作笑料。对方主动重提才接。';
  const parked=boundary?'只接新话题。搁下的事和相关物件都别提，尤其别用作笑料、动作或旁白。改口或要笑话也只接新内容。本人主动重提或求助时直接回应。':'';
  const next='对方开始讲新场景就直接接眼前的细节，别再重复说在听。';
  if(legacy)return last&&listening(last)&&!listening(line)?next:'';
  const listened=last&&asksToListen(last);
  if(listenNow)return parked+(listened?'对方仍在倾诉。只接新说的部分，别把你上一条的猜测当成事实。':'')+
    '此刻只接本人明说的具体事实，不补场景、原因或结果。没有细节就轻轻应一声，留话给对方。不支招，不替人安排下一步，也不打趣、追问或演动作。';
  if(listened||parked)return parked+(listened&&!parked?next:'')+
    '不贬低、不评价先前的倾诉，也别拿它和新话题作比较。仍在讲原事就平实地听，明确求助就直接答。';
  return '';
}

// A narrow phrasing cue for a first-person disclosure, never a stored
// emotion label. Quoted content, negations and explicit questions stay out.
function turnCue(text) {
  if(typeof text!=='string' || /[?？]|帮我|请你|逗我|讲个笑话/.test(text))return '';
  if(!/(?:^|[，。；、！,;!\s])(?:我(?:觉得|感觉)?)?(?:心里(?:有点儿?|很|好)?空|(?:心里)?(?:还是)?(?:有点儿?|真的|特别|挺|好|很|太)?(?:失落|委屈|难受|难过|沮丧|心酸|空落落|空荡荡))(?:了|的|啊|呀|呢)?[。！!…\s]*$/u.test(text))return '';
  return '\n这条先回应具体遭遇。把开头的背景放在一边，从对方最后那份心情说起。像朋友一样说一句体贴的话就停，免去点评、反问和劝解。即使偏好幽默也不拿对方开玩笑，安全和对方的明确请求仍优先。';
}

// Both paths use the same ordering. Only trusted instructions are returned.
// Raw profile fields and actual history stay in the caller's data channel.
function dialogueGuide(fields,text,recent,intro,{legacy=false}={}) {
  const line=typeof text==='string'&&!assessSafety(text)?unquoted(text):'';
  const listenNow=!legacy&&line&&asksToListen(line);
  const style=listenNow?{...fields,tone:'default',sharing:'normal',initiative:'less',actions:false}:fields;
  const cue=line&&(!legacy&&!listenNow&&listening(line)?'':turnCue(text)||focus(line));
  const topic=line&&transition(line,recent,intro,legacy,listenNow);
  return [voiceGuide(style),responseStyle(style),topic||rhythmGuide(text,recent).trim(),cue.trim()].filter(Boolean).join('\n');
}

module.exports={responseStyle,turnCue,focusForTurn,dialogueGuide,topicWindow};
