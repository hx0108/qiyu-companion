import { fail, role, validateSnapshot } from './persona.mjs';
import { opening, ticketView, ticket, advance, sys, ta } from './bookshop.mjs';
import { alias, control, resolve, target, validText, writable } from './input.mjs';
import { perform } from './model.mjs';

export function initial(ctx) {
  const actor=ctx.actor;
  return { actor,name:actor.name,stage:1,route:'',turn:0,facts:[],idle:0,observed:0,
    tip:false,quiet:false,declined:false,alias:null,noHumor:false };
}
function check(s,ctx) {
  const actor=validateSnapshot(s.actor);
  if(s.name!==actor.name||ctx?.role&&ctx.role!==actor.name)fail('PERSONA_CHANGED');
}
export function view(s,ctx) {
  check(s,ctx);
  const {scene,goal,items,choices}=ticketView(s);
  const aliasTarget=target(s);
  return {stage:s.stage,total:5,scene,goal,items,opening:opening(s),facts:[...s.facts],
    choices:choices.map(({id,label})=>({id,label})),
    ...(aliasTarget?{aliasTarget}:{}),alias:s.alias?.text||'',
    ...(writable(s)?{draftLabel:s.drafted?'改寄语':'写寄语',draftValue:s.written||''}:{}),
    ...(s.ending?{ending:{...s.ending}}:{})};
}
function dropAlias(s){
  if(!s.alias)return;
  s.retired=[...new Set([...(s.retired||[]),s.alias.text])];
  s.alias=null;
}
function neutral(s,type){
  switch(type){
    case 'boundary':return role(s,['好，我认真听。','嗯，说正经的。','好，我把玩笑收起来。','好，我会认真说。','收到。之后直接说。','明白，我认真听。','好，我们认真聊。'],'好，我们说正事。');
    case 'quiet':return '好。就在这儿安静一会儿。';
    case 'recall':return s.alias?s.alias.text+'，是我们给'+target(s).label+'起的名字。':'这件东西现在还没有约定的别称。';
    case 'ticketStatus':return s.route==='split'?'已经分开了。我们各拿一半。':'车票仍然完整。';
    case 'creaseHint':return '一句话，两个人写。我还没看清票角，先别急着撕。';
    case 'workStatus':return s.drafted?(s.written?'你写下的是「'+s.written+'」。':'我们留下了空白。'):'我们还没落笔。';
    case 'restore':return '折痕可以抚平，分开的两半还在。';
    case 'unavailable':return '眼下还做不到这一步。我们可以先看看手边有什么。';
    case 'naming':return '想给这张票取个特别的名字呀。';
    case 'editor':return s.drafted?'我没动你写的那句。':'我们先聊，不急着定稿。';
    case 'refuse':return s.route==='window'&&s.stage===3?'好，不讲了。就在这里看看雨。':s.drafted?'好，信留在这里，我没改动。':'听你的。先放在这里。';
    case 'clarify':return '听起来有几件事。你想先做哪一件？';
    default:return role(s,['我愿意听你慢慢讲。','先歇会儿，雨还在下。','好，我放慢脚步。','我想再看一会儿这里的光。','好，先听你的。','好呀，还有时间。','暂时不急着下结论。'],'不用赶时间，我听着。');
  }
}
const me=text=>({who:'me',text});
function replyLines(result) {
  const lines=[];
  if(result.gesture)lines.push({who:'gesture',text:result.gesture});
  lines.push(ta(result.line));
  if(result.suggestion)lines.push(sys('可以选择「'+result.suggestion.label+'」。'));
  return lines;
}
async function converse(s,ctx,plan,choices,text,display) {
  const {type}=plan;
  const fixed=type!=='talk'||ctx.staticOnly;
  if(type==='boundary')s.noHumor=true;
  if(type==='quiet'||plan.quiet)s.quiet=true;
  if(type==='refuse')s.declined=true;
  if(ctx.regenerate&&fixed)fail('NOT_REVISABLE');
  const response=fixed?null:await perform(s,ctx,{
    choices,text,restrict:plan.restrict,
    task:ctx.regenerate?(ctx.edit?'EDIT_LAST':'REGENERATE'):'TALK'
  });
  const lines=[me(display),...(response?replyLines(response):[ta(neutral(s,type))])];
  const revisable=!!response&&!response.suggestion;
  if(type==='editor')lines.push(sys('要落笔时，点「'+(s.drafted?'改寄语':'写寄语')+'」。'));
  if(type==='naming')lines.push(sys('可在「线索 → 本局约定」中确认物件别称。'));
  if(type==='talk'&&!s.declined&&!s.quiet&&!response?.suggestion){
    s.idle++;
    if(ctx.mode!=='free'&&s.idle===2&&!s.tip){
      s.tip=true;
      lines.push(sys('想继续时，可以选择「'+choices[0].label+'」。'));
    }
  }
  s.turn++;
  return {state:s,lines,revisable,showActions:!!response?.suggestion};
}

export async function step(state,action,ctx) {
  const {kind,id,text:raw}=action;
  const directive=control(raw,ctx);
  if(directive)return {state,lines:[],control:directive};
  check(state,ctx);
  if(state.ending&&kind!=='forgetAlias')fail('STORY_ENDED');
  const s=structuredClone(state);
  const {choices}=ticketView(s);
  if(kind==='alias'||kind==='forgetAlias'){
    if(ctx.regenerate)fail('NOT_REVISABLE');
    const value=kind==='alias'?alias(s,id,raw):null;
    if(s.alias?.text!==value?.text)dropAlias(s);
    s.alias=value;
    if(value&&s.retired)s.retired=s.retired.filter(x=>x!==value.text);
    return {state:s,lines:[sys(value?'本局已确认物件别称。':'本局不再使用这个别称。')]};
  }
  let plan,display,text;
  if(kind==='choice')plan={id};
  else if(kind==='advance')plan={type:'advance'};
  else if(['say','act','draft'].includes(kind)){
    text=validText(raw);
    display=kind==='act'?'（'+text+'）':text;
    plan=kind==='draft'?{type:'work',text}:resolve(s,text,choices);
  }else fail('INVALID_CHOICE');
  if(ctx.regenerate&&plan.type!=='talk')fail('NOT_REVISABLE');
  if(plan.id==null&&!['advance','work'].includes(plan.type)){
    if(kind==='choice')fail('INVALID_CHOICE');
    return converse(s,ctx,plan,choices,text,display);
  }
  const chosen=choices.find(c=>c.id===plan.id);
  if(plan.id!=null&&!chosen)fail('INVALID_CHOICE');
  if(chosen?.confirm&&!(kind==='choice'&&action.confirmed===true)){
    const {id,label,confirm}=chosen;
    return {state,lines:[],confirmation:{id,label,text:confirm}};
  }
  let lines;
  if(plan.type==='advance') {
    display='让 TA 推进';
    lines=advance(s,ctx.mode==='free');
  } else if(plan.type==='work'){
    if(!writable(s))fail('WORK_UNAVAILABLE');
    const partial=s.order==='me';
    const r=ctx.staticOnly||action.improvise===false?null:await perform(s,ctx,{
      choices,text:plan.text,task:partial?'COMPLETE_HALF':'REACT_TO_WORK'
    });
    lines=ticket(s,'draft',plan.text,partial?r?.line:undefined);
    if(r&&!partial)lines=[...lines.filter(l=>l.who==='sys'),...replyLines(r)];
    if(kind==='draft')display='写下寄语　'+plan.text;
  } else {
    display=display||chosen.label;
    const improv=chosen.id==='youLive'||chosen.id==='you'&&action.improvise===true;
    if(improv&&ctx.staticOnly)fail('STATIC_ONLY');
    const result=improv?await perform(s,ctx,{task:'COMPLETE_HALF',choices,text:''}):null;
    lines=ticket(s,chosen.id,undefined,result?.line);
    if(chosen.id==='split')dropAlias(s);
  }
  if(state.stage===3&&s.stage===4&&!s.readBack){
    s.readBack=true;
    const back='票背写着「这班车只捎一句没说出口的话」。';
    s.facts.push(back);lines.unshift(sys(back));
  }
  if(plan.type!=='advance'){s.quiet=false;s.declined=false}
  s.idle=0;s.turn++;
  if(s.ending)lines.unshift(sys(s.ending.text));
  const k1=state.stage===1&&s.stage===2;
  return {state:s,lines:[me(display),...lines],k1};
}
