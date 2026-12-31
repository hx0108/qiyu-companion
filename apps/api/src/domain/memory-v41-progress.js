'use strict';

const scope = require('./memory-v41-scope');

const planned=/^(?:我)?(这周|下周)([一二三四五六日天])([\p{Script=Han}A-Za-z]{2,12}?)(一面|二面|三面|四面)$/u;
const moved=/^(?:面试)?改(?:到|成)?(这周|下周)([一二三四五六日天])了?$/u;
const progress=[
  [/^一面过了,?还有二面$/u,'IN_PROGRESS','FIRST_PASSED','一面已通过，还有二面'],
  [/^(?:面试|面)完了,?(?:还没消息|结果还没出|在等结果)$/u,'IN_PROGRESS','RESULT_PENDING','面试结束，结果待定'],
  [/^(?:我)?(?:拿到|收到)(?:了)?录用通知了?$/u,'COMPLETED','OFFER_RECEIVED','收到录用通知'],
  [/^我(?:接了|接受了(?:录用通知)?)$/u,'COMPLETED','OFFER_ACCEPTED','已接受录用通知'],
  [/^(?:我)?已经入职了?$/u,'COMPLETED','JOINED','已入职'],
  [/^(?:面试)?取消了$/u,'CANCELLED','INTERVIEW_CANCELLED','已取消']
];
const day=86400000;

function dateFor(week,weekday,offset,at) {
  if (!Number.isInteger(offset) || offset < -720 || offset > 840) return null;
  const local=Math.floor((at+offset*60000)/day);
  const start=local-(new Date(local*day).getUTCDay()+6)%7;
  const target=start+'一二三四五六日'.indexOf(weekday==='天'?'日':weekday)+(week==='下周'?7:0);
  if (target<local) return null;
  return new Date(target*day).toISOString().slice(0,10);
}

// A short update is admissible only with a verified immediately preceding
// interview turn. Its first independent source still has to be available.
function progressFact(store,account,conversation,text,current=null,replaced=[]) {
  const s=text.normalize('NFKC').trim().replace(/[。!]+$/u,'');
  const first=planned.exec(s);
  const reschedule=moved.exec(s);
  const step=progress.find(([re])=>re.test(s));
  if (!first && !reschedule && !step) return;
  const timing=first || reschedule;
  const offset=require('./memory-v41-window').offsetFor(account);
  const date=timing && dateFor(timing[1],timing[2],offset,Date.parse(current?.created_at) || Date.now());
  if (timing && !date) return;
  if (first && /同事|朋友|故事|别人|公司说|假设|如果|可能|代替|听说|取消|健康|医院/u.test(first[3])) return;
  let anchor,round,instance,root;
  if (first) {
    anchor=first[3].toLowerCase()+'面试';
    round=first[4];
    instance=current?.message_id;
  } else {
    const prev=[...store.messages.values()].filter(m=>m.conversation_id===conversation.conversation_id &&
      m.message_id!==current?.message_id && m.actor==='USER').at(-1);
    if (!prev || prev.deleted_at || prev.memory_revoked_at || !prev.memory_turn?.completed ||
        (!scope.sameInterval(prev,scope.snapshot(store,account,conversation)) && !replaced.length)) return;
    const candidates=[...store.assets.values()].filter(a=>a.account_id===account.account_id &&
      a.character_id===conversation.character_id && a.automatic_source_message_id===prev.message_id &&
      a.value?.event && (scope.readableAsset(store,a) || (a.state==='SUPERSEDED' && !a.superseded_by &&
        replaced.some(item=>item.asset_id===a.asset_id))));
    if (candidates.length!==1) return;
    const source=candidates[0],event=source.value.event;
    if (['JOINED','INTERVIEW_CANCELLED','OFFER_DECLINED'].includes(event.progress)) return;
    if (step?.[2]==='OFFER_ACCEPTED' && event.progress!=='OFFER_RECEIVED') return;
    if (reschedule && event.stage!=='PLANNED') return;
    if (step?.[2]==='FIRST_PASSED' && event.round!=='一面') return;
    const p=scope.state(store,account.account_id);
    const proof=p.evidence.get(source.asset_id);
    let original=proof?.sources?.at(-1);
    // A context-only block during admission advanced the PG source version.
    // The receipt belongs to the exact pending replacement, not to a fresh
    // read of this event, and never re-enables the superseded plan.
    const stopped=proof?.stopped;
    if (stopped?.reason==='CHANGED') {
      const snap=scope.snapshot(store,account,conversation);
      if (source.state!=='SUPERSEDED' || source.superseded_by || proof.category!=='Q3' ||
          proof.character_id!==conversation.character_id || proof.sources.length!==1 ||
          original?.actor!=='USER' || original.id!==prev.message_id || !prev.memory_turn.context_blocked ||
          stopped.context_version!==prev.source_version || stopped.revision!==p.revision ||
          !snap.writable || !scope.sameScope(current?.memory_turn?.v41,snap) || scope.suppressed(store,source) ||
          !replaced.some(item=>item.asset_id===source.asset_id && item.key===source.value.fact_key)) return;
      original={...original,version:stopped.context_version};
    }
    if (!original || !scope.permittedSource(store,account.account_id,conversation.character_id,original,'Q3')) return;
    root=store.messages.get(original.id);
    anchor=event.anchor;
    round=event.round;
    instance=event.instance_id || root.message_id;
  }
  const [stage,status,label]=step ? step.slice(1) : ['PLANNED',first?'SCHEDULED':'RESCHEDULED',
    (round||'')+'安排在'+date];
  return {fact:{category:'Q3',key:'event:'+anchor+(round?':'+round:''),value:status,days:30,
    label:anchor+'，'+label,event:{anchor,stage,progress:status,round,instance_id:instance,
      ...(date?{scheduled_date:date,time_precision:'DAY',source_utc_offset_minutes:offset}:{})}},root};
}

module.exports={progressFact};
