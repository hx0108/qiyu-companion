'use strict';

const { randomUUID } = require('node:crypto');
const scope = require('./memory-v41-scope');
const { blockedMemorySource } = require('./memory-reference-service');
const { withinAssetWindow } = require('./memory-validity');

// A relation may select a companion fact, never manufacture a new fact or
// confer permission to read either endpoint. Q6 -> Q3/Q5 is acyclic by type.
function parse(text) {
  const line = String(text || '').normalize('NFKC').trim().replace(/[。!]+$/u,'');
  const work = /^(?:上次|之前)?(?:我们|咱们|我和你)?一起(?:改|改了|修改|修改了)简历的?(第一段|第二段|项目经历)(?:就是|是)?为了([\p{L}\p{N}]{2,20})$/u.exec(line);
  if (work) return {kind:'WORKED_ON', checkpoint:work[1], goal:work[2]};
  const part = /^(?:我)?(?:准备|参加)?([\p{L}\p{N}]{2,20}面试)是(?:我的)?([\p{L}\p{N}]{2,20})目标的一部分$/u.exec(line);
  if (part) return {kind:'PART_OF', anchor:part[1].toLowerCase(), goal:part[2]};
  const reason = /^为了([\p{L}\p{N}]{2,20})[, ]我(?:在|正在)?准备([\p{L}\p{N}]{2,20}面试)$/u.exec(line);
  return reason && {kind:'STATED_REASON', anchor:reason[2].toLowerCase(), goal:reason[1]};
}

function supported(store,p,row,accountId,role,category) {
  return row?.account_id === accountId && row.character_id === role && !row.room_id && !row.activity_id &&
    row.automatic_policy_version === 'v4.1' && p.evidence.get(row.asset_id)?.category === category &&
    !blockedMemorySource(store,row) && scope.readableAsset(store,row);
}

function fits(row, info, target) {
  const v = row.value;
  if (!target) return row.type==='GOAL' && v?.goal === info.goal && v.stage==='ACTIVE' && v.semantic_domain==='REAL_LIFE';
  if (info.kind==='WORKED_ON') return row.type==='CHAT_MOMENT' && v?.semantic_domain==='CHAT_INTERACTION' &&
    v.activity==='REVISE_RESUME' && v.checkpoint===info.checkpoint;
  return v?.semantic_domain==='REAL_LIFE' && v.event?.anchor===info.anchor && v.event?.stage!=='CANCELLED';
}

function validSource(store,accountId,role,source,category) {
  if (source?.actor!=='USER' || !scope.permittedSource(store,accountId,role,source,'Q6') ||
      !scope.permittedSource(store,accountId,role,source,category)) return false;
  const m=store.messages.get(source.id);
  return !m.memory_turn.context_blocked && !m.memory_turn.v41.reported && !m.memory_turn.role_intro_derived &&
    !m.attachments?.length && !m.shared_dependencies?.length && (!m.safety_level || m.safety_level==='R0');
}

function collect(store, account, conversation, user) {
  if (store.memoryV41RelationsEnabled !== true) return;
  const info = parse(user.text);
  if (!info || user.conversation_id !== conversation.conversation_id || user.actor !== 'USER') return;
  const id=account.account_id, role=conversation.character_id;
  const p=scope.state(store,id);
  const current=scope.snapshot(store,account,conversation);
  if (!p || !current?.writable || !scope.sameScope(user.memory_turn?.v41,current)) return;
  const category=info.kind==='WORKED_ON' ? 'Q5':'Q3';
  const source={id:user.message_id,actor:'USER',version:String(user.version ?? user.source_version ?? 1)};
  if (store.messages.get(source.id)!==user || !validSource(store,id,role,source,category)) return;
  const rows=[...store.assets.values()];
  const roots=rows.filter(r=>fits(r,info,false) && supported(store,p,r,id,role,'Q6'));
  const children=rows.filter(r=>fits(r,info,true) && supported(store,p,r,id,role,category));
  if (roots.length !== 1 || children.length !== 1) return;
  const root=roots[0], child=children[0];
  const expires=Math.min(...[root.valid_until,child.valid_until,user.retention_expires_at,
    conversation.retention_expires_at].map(t=>new Date(t).getTime()));
  if (!(expires>Date.now())) return;
  const same=[...p.relations.values()].filter(r=>r.account_id===id && r.character_id===role &&
    r.kind===info.kind && r.from_id===root.asset_id && r.to_id===child.asset_id);
  // Replaying revoked evidence cannot reactivate a stopped link. A distinct
  // declaration also must not refresh a still usable edge or extend its TTL.
  if (same.some(r=>r.sources.some(s=>s.id===source.id && s.version===source.version))) return;
  for (const r of same) {
    if (!r.active) continue;
    if (r.from_version===root.version && r.to_version===child.version && r.version===1 &&
        r.valid_until && withinAssetWindow(r) && r.sources.length===1 &&
        validSource(store,id,role,r.sources[0],category)) return;
    r.active=false;
    r.version++;
  }
  const relation_id=randomUUID();
  p.relations.set(relation_id,{relation_id,account_id:id,character_id:role,kind:info.kind,version:1,active:true,
    from_id:root.asset_id,from_version:root.version,to_id:child.asset_id,to_version:child.version,
    sources:[source],valid_until:new Date(expires).toISOString()});
}

function expand(store,accountId,role,roots,allowed) {
  const p=scope.state(store,accountId);
  if (!p || p.paused || store.memoryV41RelationsEnabled!==true || !roots.length) return [];
  const available=new Map(allowed.map(r=>[r.asset_id,r]));
  const picked=new Map();
  const origins=new Map(roots.map(r=>[r.asset_id,r]));
  const counts=new Map();
  for (const [key,edge] of p.relations) {
    const root=origins.get(edge.from_id), child=available.get(edge.to_id);
    if (!root || !child || picked.has(edge.to_id) || edge.from_id===edge.to_id || edge.account_id!==accountId ||
        edge.character_id!==role || edge.active!==true || edge.relation_id!==key || edge.version!==1 ||
        !edge.valid_until || !withinAssetWindow(edge) || edge.from_version!==root.version ||
        edge.to_version!==child.version || edge.sources?.length!==1 || (counts.get(edge.from_id)||0)>=3) continue;
    const category=edge.kind==='WORKED_ON' ? 'Q5':'Q3';
    if (!supported(store,p,root,accountId,role,'Q6') || !supported(store,p,child,accountId,role,category) ||
        !validSource(store,accountId,role,edge.sources[0],category)) continue;
    const info=parse(store.messages.get(edge.sources[0].id).text);
    if (!info || info.kind!==edge.kind || !fits(root,info,false) || !fits(child,info,true)) continue;
    picked.set(child.asset_id,child);
    counts.set(edge.from_id,(counts.get(edge.from_id)||0)+1);
  }
  return [...picked.values()];
}

module.exports = { collect, expand };
