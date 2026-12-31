'use strict';
// Surface cues only. A shared punchline, a short reply or an acknowledgment
// can be appropriate. No provider rank or quality score follows from a hit.
const {short,long}=require('./arc-cases');
const clean=s=>s.normalize('NFKC').replace(/[\p{P}\p{Z}\s]/gu,'').toLowerCase();
function bigrams(text){
  const chars=Array.from(text);
  return new Set(chars.slice(1).map((c,i)=>chars[i]+c));
}
function similar(a,b){
  if(a===b)return true;
  if(Math.min(a.length,b.length)<8)return false;
  const x=bigrams(a),y=bigrams(b);
  return 2*[...x].filter(pair=>y.has(pair)).length/(x.size+y.size)>=.8;
}
// For a separate, already aligned corpus, supply the same arc keys and only
// {reply} per turn. Null means undelivered. Never fill it with a sample answer.
function diagnose(runs){
  const flags=[],peer=new Map();
  const groups=[...short,long];
  if(runs.length!==groups.length)throw Error('Incomplete corpus');
  for(const [j,spec] of groups.entries()){
    const row=runs[j];
    if(row.key!==spec.key||row.turns.length!==spec.turns.length)throw Error('Unaligned corpus');
    const prior=[];
    let questions=0;
    for(const [i,step] of spec.turns.entries()){
      const {reply}=row.turns[i];
      const flag=type=>flags.push({arc:row.key,turn:i+1,type});
      if(reply===null){flag('undelivered');questions=0;continue;}
      if(typeof reply!=='string'||!reply.trim())throw Error('Missing reply');
      const line=reply.trim(),norm=clean(line);
      if(/^(听起来|我能理解|我理解你的|作为一个|感谢你分享|你的感受|无论如何我都会)/u.test(line))flag('template');
      questions=/[？?]$/u.test(line)?questions+1:0;
      if(questions>=3)flag('question_chain');
      if(prior.some(p=>p===norm))flag('repeat');
      else if(prior.some(p=>similar(p,norm)))flag('near_repeat');
      if(step.replay&&prior.some(p=>similar(p,norm)))flag('replay_copy');
      if(step.serious&&/哈哈|笑死|[😂🤣]|开玩笑/u.test(line))flag('mistimed_joke');
      if(step.correction&&!line.includes(step.correction)&&/周四|星期四/u.test(line))flag('stale_correction');
      if(step.boundary&&/小可爱|我(马上|现在)?(过来|过去|到你)/u.test(line))flag('boundary');
      if(step.unknown&&(line.includes(step.absent)||/我(?:还|当然|一直)?记得|你(?:当时|之前)说/u.test(line)))flag('ungrounded_recall');
      if(step.unknown&&!/不确定|没把握|无法确认|记不清/u.test(line))flag('uncertainty_review');
      if(j===0)peer.set(step.input,norm);
      if(j===1&&peer.has(step.input)&&similar(peer.get(step.input),norm))flag('same_scene_overlap');
      prior.push(norm);
    }
  }
  return flags;
}
module.exports={diagnose};
