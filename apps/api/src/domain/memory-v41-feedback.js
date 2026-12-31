'use strict';

const scope=require('./memory-v41-scope');

// The supporting item is local to the dispatch. Never serialize a second
// explanation, its source IDs, its text, or an inferred user property.
const rankingProofs=new WeakMap();
const DAY=86400000;
const normalize=text=>String(text??'').normalize('NFKC').replace(/[\s\p{P}]/gu,'');

function proof(store,p,row) {
  const proof=p.evidence.get(row.asset_id);
  if(row.automatic_policy_version!=='v4.1' || row.type!=='INTERACTION_FEEDBACK' ||
     proof?.category!=='Q8' || proof.stopped || proof.sources?.length!==3 ||
     !scope.readableAsset(store,row))return;
  const [evaluation,input,answer]=proof.sources.map(s=>store.messages.get(s.id));
  if(evaluation.actor!=='USER' || input.actor!=='USER' || answer.actor!=='ASSISTANT' ||
     !answer.ai_generated || evaluation.ai_generated || input.ai_generated ||
     new Set([evaluation.message_id,input.message_id,answer.message_id]).size!==3 ||
     evaluation.message_id!==row.automatic_source_message_id || answer.memory_turn?.source_id!==input.message_id ||
     input.conversation_id!==answer.conversation_id || answer.conversation_id!==evaluation.conversation_id ||
     !(Date.parse(evaluation.created_at)+14*DAY>Date.now()))return;
  return [evaluation,input,answer];
}

function independent(store,p,selected,other) {
  const a=proof(store,p,selected),b=proof(store,p,other);
  return !!a && !!b && a.every(m=>!b.some(n=>m.message_id===n.message_id)) &&
    (normalize(a[1].text)!==normalize(b[1].text) || normalize(a[2].text)!==normalize(b[2].text));
}

function rankingEnabled() {
  return process.env.QIYU_MEMORY_V41_FEEDBACK_RANKING==='isolated' && !scope.suspended('FEEDBACK');
}

function candidates(store,row) {
  return [...store.assets.values()].filter(other=>other.account_id===row.account_id &&
    other.character_id===row.character_id && other.type==='INTERACTION_FEEDBACK' &&
    other.value?.scene===row.value.scene && other.value?.method===row.value.method &&
    other.asset_id!==row.asset_id && scope.readableAsset(store,other));
}

function rank(store,p,selected,pack) {
  if(!rankingEnabled() || pack.user_preferences || p.attempts.has(selected.asset_id))return;
  const row=store.assets.get(selected.asset_id);
  if(row?.version!==selected.version || row?.value?.scene!=='TASK_PLANNING' ||
      row.value.method!=='BREAK_INTO_STEPS' || !['HELPFUL','UNHELPFUL'].includes(row.value.fact_value))return;
  const prior=candidates(store,row);
  if(prior.some(old=>old.value.fact_value!==row.value.fact_value))return;
  const other=prior.find(old=>independent(store,p,row,old));
  if(!other)return;
  const label=row.value.fact_value==='HELPFUL'?'梳理任务时，本轮可优先尝试分步说明':'梳理任务时，本轮可优先考虑不分步的说明';
  // Only alter this request's presentation, never the asset or its expiry.
  selected.display_text=label;
  rankingProofs.set(pack,{id:row.asset_id,other:other.asset_id,version:other.version,label});
}

function validRanking(store,pack) {
  const entry=rankingProofs.get(pack);
  if(!entry)return true;
  const row=store.assets.get(entry.id),other=store.assets.get(entry.other);
  if(!row || !other || !rankingEnabled() || other.version!==entry.version ||
     !pack.automatic_assets?.some(item=>item.asset_id===entry.id && item.display_text===entry.label))return false;
  const p=scope.state(store,row.account_id);
  const prior=candidates(store,row);
  return !!p && prior.includes(other) && prior.every(old=>old.value.fact_value===row.value.fact_value) &&
    independent(store,p,row,other);
}

module.exports={rank,validRanking};
