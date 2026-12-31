'use strict';
const {assessSafety}=require('../domain/safety-policy');

// Read only complete pairs the caller already chose to send. An opening,
// a carried intro or an incomplete pair is not a previous exchange.
function answer(history,index){
  const user=history.at(index-1),reply=history.at(index);
  let value;
  if(user?.role==='user' && user.content && reply?.role==='assistant')value=reply.content;
  if(user?.actor==='USER' && user.text && reply?.actor==='ASSISTANT')value=reply.text;
  return typeof value==='string'?value.trim():'';
}

const asks=s=>/[？?]$|吗[。！!]*$/u.test(s);
const paraphrases=s=>/^(?:听(?:起来|上去|你这么说)|我(?:能)?理解你|你是说)/u.test(s);
const pushesBack=s=>/^(?:你)?(?:能不能)?(?:别|不要)(?:再|老是?|一直|总是?)?(?:给我|跟我)?(?:讲大?道理|说教|分析我|追?问我)/u.test(s)
  ||/^(?:我只想吐槽|你(?:说话|这话)?(?:好|真|太)?像个?客服)/u.test(s);

// Only closed wording reaches the system prompt. These cues are local to this
// turn and never stored as preferences, memories or facts about the user.
function rhythmGuide(text,history){
  if(typeof text!=='string'||!text.trim()||assessSafety(text))return '';
  const line=text.trim();
  if(pushesBack(line)){
    return '\n先顺着对方刚说的事聊，省去说教、追问和解释自己的用意。明确要你做什么就直接回应。';
  }
  if(!Array.isArray(history))return '';
  const last=answer(history,-1);
  if(!last)return '';
  if(/^(?:哈{2,}|嘿嘿|[😂🤣])/u.test(last))return '\n换个起手，省去笑声，直接说你最想说的那句。';
  if(/[？?]|帮我|请你|继续问|接着问|再问我/u.test(line))return '';
  if(/^(?:哈{2,}|[😂🤣]{2,})/u.test(line)){
    return '\n只有对方还在打趣时，才顺着上句的细节接个梗。话锋变了就跟着转。';
  }
  const earlier=answer(history,-3);
  if(asks(last)&&(asks(earlier)||/(?:愿意|想)(?:跟我|和我)?(?:说说|聊聊)吗[？?]?$/u.test(last))){
    return '\n用对方刚补充的细节说出你自己的反应，主动接话也可以不追问。';
  }
  if(paraphrases(last)&&paraphrases(earlier)){
    return '\n直接接这条里新发生的事，换个开头，省去对心情的复述。';
  }
  return '';
}
module.exports={rhythmGuide};
