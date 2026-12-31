'use strict';

const { eventProgress, eventEffectiveDate } = require('./memory-v3-events');

const ending = /(?:面试|考试|答辩|比赛)$/u;
const rounds = /第([一二三四1-4])轮|([一二三四1-4])面|初面|复试/u;

function roundNumber(text) {
  const match = rounds.exec(text);
  if (!match) return null;
  const r = match[1] || match[2] || (match[0] === '复试' ? '二' : '一');
  return Number(r) || ' 一二三四'.indexOf(r);
}

function progressOf(row) {
  const value = row.value?.event;
  if (value?.anchor && value.stage) return value;
  return eventProgress(row.display_text?.trim().replace(/[。！!]+$/u,''));
}

// Keep the full company first. A short alias cannot distinguish two positions
// or batches at the same company. Never resolve that tie using insertion order.
function eventAlias(anchor, subject) {
  const name = anchor.normalize('NFKC').toLowerCase().replace(ending, '');
  return [name, name.replace(/(?:公司|产品岗|产品|技术岗|技术)$/u, '')]
    .find(n => {
      const at=subject.indexOf(n);
      if(n.length<2 || at<0)return false;
      const rest=subject.slice(at+n.length);
      // Do not turn a partial company prefix into the identity of another
      // firm, e.g. “蓝桥科技面试” is not grounded by “蓝桥面试”.
      return !/^[\p{L}\p{N}]{1,12}(?:面试|考试|答辩|比赛)/u.test(rest) ||
        /^(?:公司|的|和|与|跟|以及|第|[一二三四]面|面试|考试|答辩|比赛|复试|初面|两场|这场|那场|上次)/u.test(rest);
    });
}

// A plural is not authority to substitute unrelated events for named targets.
// Only accept an unqualified kind such as “最近的两场面试分别怎么样”.
function genericEventQuery(plan, anchor) {
  if (!plan.multi || plan.followup) return false;
  const generic = /^(?:我|帮我|看看|请问|之前|最近|上次|这|那|的|所有|有哪些|哪几场|几场|两场|几次|两次|全部|参加过|参加)*(面试|考试|比赛|答辩)(?![\p{L}\p{N}]{1,15}(?:公司|考试|面试|答辩|比赛))/u.exec(plan.subject);
  if (!generic) return false;
  return !anchor || anchor.endsWith(generic[1]);
}

function eventMatch(progress, plan) {
  if (plan.omit || plan.story || !progress) return false;
  return plan.overview || genericEventQuery(plan,progress.anchor) || /^(?:那场|那件事)/u.test(plan.subject) ||
    Boolean(eventAlias(progress.anchor, plan.subject) && (plan.followup ||
      /后来|进展|面|考试|比赛|答辩|怎么样|各|结果|准备|录用|offer|取消|通过|有消息|到哪/u.test(plan.subject)));
}

const calendar=/\d{4}(?:年\d{1,2}月\d{1,2}[日号]|-\d{1,2}-\d{1,2})/u;
function requestedDay(s) {
  const date=calendar.exec(s)?.[0];
  if(!date)return null;
  return eventEffectiveDate({display_text:'我'+date}) || 'INVALID_DATE';
}

function chronology(row,store) {
  const v=row.value||{}, e=v.event||{};
  const offset=e.source_utc_offset_minutes ?? v.source_utc_offset_minutes ?? row.source_utc_offset_minutes;
  const expressed=v.expressed_at ?? row.expressed_at ?? store?.messages.get(row.automatic_source_message_id)?.created_at;
  const actual=e.effective_at ?? v.effective_at ?? e.event_time ?? v.event_time ?? row.effective_date;
  const day=eventEffectiveDate({display_text:row.display_text,expressed_at:expressed,source_utc_offset_minutes:offset});
  // A phrase like “昨天” without an offset is not an event timestamp.
  // Creation of a projection can lag the underlying turn by days.
  if(!actual && !day && /^我(?:今天|昨天|前天|\d{4}[-年])/u.test(row.display_text))return {};
  const value=actual ?? day ?? expressed;
  if(!value)return {};
  const millis=new Date(value).getTime();
  if(!Number.isFinite(millis))return {};
  const dateOnly=typeof value==='string' && /^\d{4}-\d{2}-\d{2}$/u.test(value);
  if(dateOnly && requestedDay(value)!==value)return {};
  const localOffset=Number.isInteger(offset) && offset>=-720 && offset<=840 ? offset:0;
  const local=dateOnly?value:new Date(millis+localOffset*60000).toISOString().slice(0,10);
  return {day:local,at:dateOnly || e.time_precision==='DAY'?undefined:millis};
}

function candidates(threads, byId, eventIds, plan, store) {
  const owned = new Set(),groups=[];
  function add(rows,indexed){
    const progress=progressOf(rows[0]);
    if(!progress || !eventMatch(progress,plan))return;
    const entries=[];
    for(const row of rows){
      const p=progressOf(row);
      if(!p || p.anchor!==progress.anchor ||
         (progress.instance_id && p.instance_id && progress.instance_id!==p.instance_id))continue;
      entries.push({row,progress:p,time:chronology(row,store)});
    }
    const alias=eventAlias(progress.anchor,plan.subject);
    groups.push({entries,alias,indexed});
  }
  for(const thread of threads){
    const ids=[thread.asset_id,...(thread.prior_asset_ids||[])];
    const versions=[thread.asset_version,...(thread.prior_asset_versions||[])];
    const rows=ids.map((id,i)=>{
      owned.add(id);
      const row=byId.get(id);
      return row && versions[i]!=null && String(row.version)===String(versions[i])?row:null;
    });
    // Keep the PG chronology and never promote a prior version past a
    // deleted, blocked or superseded head.
    if(rows[0])add(rows.filter(Boolean),true);
  }
  const pending=new Map();
  for(const id of eventIds){
    if(owned.has(id))continue;
    const row=byId.get(id),v=row.value||{};
    const key=JSON.stringify([progressOf(row).anchor,v.event?.instance_id || v.event_id || v.thread_id || row.asset_id]);
    if(!pending.has(key))pending.set(key,[]);
    pending.get(key).push(row);
  }
  for(const rows of pending.values())add(rows,false);
  return {groups,owned};
}

function onDate(entry,day) {
  return !day || entry.time.day===day ||
    (entry.progress.stage==='PLANNED' && entry.progress.scheduled_date===day);
}

// Date can distinguish different instances. A round number can only select
// a stage inside a proven instance, never decide which hiring batch it was.
function stageFor(matches,segment,day,round){
  const possible=matches.filter(g=>g.entries.some(r=>onDate(r,day)));
  if(!possible.length)return 'missing';
  if(possible.length!==1)return 'ambiguous';
  const group=possible[0];
  const earliest=/最初|最开始|当初|怎么准备/u.test(segment);
  let eligible=group.entries.filter(r=>onDate(r,day) && (!round || roundNumber(r.progress.round||'')===round) &&
    (!(earliest && /准备/u.test(segment)) || r.progress.stage==='PLANNED'));
  if(!eligible.length)return 'missing';
  if(eligible.length===1)return eligible[0];
  if(group.indexed)return earliest?eligible.at(-1):eligible[0];
  if(eligible.some(e=>!e.time.day))return 'ambiguous';
  const dates=eligible.map(e=>e.time.day).sort();
  const date=earliest?dates[0]:dates.at(-1);
  eligible=eligible.filter(e=>e.time.day===date);
  if(eligible.length===1)return eligible[0];
  if(eligible.some(e=>e.time.at===undefined))return 'ambiguous';
  eligible.sort((a,b)=>earliest?a.time.at-b.time.at:b.time.at-a.time.at);
  return eligible[0].time.at===eligible[1].time.at?'ambiguous':eligible[0];
}

function namedTargets(groups,plan){
  const hits=[];
  for(const group of groups){
    const {alias}=group;
    if(!alias)continue;
    let at=plan.subject.indexOf(alias);
    while(at>=0){
      hits.push({at,alias,group});
      at=plan.subject.indexOf(alias,at+alias.length);
    }
  }
  hits.sort((a,b)=>a.at-b.at || b.alias.length-a.alias.length);
  const targets=[];
  for(const {at,alias,group} of hits){
    const previous=targets.at(-1);
    if(previous && at<previous.at+previous.alias.length){
      if(at===previous.at && alias===previous.alias)previous.matches.push(group);
    }else targets.push({at,alias,matches:[group]});
  }
  if(plan.multi && plan.event && !plan.followup && !genericEventQuery(plan)){
    const split=/(?:和|跟|、|以及|与|[,;?。!])(?=[\p{L}\p{N}]{2})/gu;
    const starts=[0,...Array.from(plan.subject.matchAll(split),m=>m.index+m[0].length)];
    for(const [i,at] of starts.entries()){
      if(starts.length===1)break;
      const before=starts[i+1]??plan.subject.length;
      const part=plan.subject.slice(at,before);
      const target=targets.find(t=>t.at<before && t.at+t.alias.length>at);
      if(target){
        if(target.at>at && calendar.test(plan.subject.slice(at,target.at)))target.start=at;
        continue;
      }
      if(/^(?:的)?(?:第[一二三四1-4]轮|[一二三四1-4]面|复试|初面)/u.test(part))continue;
      if(!ending.test(part) && !/面试|考试|答辩|比赛/u.test(part) && !rounds.test(part) &&
        !(i<starts.length-1 && /[和跟、与及]/u.test(plan.subject[before-1]) && /^[\p{L}\p{N}]{2,12}$/u.test(part)))continue;
      targets.push({at,alias:'',matches:[]});
    }
    targets.sort((a,b)=>a.at-b.at);
  }
  return targets;
}

function requestedRounds(segment) {
  return [...new Set(Array.from(segment.matchAll(new RegExp(rounds.source,'gu')),m=>roundNumber(m[0])))];
}

function eventEvidence(threads,byId,plan,eventIds,store) {
  const {groups,owned}=candidates(threads,byId,eventIds,plan,store);
  const targets=namedTargets(groups,plan);
  const resolved=[],states=[];
  const record=(picked,overview=false)=>{
    if(typeof picked==='string')states.push(picked);
    else if(!overview || !['COMPLETED','CANCELLED'].includes(picked.progress.stage)){
      resolved.push(picked.row);
      states.push('resolved');
    }
  };
  if(targets.length){
    if(plan.followup && !plan.multi && targets.length>1)return {owned,resolved,states:['ambiguous']};
    // A two-object focus is not narrowed by a revocation. Keep silent
    // about the missing participant and never bind the singular to its peer.
    if(plan.followup && !plan.multi && /两场|分别|(?:和|与|跟|、).{2,16}(?:面试|考试|答辩|比赛)/u.test(plan.subject)){
      return {owned,resolved,states:['missing']};
    }
    const segments=targets.map((t,i)=>plan.subject.slice(i?(t.start??t.at):0,targets[i+1]?.start??targets[i+1]?.at));
    const shared=segments.length>1 && segments.slice(0,-1).every(s=>!rounds.test(s) &&
      !/后来|最新|结果|进展|怎么样/u.test(s)) ? requestedRounds(segments.at(-1)) : [];
    for(const [i,target] of targets.entries()){
      const segment=plan.followup?plan.query:segments[i];
      const numbers=requestedRounds(segment);
      const requested=numbers.length?numbers:shared.length?shared:[null];
      for(const round of requested)record(stageFor(target.matches,segment,requestedDay(segment),round));
    }
  }else if(plan.overview || genericEventQuery(plan)){
    for(const group of groups)record(stageFor([group],plan.query,requestedDay(plan.query),roundNumber(plan.query)),plan.overview);
  }else if(plan.followup || plan.event) {
    states.push(groups.length>1 && (plan.followup || /那场|那件事/u.test(plan.subject))?'ambiguous':'missing');
  }
  return {owned,resolved,states};
}

function needsStage(plan){
  return rounds.test(plan.subject) || calendar.test(plan.subject) || /最早|最初|最开始|当初|以前|怎么准备/u.test(plan.subject);
}

module.exports={eventEvidence,eventMatch,progressOf,eventAlias,genericEventQuery,needsStage};
