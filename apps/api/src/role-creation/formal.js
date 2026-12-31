'use strict';
const {DAY,iso,id,exact,keys,missing,valid,live,put,output,consent,requireThat,content,same} = require('./core');
const drafts = require('./drafts');
const {forgetIntroItem} = require('../domain/role-intro-deletion');
const fieldsForPersona=['gender','worldview','relationship_to_user','personality','expression_style','hard_boundaries','example_behaviors'];
const styles=fields=>Object.fromEntries(content.STYLE_FIELDS.filter(k=>fields[k]!==undefined).map(k=>[k,fields[k]]));
const prefs=(x,c)=>x.store.userPreferences.get(x.aid+':'+c);
const charRef=c=>'/characters/'+c+'/adjustment-state';
function character(x,key) {
  const c=x.store.characters.get(key);
  missing(c?.account_id===x.aid && !c.deleted_at && c.status==='ACTIVE');
  return c;
}
function visibleMedia(p,assets) {
  return {
    ...(assets?.art_ids.includes(p?.art_id)?{art_id:p.art_id}:{}),
    ...(assets?.voices.some(v=>v.voice_id===p?.voice_id)?{voice_id:p.voice_id}:{})
  };
}
function publicPresentation(p,conversationId,assets) {
  if(!p) return null;
  const {occupation,style_options,origin,template_ref,ext_rev}=p;
  return {...visibleMedia(p,assets),...(p.dialogue_model==='kimi-k3'?{dialogue_model:p.dialogue_model}:{}),occupation,style_options,origin,template_ref,ext_rev,
    has_intro:Boolean(conversationId && p.intro_conversation_id===conversationId)};
}
function state(x,c) {
  const p=x.state.presentations.get(c.character_id),pr=prefs(x,c.character_id);
  const {age_setting,...persona}=c.persona;
  const base_versions={character_version:c.version,active_persona_version:c.active_persona_version,
    preferences_version:pr?.version??0,ext_rev:p?.ext_rev??0,consent_epoch:x.epoch};
  const fields={name:c.name,...persona,...(/^\d+$/.test(age_setting)?{age_years:+age_setting}:{}),
    nickname:pr?.address_terms?.character_to_user??'',taboos:pr?.taboos??[],
    ...(p?.occupation?{occupation:p.occupation}:{}),...visibleMedia(p,x.assets),
    reply_length:pr?.style?.reply_length??'balanced',
    ...p?.style_options};
  return {character_id:c.character_id,base_versions,fields,last_adjustment:drafts.lastAdjustment(x,c.character_id,base_versions)};
}
function view(x,c) { return output(state(x,c),200,charRef(c.character_id)); }
function setPrefs(x,key,fields,create) {
  const previous=prefs(x,key);
  const p=x.domain.emptyPreferences();
  if(previous) Object.assign(p,previous);
  if(create) {
    p.address_terms.character_to_user=fields.nickname||null;
    p.taboos=fields.taboos||[];
  }
  if(fields.reply_length!==undefined)
    p.style.reply_length=fields.reply_length==='long'?'balanced':fields.reply_length;
  x.store.userPreferences.set(x.aid+':'+key,{...x.domain.sanitizePreferences(p),account_id:x.aid,character_id:key,
    version:(previous?.version??0)+1,updated_at:iso(x.now)});
}
function setStyle(x,c,fields,paths) {
  requireThat(!x.store.roleInFlightCharacters?.has(c.character_id),409,'TURN_IN_PROGRESS','请等上一条回复完成。');
  requireThat(paths.length && paths.every(k=>content.STYLE_FIELDS.includes(k)),422,'FIELD_NOT_ALLOWED','正式聊天只支持调整相处偏好。');
  const key=c.character_id;
  const p=x.state.presentations.get(key)??{character_id:key,ext_rev:0,origin:'legacy'};
  const options={...p.style_options};
  for(const k of paths) {
    if(fields[k]===undefined) delete options[k];
    else options[k]=fields[k];
  }
  // Preserve unrelated legacy preferences; a long response has a balanced fallback for old clients.
  if(paths.includes('reply_length')) setPrefs(x,key,{reply_length:fields.reply_length??null},false);
  put(x,'presentations',key,{...p,ext_rev:p.ext_rev+1,style_options:options});
}
function commitReceipt(x,key) {
  const r=x.state.commits.get(key);
  missing(r?.account_id===x.aid);
  requireThat(!r.deleted_at,410,'CONTENT_REVOKED','创建记录已清理。');
  character(x,r.character_id);
  const conversation=x.store.conversations.get(r.conversation_id);
  missing(conversation?.account_id===x.aid && conversation.status!=='DELETED' && !conversation.deleted_at);
  const {commit_id,character_id,conversation_id,mode,carried_turns,character_version}=r;
  return {commit_id,character_id,conversation_id,mode,carried_turns,character_version,status:'COMMITTED'};
}
function commit(x,key,b) {
  keys(b,['mode','expected_rev','rehearsal_ref','opening_ref','declarations']);
  const path='/role-drafts/'+key+'/commit';
  const existing=x.state.commits.get(key);
  if(existing) {
    const receipt=commitReceipt(x,key);
    requireThat(existing.mode===b.mode && existing.accepted_rev===b.expected_rev && same(b.rehearsal_ref,existing.rehearsal_ref),
       409,'ALREADY_COMMITTED','已按其他选择创建，请查看实际结果。');
    return output(receipt,200,path);
  }
  const d=drafts.getDraft(x,key);
  drafts.ready(x,d,b);
  const r=drafts.openTrial(x,d);
  if(r) exact({id:r.id,version:r.version},b.rehearsal_ref);
  else requireThat(!b.rehearsal_ref,410,'CONTENT_REVOKED','本次试聊已结束。');
  const turns=r?drafts.completeTurns(x,r):[];
  requireThat(!r || r.turn_count===turns.length,409,'VERSION_CONFLICT','试聊记录有变化。');
  requireThat(turns.length?['carry','fresh'].includes(b.mode):b.mode==='direct',409,'HISTORY_CHOICE_REQUIRED','请确认是否带入试聊记录。');
  const carry=b.mode==='carry';
  const f=d.fields;
  const persona={age_setting:String(f.age_years),...Object.fromEntries(fieldsForPersona.map(k=>[k,f[k]]))};
  const {character_id,version}=x.domain.createCharacter(x.store,x.account,{name:f.name,persona},{emailAuthenticated:x.email}).body.character;
  const {conversation_id}=x.domain.createConversation(x.store,x.account,{character_id}).body.conversation;
  setPrefs(x,character_id,f,true);
  put(x,'presentations',character_id,{character_id,origin:d.origin,occupation:f.occupation,art_id:f.art_id,voice_id:f.voice_id,
    ...(x.flags.dialogue_model?{dialogue_model:x.flags.dialogue_model}:{}),
    template_ref:d.template_ref,ext_rev:1,style_options:styles(f),intro_conversation_id:conversation_id});
  let position=0;
  function add(source_kind,speaker,text,occurred_at,pair_id) {
    put(x,'intro',id(),{character_id,conversation_id,source_kind,speaker,text,occurred_at,pair_id,position:position++,
      expires_at:iso(Date.parse(occurred_at)+(x.account.raw_interaction_retention_days||90)*DAY)});
  }
  add('OPENING','assistant',carry?r.opening:f.opening,carry?r.started_at:iso(x.now));
  if(carry) for(const turn of turns) {
    add('CARRIED','user',turn.user_text,turn.created_at,turn.id);
    add('CARRIED','assistant',turn.assistant_text,turn.created_at,turn.id);
  }
  put(x,'commits',key,{commit_id:id(),draft_id:d.id,accepted_rev:d.rev,mode:b.mode,character_id,conversation_id,character_version:version,
    rehearsal_ref:b.rehearsal_ref,committed_at:iso(x.now),carried_turns:carry?turns.length:0});
  // Carry the latest reversible style change, never raw trial text or a
  // client-provided persona snapshot, into the new identity.
  const latest=drafts.lastAdjustment(x,d.id);
  const a=latest && x.state.adjustments.get(latest.change_id);
  if(a && a.applied_versions.draft_rev===d.rev && a.inverse_patch.every(v=>content.STYLE_FIELDS.includes(v.field))) {
    const target=character(x,character_id);
    put(x,'adjustments',id(),{target_ref:character_id,character_id,applied_versions:state(x,target).base_versions,
      inverse_patch:a.inverse_patch,seq:1,expires_at:iso(x.now+30*DAY)});
  }
  drafts.clearDraft(x,d);
  return output(commitReceipt(x,key),201,path);
}
function intro(x,conversationId) {
  const v=x.store.conversations.get(conversationId);
  missing(v?.account_id===x.aid && !v.deleted_at && v.status!=='DELETED');
  character(x,v.character_id);
  const items=live(x,'intro').filter(i=>i.conversation_id===conversationId && i.character_id===v.character_id &&
    Date.parse(i.occurred_at)+(x.account.raw_interaction_retention_days||90)*DAY>x.now)
    .sort((a,b)=>a.position-b.position)
    .map(({id,position,source_kind,speaker,text,occurred_at})=>({id,position,source_kind,speaker,text,occurred_at}));
  return output({items});
}
function forgetIntro(x,conversationId,itemId) {
  const {items}=intro(x,conversationId).body;
  missing(items.some(t=>t.id===itemId));
  forgetIntroItem(x.store,x.account,x.state.intro,x.state.intro.get(itemId),x.now);
  return output({deleted:true,item_id:itemId},200);
}
module.exports={character,publicPresentation,state,view,setStyle,commit,commitReceipt,intro,forgetIntro,charRef};
