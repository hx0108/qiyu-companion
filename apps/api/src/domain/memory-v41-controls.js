'use strict';

const { randomUUID } = require('node:crypto');
const scope = require('./memory-v41-scope');
const { withinAssetWindow, retentionExpired } = require('./memory-validity');
const { messageMemoryReferences, blockedMemorySource } = require('./memory-reference-service');
const { memoryDeletionImpact, deleteMemory, revokeCandidateSources } = require('./memory-deletion');
const { stableHash } = require('./request-body-hash');

function conflict() { throw scope.error(409,'VERSION_CONFLICT','记忆状态已变化，请刷新后重试'); }
function missing() { throw scope.error(404,'RESOURCE_NOT_FOUND','记忆对象不可用'); }
function invalid() { throw scope.error(400,'VALIDATION_ERROR','操作或范围无效'); }

function ownedRole(store, account, id) {
  const role = store.characters.get(id);
  if (role?.account_id !== account.account_id || role.deleted_at || role.status === 'DELETED') missing();
  return role;
}

function mode(store, account, conversation) {
  const p = scope.state(store,account.account_id);
  return p?.modes.get(conversation.conversation_id) || { mode:'RESUME',version:0 };
}

function management(store,row) {
  const p = scope.state(store,row.account_id);
  if (!p) return row;
  const link = p.evidence.get(row.asset_id);
  const task = p.continuations.get(row.asset_id);
  const role = task && store.characters.get(row.character_id);
  const currentTaskRole = role?.status === 'ACTIVE' && role.account_id === row.account_id &&
    task.character_id === row.character_id && role.version === task.character_version;
  const stalePrompt = task && !currentTaskRole && ['WAITING','RESERVED','IN_FLIGHT'].includes(task.opportunity);
  const eligible = !blockedMemorySource(store,row) &&
    (row.automatic_policy_version !== 'v4.1' || scope.eligibleTyped(store,row));
  const kinds = scope.restrictions(p,row).map(c=>c.kind);
  const hidden = kinds.includes('SUPPRESS');
  const restricted = kinds.includes('NO_PROMPT');
  const actions = [];
  if (eligible && !['boundary','commitment'].includes(row.type)) {
    actions.push(hidden ? 'RESTORE':'SUPPRESS',restricted ? 'ALLOW_PROMPT':'NO_PROMPT');
    if (task?.task === 'OPEN' && task.end > Date.now()) {
      actions.push('COMPLETE','CANCEL');
      if (currentTaskRole && !hidden && !restricted && !p.paused && scope.categoryEnabled('Q7')) actions.push('RESCHEDULE');
    }
  }
  const canEdit = eligible && row.automatic_policy_version !== 'v4.1' && !hidden && !p.paused;
  if (canEdit) actions.push('EDIT');
  actions.push('DELETE');
  return { ...row, category:link?.category ?? 'LEGACY', source_status:eligible?'AVAILABLE':'UNAVAILABLE',
    usage_state:!eligible?'UNAVAILABLE':hidden?'SUPPRESSED':p.paused||kinds.includes('ROLE_PAUSE')?'PAUSED':restricted?'NO_PROMPT':'ACTIVE',
    can_edit:canEdit, can_delete:true, allowed_actions:actions, control_revision:p.revision,
    ...(task ? { task_state:task.task === 'OPEN' && task.end <= Date.now()?'EXPIRED':task.task,
      opportunity_state:stalePrompt || task.end <= Date.now()?'CLOSED':task.opportunity,
      continuation_revision:task.revision } : {}) };
}

// Topic/thread rows come from the old index. Never trust the projection's
// own display text, linked message or cursor to establish current access.
function projectionFilter(store,accountId,characterId,capable) {
  if (scope.dormant(store,accountId)) return ()=>false;
  if (!scope.enabled(accountId)) return ()=>true;
  return entry=>{
    const row=store.assets.get(entry.asset_id);
    if (!row || row.account_id!==accountId || row.character_id!==characterId || row.deleted_at ||
        row.state!=='ACTIVE' || !withinAssetWindow(row) || String(row.version)!==String(entry.asset_version) ||
        (!capable && row.automatic_policy_version==='v4.1') || blockedMemorySource(store,row) ||
        !scope.readableAsset(store,row) || entry.display_text!==row.display_text) return false;
    if (!entry.message_id)return true;
    const m=store.messages.get(entry.message_id);
    return m?.actor==='USER' && store.conversations.get(m.conversation_id)?.character_id===characterId &&
      mayReuseMessage(store,accountId,m);
  };
}

function list(store,account,characterId) {
  ownedRole(store,account,characterId);
  const p=scope.state(store,account.account_id);
  return {control_revision:p.revision,controls:[...p.controls.values()].filter(c=>c.active && c.character_id===characterId)
    .map(({control_id,version,kind,character_id})=>({control_id,version,kind,character_id,can_release:true,control_revision:p.revision}))};
}

function add(p, characterId, kind, row = null, factKey = null) {
  const key = factKey || row?.value?.fact_key || null;
  const c = {control_id:randomUUID(),version:1,character_id:characterId,asset_id:row?.asset_id || null,
    kind, fact_key:key, active:true};
  p.controls.set(c.control_id,c);
  p.revision++;
  if (row) scope.closeOpportunity(p.continuations.get(row.asset_id));
  return c;
}

function release(store,account,id,body) {
  scope.requireFields(body,['expected_version','expected_control_revision']);
  const p=scope.state(store,account.account_id);
  const item=p.controls.get(id);
  if (!item) missing();
  ownedRole(store,account,item.character_id);
  if (!item.active || body.expected_version!==item.version || body.expected_control_revision!==p.revision) conflict();
  item.active=false;
  item.version++;
  p.revision++;
  p.boundary++;
  return {result:'RELEASED',control_revision:p.revision};
}

function verifyReference(store,account,row,body) {
  if (!Object.hasOwn(body,'message_id') && !Object.hasOwn(body,'reply_version')) return;
  const m=store.messages.get(body.message_id);
  const p=scope.state(store,account.account_id);
  const c=m && store.conversations.get(m.conversation_id);
  if (!m || !c || c.account_id!==account.account_id || c.character_id!==row.character_id ||
      m.actor!=='ASSISTANT' || m.deleted_at || m.memory_revoked_at || retentionExpired(m) ||
      c.deleted_at || retentionExpired(c) || body.reply_version!==Number(m.version ?? m.source_version ?? 1)) conflict();
  const refs=messageMemoryReferences({store,accountId:account.account_id,messageId:m.message_id});
  const local=p.attempts.get(row.asset_id);
  if (local?.message_id===m.message_id && local.version===row.version && local.message_version===body.reply_version) return;
  if (!refs?.references.some(r=>r.available && r.kind==='ASSET' && r.id===row.asset_id && r.version===row.version)) conflict();
}

function usage(store,account,id,body) {
  scope.requireFields(body,['action','expected_version','expected_control_revision','message_id','reply_version']);
  const p=scope.state(store,account.account_id);
  const row=store.assets.get(id);
  if (row?.account_id!==account.account_id || row.state!=='ACTIVE' || !withinAssetWindow(row)) missing();
  ownedRole(store,account,row.character_id);
  if (body.expected_version!==row.version || body.expected_control_revision!==p.revision) conflict();
  verifyReference(store,account,row,body);
  const {action}=body;
  if (!['SUPPRESS','RESTORE','NO_PROMPT','ALLOW_PROMPT'].includes(action)) invalid();
  if (!management(store,row).allowed_actions.includes(action)) conflict();
  if (['SUPPRESS','NO_PROMPT'].includes(action)) {
    add(p,row.character_id,action,row);
  } else {
    const kind=action==='RESTORE'?'SUPPRESS':'NO_PROMPT';
    const existing=scope.restrictions(p,row).find(c=>c.kind===kind && c.asset_id===id);
    if (!existing) conflict();
    release(store,account,existing.control_id,{expected_control_revision:p.revision,expected_version:existing.version});
  }
  const item=management(store,row);
  return {result:'APPLIED',usage_state:item.usage_state,restrictions:scope.restrictions(p,row).map(c=>c.kind),
    control_revision:p.revision,allowed_actions:item.allowed_actions};
}

// Management access and model use are separate. Do not remove original chat
// messages when suspending a source. Gate source, paired and derived messages.
function historyFilter(store,account,conversation) {
  if (scope.dormant(store,account.account_id)) return ()=>false;
  const p=scope.state(store,account.account_id);
  if (!p) return m=>!m.memory_turn?.v41;
  const denied=new Set();
  for (const c of p.controls.values()) if (c.active && c.character_id===conversation.character_id && c.source_id) denied.add(c.source_id);
  const blockedRows=new Set();
  for (const row of store.assets.values()) {
    if (row.account_id!==account.account_id || row.character_id!==conversation.character_id) continue;
    if (row.state==='ACTIVE' && withinAssetWindow(row) && scope.readableAsset(store,row)) continue;
    blockedRows.add(row.asset_id);
    for (const source of require('./memory-v41-reinforcement').allSources(p.evidence.get(row.asset_id))) denied.add(source.id);
    if (row.automatic_source_message_id) denied.add(row.automatic_source_message_id);
    const candidate=store.candidates.get(row.source_candidate_id);
    if (candidate?.source_message_id) denied.add(candidate.source_message_id);
    const attempt=p.attempts.get(row.asset_id);
    if (attempt?.message_id) denied.add(attempt.message_id);
  }
  for (const ref of store.messageMemoryRefs.values()) {
    if (ref.account_id!==account.account_id || ref.conversation_id!==conversation.conversation_id) continue;
    if (ref.refs_json?.refs?.some(r=>blockedRows.has(r.kind==='ASSET'?r.id:store.lifeEvents.get(r.id)?.current_asset_id))) denied.add(ref.message_id);
  }
  return m=>!denied.has(m.message_id) && !denied.has(m.memory_turn?.source_id);
}

function impact(store,account,body) {
  const character=body.scope==='CHARACTER';
  if (!character && (body.scope!=='ACCOUNT' || body.character_id!=null)) invalid();
  if (character) ownedRole(store,account,body.character_id);
  const p=scope.state(store,account.account_id);
  const owned=row=>row.account_id===account.account_id && (!character || row.character_id===body.character_id);
  const assets=[...store.assets.values()].filter(a=>owned(a) && a.state!=='DELETED' && !a.deleted_at);
  const events=[...store.lifeEvents.values()].filter(e=>owned(e) && !e.deleted_at);
  const candidates=[...store.candidates.values()].filter(c=>owned(c) && c.state!=='DELETED');
  const versions=assets.map(a=>memoryDeletionImpact(store,account,'RELATIONSHIP_ASSET',a.asset_id).impact_version);
  for (const e of events) versions.push(memoryDeletionImpact(store,account,'LIFE_EVENT',e.event_id).impact_version);
  for (const c of candidates) versions.push(stableHash([c.candidate_id,c.version,c.state]));
  const affected={assets:assets.length,life_events:events.length,candidates:candidates.length};
  const fields={scope:body.scope,character_id:body.character_id??null,affected,history_visible:true,
    retained:{chat_history:true,account:true}};
  const impact_version=stableHash([account.account_id,account.revocation_epoch,p.revision,fields,versions.sort()]);
  return {fields:{...fields,impact_version},assets,events,candidates};
}

function clear(store,account,body,commit) {
  const fieldsAllowed=commit?['scope','impact_version','preview_token','confirm']:['scope'];
  if (body?.scope==='CHARACTER') fieldsAllowed.push('character_id');
  scope.requireFields(body,fieldsAllowed);
  const p=scope.state(store,account.account_id);
  const {fields,assets,events,candidates}=impact(store,account,body);
  if (!commit) {
    p.clearPreview={token:randomUUID(),impact_version:fields.impact_version,expires:Date.now()+300000};
    return {...fields,preview_token:p.clearPreview.token};
  }
  if (body.confirm!==true) invalid();
  if (!p.clearPreview || p.clearPreview.token!==body.preview_token || p.clearPreview.expires<=Date.now() ||
      p.clearPreview.impact_version!==body.impact_version || body.impact_version!==fields.impact_version) {
    throw scope.error(409,'DELETION_IMPACT_CHANGED','清除范围已变化，请重新预览');
  }
  const jobs=[];
  const remove=(scope,id)=>jobs.push(deleteMemory({store,account,scope,id}).deletion_job);
  for (const a of assets) if (!a.deleted_at) remove('RELATIONSHIP_ASSET',a.asset_id);
  for (const e of events) if (!e.deleted_at) remove('LIFE_EVENT',e.event_id);
  revokeCandidateSources(store,account,candidates,new Date().toISOString());
  for (const c of candidates) if (!c.deleted_at) {
    c.state='DELETED';
    c.deleted_at=new Date().toISOString();
    c.display_text='';
    c.normalized_value={};
    const source=store.messages.get(c.source_message_id);
    const origin=source && store.conversations.get(source.conversation_id);
    if (origin?.account_id===account.account_id && origin.character_id===c.character_id) source.memory_refused=true;
  }
  if (fields.scope==='ACCOUNT') p.paused=true;
  else if (![...p.controls.values()].some(c=>c.active && c.kind==='ROLE_PAUSE' && c.character_id===fields.character_id)) {
    add(p,fields.character_id,'ROLE_PAUSE');
  }
  p.boundary++;
  p.revision++;
  delete p.clearPreview;
  return {...fields,control_revision:p.revision,read_paused:p.paused,deletion_job:jobs[0]??null,deletion_jobs:jobs};
}

function mayReuseMessage(store,accountId,item) {
  // A legacy message may predate a later pause or suppression. A reader with
  // only the scope-exists marker cannot establish that it is still usable.
  if (scope.dormant(store,accountId)) return false;
  if (!scope.enabled(accountId)) return !item?.memory_turn?.v41;
  const account=store.accounts.get(accountId);
  const conversation=store.conversations.get(item?.conversation_id);
  if (!account || !conversation || conversation.account_id!==accountId || conversation.status==='DELETED' ||
      item.deleted_at || item.revoked_at || item.memory_refused || item.memory_revoked_at ||
      retentionExpired(item) || retentionExpired(conversation) || item.memory_turn?.context_blocked) return false;
  const current=scope.snapshot(store,account,conversation);
  return current.readable && scope.sameInterval(item,current) && !item.memory_turn?.v41?.reported &&
    historyFilter(store,account,conversation)(item);
}

// Praise is a receipt in its own right. Distilling or approving an example
// additionally consumes the reply and its original user turn.
function skillSourceAllowed(store,accountId,reply,characterId) {
  if (reply?.actor!=='ASSISTANT' || !mayReuseMessage(store,accountId,reply)) return false;
  const conversation=store.conversations.get(reply.conversation_id);
  if (conversation?.account_id!==accountId || (characterId && conversation.character_id!==characterId) ||
      require('./shared-history-projection').sharedHistoryProjection(store,accountId,reply).text===null) return false;
  const sourceId=reply.memory_turn?.source_id;
  if (!sourceId) return !scope.enabled(accountId);
  const user=store.messages.get(sourceId);
  return user?.actor==='USER' && user.conversation_id===reply.conversation_id && mayReuseMessage(store,accountId,user);
}

function exportAsset(store,row) {
  const {asset_id,character_id,type,value,display_text,version,created_at,origin}=row;
  const basic={asset_id,character_id,type,display_text,version,created_at,origin:origin || 'USER_CONFIRMED'};
  if (!scope.enabled(row.account_id)) return {...basic,value};
  const {category,usage_state,source_status,task_state,opportunity_state}=management(store,row);
  return {...basic,category,usage_state,source_status,task_state,opportunity_state,valid_until:row.valid_until??null};
}

module.exports={mode,management,usage,verifyReference,historyFilter,mayReuseMessage,skillSourceAllowed,exportAsset,list,release,clear,add,projectionFilter};
