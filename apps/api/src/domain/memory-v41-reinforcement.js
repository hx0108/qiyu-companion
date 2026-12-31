'use strict';

// Only self-contained, affirmative/negative statements about the same
// preference can replace one another. sources remains a mandatory AND group.
// A backup contains no chat text and never acquires a new retention deadline.
const scope=require('./memory-v41-scope');
const allSources=link=>[...(link?.sources || []),...(link?.alternatives || [])];
function simple(row,link) {
  return row?.state==='ACTIVE' && !row.deleted_at && row.automatic_policy_version==='v4.1' &&
    row.origin==='AUTOMATIC' && row.type==='PREFERENCE' && link?.category==='Q2' &&
    !link.stopped && link.character_id===row.character_id && link.version===row.version &&
    link.sources.length===1 && link.sources[0].actor==='USER' &&
    link.sources[0].id===row.automatic_source_message_id &&
    /^(?:user\.preference\.drink:|v2:preference:)/u.test(row.value.fact_key) &&
    ['like','dislike'].includes(row.value.fact_value);
}
function matches(row,f) {
  return f.category==='Q2' && !f.requiresPrior && f.key===row.value.fact_key &&
    f.value===row.value.fact_value && f.sugar===row.value.sugar && f.object===row.value.object;
}
function valid(store,row,src,p=scope.state(store,row.account_id)) {
  if (src.actor!=='USER' || !(Date.parse(src.until)>Date.now()) ||
      !scope.validStoredSource(store,p,row.account_id,row.character_id,src,'Q2')) return false;
  const message=store.messages.get(src.id);
  return !message.ai_generated && !message.memory_turn.v41.reported &&
    require('./memory-v41-write').directFacts(message.text).some(f=>matches(row,f));
}
function rotate(store,row,link,src,alternatives) {
  const {until,...source}=src;
  const original=store.messages.get(source.id);
  const fact=require('./memory-v41-write').directFacts(original.text).find(f=>matches(row,f));
  row.display_text=fact.label;
  row.automatic_source_message_id=source.id;
  row.valid_until=until;
  row.index_state='PENDING';
  link.version=++row.version;
  link.until=until;
  link.sources=[source];
  link.alternatives=alternatives;
}
function reinforce(store,p,row,fact,source,deadline) {
  const link=p.evidence.get(row.asset_id);
  if (!simple(row,link) || !matches(row,fact) || scope.suppressed(store,row) ||
      allSources(link).some(s=>s.id===source.id)) return;
  const added={...source,until:new Date(deadline).toISOString()};
  const original={...link.sources[0],until:link.until};
  if (!valid(store,row,added) || !valid(store,row,original)) return;
  const backups=(link.alternatives || []).filter(s=>valid(store,row,s));
  // Prefer the longest independently permitted horizon. A later short-lived
  // source must not shorten or extend any other proof.
  if (deadline>=Date.parse(original.until)) rotate(store,row,link,added,[...backups,original]);
  else link.alternatives=[...backups,added];
}
function withoutConversation(store,row,link,ids) {
  if (!link?.alternatives?.length || !simple(row,link) || !allSources(link).some(s=>ids.has(s.id))) return;
  const p=store.memoryV41State?.get(row.account_id);
  const kept=link.alternatives.filter(s=>!ids.has(s.id) && valid(store,row,s,p));
  const primary=link.sources[0];
  if (!ids.has(primary.id) && valid(store,row,{...primary,until:link.until},p)) {
    return ()=>{link.alternatives=kept;};
  }
  if (!kept.length) return;
  kept.sort((a,b)=>Date.parse(a.until)-Date.parse(b.until));
  const next=kept.pop();
  return ()=>rotate(store,row,link,next,kept);
}

module.exports={allSources,reinforce,withoutConversation};
