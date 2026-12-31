'use strict';

// Outside the rollout, only deletion can load an already persisted scope.
const { isDeepStrictEqual: same } = require('node:util');
const scope = require('../domain/memory-v41-scope');
const maps = ['modes','evidence','controls','continuations','attempts','relations'];
const table = key => {
  if (!maps.includes(key)) throw new TypeError('Unknown V4.1 collection');
  return 'memory_v41_' + key;
};
const projection = role => maps.map(key =>
  "SELECT '"+key+"' AS kind, id, character_id, payload FROM "+table(key)+" WHERE account_id=$1"+
    (role ? ' AND character_id=$2' : '')
).join(' UNION ALL ');
const accountProjection=projection(false);
const roleProjection=projection(true);
const conflict = () => scope.error(409,'MEMORY_CONTEXT_CHANGED','记忆状态已变化，请刷新后重试');
function number(v) {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n<0) throw conflict();
  return n;
}
function header(p) {
  return [p.grant,p.categories,p.categoryGrants || {},p.paused,p.revision,p.boundary,p.notice??null,p.clearPreview??null];
}

async function load(store, conversationId, { forDeletion=false }={}) {
  const id = store.accountId;
  if (!scope.enabled(id) && !forDeletion) return;
  if (forDeletion && (store.memoryV41GuardedId!==id || conversationId)) throw conflict();
  if (store.account(id)?.account_id !== id) throw conflict();
  // Resolve the role from the RLS-scoped conversation. Never narrow deletion
  // or account-wide management to a role supplied by a request body.
  const conversation=conversationId && store.conversations.get(conversationId);
  const role=conversation?.account_id===id ? conversation.character_id : null;
  const { rows } = await store.client.query({
    name:role?'qiyu-memory-v41-role-v1':'qiyu-memory-v41-scope-v1',
    text:"SELECT 'scope' AS kind,NULL::uuid AS id,NULL::uuid AS character_id,to_jsonb(h) AS payload "+
      "FROM memory_v41_scope h WHERE account_id=$1 UNION ALL "+(role?roleProjection:accountProjection),
    values:role?[id,role]:[id]
  });
  if (forDeletion && !rows.some(r=>r.kind==='scope')) throw conflict();
  const p = scope.initialState();
  store.memoryV41Lock = null;
  for (const {kind,id:key,character_id:character,payload} of rows) {
    if (kind==='scope') {
      Object.assign(p,{grant:number(payload.grant_version),revision:number(payload.revision),boundary:number(payload.boundary),
        categories:payload.categories,categoryGrants:payload.category_grants,paused:payload.paused});
      if (payload.notice) p.notice = payload.notice;
      if (payload.clear_preview) p.clearPreview = payload.clear_preview;
      store.memoryV41Lock = number(payload.lock_version);
      continue;
    }
    if (payload.character_id && payload.character_id !== character) throw conflict();
    p[kind].set(key,payload);
  }
  store.memoryV41State ??= new Map();
  store.memoryV41State.set(id,p);
  store.memoryV41Loaded = true;
  store.memoryV41Before = structuredClone(p);
  if (forDeletion) return;
  store.memoryV41RelationsEnabled = process.env.QIYU_MEMORY_V41_RELATIONS === 'isolated';
  const account=store.account(id);
  const prefs=account.proactive_preferences;
  if (prefs?.timezone_offset_confirmed===true && Number.isInteger(prefs.timezone_offset_minutes)) {
    account.memory_timezone_offset_minutes=prefs.timezone_offset_minutes;
  }
  // The original table scan has no order guarantee. A feedback item may use
  // only the immediately preceding completed exchange in its conversation.
  const ordered=[...store.messages.values()].filter(m=>!role || m.conversation_id===conversationId);
  ordered.sort((a,b)=>a.created_at-b.created_at || Number(a.actor==='ASSISTANT')-Number(b.actor==='ASSISTANT')
    || a.message_id.localeCompare(b.message_id));
  for (const m of ordered) {
    store.messages.delete(m.message_id);
    store.messages.set(m.message_id,m);
  }
}

async function finishMessage(store,item,before) {
  // Existing SSE user messages are updated when the stream completes. The
  // version increment comes from the PG trigger, never from a client guess.
  const {rows:[saved]}=await store.client.query(
    'UPDATE messages SET memory_turn=$3::jsonb,memory_refused=memory_refused OR $4 '+
    'WHERE message_id=$1 AND conversation_id=$2 AND version=$5 AND deleted_at IS NULL AND memory_revoked_at IS NULL RETURNING version',
    [item.message_id,item.conversation_id,JSON.stringify(item.memory_turn??null),!!item.memory_refused,before.source_version]);
  if (!saved) throw conflict();
  const p=store.memoryV41State.get(store.accountId);
  // Blocking raw context alone bumps messages.version. Keep independently
  // asserted values only when that flag is the sole change. No rebasing
  // after an edit, explicit refusal, source revocation or concurrent update.
  if (before.memory_turn?.completed && !before.memory_turn.context_blocked && !item.memory_refused &&
      same({...before.memory_turn,context_blocked:true},item.memory_turn) &&
      JSON.stringify({...before,memory_turn:item.memory_turn})===JSON.stringify(item)) {
    for (const [id,link] of p.evidence) {
      const row=store.assets.get(id);
      // A sibling was withdrawn from the same utterance. The raw context
      // block may bump the version of a backup as well as the active source.
      const backup=link.alternatives?.find(s=>s.id===item.message_id && s.version===before.source_version);
      if (backup && link.category==='Q2' && row?.state==='ACTIVE' &&
          scope.validStoredSource(store,p,store.accountId,row.character_id,backup,'Q2')) backup.version=String(saved.version);
      // Admission can commit before generation. The old plan is already
      // superseded then, and its original proof must remain immutable.
      // Keep the DB receipt only on this transition, for the second phase.
      if (link.category==='Q3' && link.stopped==='CHANGED' && link.sources.length===1 &&
          row?.state==='SUPERSEDED' && !row.superseded_by && row.automatic_source_message_id===item.message_id &&
          row.account_id===store.accountId && row.character_id===link.character_id &&
          link.sources[0].id===item.message_id && link.sources[0].actor==='USER' &&
          link.sources[0].version===before.source_version && !store.memoryV41Before.evidence.get(id)?.stopped &&
          scope.permittedSource(store,store.accountId,row.character_id,link.sources[0],'Q3')) {
        link.stopped={reason:'CHANGED',context_version:String(saved.version),revision:p.revision};
        continue;
      }
      // The first progress update supersedes the plan, blocking its raw
      // message while retaining it as the second required source of the new
      // event. Never advance an old proof or an unrelated dependency.
      if (link.category==='Q3' && link.sources.length===2 && !store.memoryV41Before.evidence.has(id) &&
          row?.value?.event && row.automatic_source_message_id===link.sources[0].id &&
          link.sources[1].id===item.message_id && link.sources[1].actor==='USER' &&
          link.sources[1].version===before.source_version && scope.eligibleTyped(store,row)) {
        const update=store.messages.get(row.automatic_source_message_id);
        const replaced=update?.memory_turn?.v41?.replaced?.some(old=>{
          const previous=store.assets.get(old.asset_id);
          return previous?.state==='SUPERSEDED' && previous.superseded_by===id &&
            previous.automatic_source_message_id===item.message_id && previous.character_id===row.character_id &&
            previous.account_id===row.account_id && old.key===row.value.fact_key;
        });
        if (replaced && update.conversation_id===item.conversation_id) link.sources[1].version=String(saved.version);
        continue;
      }
      if (!(link.independent===true || (['Q1','Q2'].includes(link.category) && link.sources.length===1)) ||
          row?.automatic_source_message_id!==item.message_id || !scope.validStoredAsset(store,p,row)) continue;
      const src=link.sources[0];
      if (src.actor==='USER' && src.id===item.message_id && src.version===before.source_version) src.version=String(saved.version);
    }
    return;
  }
  if (before.memory_turn?.completed || !item.memory_turn?.completed || item.memory_refused ||
      before.text!==item.text || before.actor!==item.actor) return;
  for (const key of ['evidence','relations']) for (const [id,link] of p[key]) {
    const old=store.memoryV41Before[key].get(id);
    if (old && (key!=='evidence' || link.category!=='Q2' ||
        [...old.sources,...old.alternatives || []].some(s=>s.id===item.message_id))) continue;
    for (const src of [...link.sources,...link.alternatives || []]) if (src.id===item.message_id && src.version===before.source_version) {
      src.version=String(saved.version);
    }
  }
  // Later writes in this transaction recheck the exact PG-completed turn.
  item.source_version=String(saved.version);
}

function owner(store,key,id,item) {
  const role=key==='modes' ? store.conversations.get(id)?.character_id :
    key==='controls' || key==='relations' ? item.character_id : store.assets.get(id)?.character_id;
  if (!role || store.characters.get(role)?.account_id!==store.accountId ||
      (item.character_id && item.character_id!==role) || (item.account_id && item.account_id!==store.accountId)) throw conflict();
  return role;
}

async function flush(store) {
  const before=store.memoryV41Before;
  if (!before) return;
  const id=store.accountId;
  const p=store.memoryV41State.get(id);
  if (!p) throw conflict();
  const client=store.client;
  const changes=[];
  for (const key of maps) {
    for (const [k,v] of p[key]) {
      const old=before[key].get(k);
      if (!same(old,v)) changes.push({key,k,v,old});
    }
    for (const [k,old] of before[key]) if (!p[key].has(k)) changes.push({key,k,old});
  }
  if (!changes.length && same(header(p),header(before))) return;
  const values=[id,...header(p)];
  const saved=store.memoryV41Lock==null
    ? await client.query("INSERT INTO memory_v41_scope(account_id,grant_version,categories,category_grants,paused,revision,boundary,notice,clear_preview) "+
      "VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING lock_version",values)
    : await client.query("UPDATE memory_v41_scope SET grant_version=$2,categories=$3,category_grants=$4,paused=$5,revision=$6,boundary=$7,notice=$8,clear_preview=$9,"+
      "lock_version=lock_version+1 WHERE account_id=$1 AND lock_version=$10 RETURNING lock_version",[...values,store.memoryV41Lock]);
  if (!saved.rowCount) throw conflict();
  // Update the existing controls in one statement. Keep the row-level
  // ownership, compare-and-set and change notifications of the single path.
  const updates=changes.filter(x=>x.key==='controls' && x.old && x.v);
  if (updates.length>1) {
    const batch=updates.map(({k,v,old})=>({
      id:k,character_id:owner(store,'controls',k,v),before:old,after:v
    }));
    const result=await client.query(
      'UPDATE memory_v41_controls AS c SET payload=b.after '+
      'FROM jsonb_to_recordset($2::jsonb) AS b(id uuid,character_id uuid,before jsonb,after jsonb) '+
      'WHERE c.account_id=$1 AND c.character_id=b.character_id AND c.id=b.id AND c.payload=b.before',
      [id,JSON.stringify(batch)]);
    if(result.rowCount!==updates.length) throw conflict();
  }
  // Retire a stale edge before inserting its replacement under the active-edge unique index.
  changes.sort((a,b)=>Number(!a.old)-Number(!b.old));
  for (const {key,k,v,old} of changes) {
    if (key==='controls' && v && old && updates.length>1) continue;
    const name=table(key);
    let result;
    if (!v) {
      result=await client.query('DELETE FROM '+name+' WHERE account_id=$1 AND id=$2 AND payload=$3',[id,k,old]);
    } else {
      const values=[id,k,owner(store,key,k,v),v];
      result=old
        ? await client.query('UPDATE '+name+' SET payload=$4 WHERE account_id=$1 AND id=$2 AND character_id=$3 AND payload=$5',[...values,old])
        : await client.query('INSERT INTO '+name+'(account_id,id,character_id,payload) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',values);
    }
    if (result.rowCount!==1) throw conflict();
  }
  store.memoryV41Lock=number(saved.rows[0].lock_version);
  store.memoryV41Before=structuredClone(p);
}

async function persistRotation(store,before,row) {
  if (row.automatic_policy_version!=='v4.1' || row.state!=='ACTIVE' || before.state!=='ACTIVE' ||
      before.automatic_source_message_id===row.automatic_source_message_id || !row.automatic_source_message_id) return false;
  const p=store.memoryV41State?.get(store.accountId);
  const link=p?.evidence.get(row.asset_id);
  if (link?.category!=='Q2' || link.version!==row.version || row.version!==before.version+1 ||
      !scope.validStoredAsset(store,p,row)) throw conflict();
  const {rows}=await store.client.query("UPDATE relationship_assets SET automatic_source_message_id=$4,"+
    "display_text=$5,valid_until=$6,index_state='PENDING' WHERE account_id=$1 AND asset_id=$2 AND version=$3 "+
    "AND state='ACTIVE' AND deleted_at IS NULL RETURNING version",
    [store.accountId,row.asset_id,before.version,row.automatic_source_message_id,row.display_text,row.valid_until]);
  if (Number(rows[0]?.version)!==row.version) throw conflict();
  return true;
}

module.exports={ enabled:scope.enabled, load, flush, finishMessage, persistRotation };
