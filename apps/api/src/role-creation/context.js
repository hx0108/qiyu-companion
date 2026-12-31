'use strict';
const {DAY,valid,exact}=require('./core');
const {VERIFY_OUTBOUND}=require('../domain/memory-reference-service');
const {record}=require('./events');
const firstTurn=new WeakSet();
function state(store,aid) {
  return store.roleCreation || store.roleCreationAccounts?.get(aid);
}
function projection(store,aid,v,now=Date.now()) {
  const data=state(store,aid);
  const p=data?.presentations.get(v.character_id);
  if(p?.account_id!==aid) return;
  const keep=(store.account(aid).raw_interaction_retention_days||90)*DAY;
  const rows=[...data.intro.values()].filter(row=>row.account_id===aid && row.conversation_id===v.conversation_id &&
    row.character_id===v.character_id && valid(row,now) && !row.context_disabled && Date.parse(row.occurred_at)+keep>now)
    .sort((a,b)=>a.position-b.position);
  return {p,rows};
}
function attach(store,account,v,pack,history) {
  const aid=account.account_id;
  const src=projection(store,aid,v);
  if(!src) return pack;
  const {p,rows}=src;
  const prefix=[];
  const prior=history.filter(m=>m.actor==='ASSISTANT' && m.ai_generated!==false && !m.call_session_id && !m.deleted_at).length;
  if(prior===0) firstTurn.add(pack);
  if(prior<3) {
    for(let i=0;i<rows.length;i++) {
      const user=rows[i],assistant=rows[i+1];
      if(user.source_kind==='CARRIED' && user.speaker==='user' && user.pair_id &&
        user.pair_id===assistant?.pair_id && assistant.speaker==='assistant') prefix.push(user,assistant);
    }
    const opening=rows.find(row=>row.source_kind==='OPENING');
    // Only the first three new turns can receive this data. It is never
    // appended to recent_context or an extraction/summarization input.
    const items=[...(opening?[opening]:[]),...prefix.slice(-4)];
    if(items.length) pack.role_intro={items:items.map(({speaker,text})=>({speaker,text})),
      carried:prefix.length>0,expires_at:new Date(Math.min(...items.map(i=>Date.parse(i.expires_at)))).toISOString()};
  }
  pack.role_style={...p.style_options,occupation:p.occupation};
  if(p.style_options?.reply_length==='long' && pack.user_preferences?.style) {
    pack.user_preferences.style.reply_length=null;
  }
  const priorGuard=pack[VERIFY_OUTBOUND];
  const versions=()=>[state(store,aid)?.presentations.get(v.character_id)?.ext_rev,
    store.userPreferences.get(aid+':'+v.character_id)?.version,projection(store,aid,v)?.rows.map(row=>row.id)];
  const before=versions();
  pack[VERIFY_OUTBOUND]=async()=>{ await priorGuard?.();exact(versions(),before); };
  return pack;
}
function seal(store,aid,v,assistant,pack) {
  if(!pack?.role_style) return;
  const data=state(store,aid);
  if(pack.role_intro?.carried) {
    assistant.memory_turn={...assistant.memory_turn,role_intro_derived:true};
    // Still visible to the owner as a formal reply. Exclude the assistant's
    // derivative text from summaries, recall and any new candidate evidence.
    assistant.memory_refused=true;
  }
  const p=data?.presentations.get(v.character_id);
  if(p?.intro_conversation_id!==v.conversation_id || !firstTurn.has(pack)) return;
  const meta={characterId:v.character_id,origin:p.origin};
  if(store.client) (store.roleFormalEvents??=[]).push(meta);
  else if(store.account(aid).trial_behavior_enabled) return record(store,aid,'first_formal_turn',v.character_id,meta);
}
module.exports={state,projection,attach,seal};
