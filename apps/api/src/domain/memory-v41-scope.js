'use strict';

const { randomUUID,createHash } = require('node:crypto');
const { automaticAllowed } = require('./memory-turn');
const { retentionExpired, withinAssetWindow } = require('./memory-validity');

const categories = Object.freeze(['Q1','Q2','Q3','Q4','Q5','Q6','Q7','Q8']);
const tiers=new Map([['internal',0],['1%',1],['10%',10],['50%',50],['100%',100]]);
const csv=value=>value?.trim()?value.split(',').map(x=>x.trim()):[];

// The server selects the cohort. No request header, token or model decision
// assigns users, expands consent or enables an optional provider.
function rollout(env=process.env) {
  if(env.QIYU_MEMORY_V41_MODE!=='rollout')return null;
  const stage=env.QIYU_MEMORY_V41_STAGE,version=env.QIYU_MEMORY_V41_POLICY_VERSION;
  const accounts=csv(env.QIYU_MEMORY_V41_ACCOUNTS);
  const writes=csv(env.QIYU_MEMORY_V41_WRITE_CATEGORIES);
  const features=csv(env.QIYU_MEMORY_V41_FEATURES);
  if(!tiers.has(stage) || typeof version!=='string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(version) ||
     (stage==='internal' && !accounts.length) || accounts.some(k=>!/^[a-zA-Z0-9_-]{1,100}$/.test(k)) ||
     writes.some(k=>!categories.includes(k)) || features.some(k=>!['PROMPT','FEEDBACK'].includes(k)) ||
     [writes,accounts,features].some(xs=>xs.length!==new Set(xs).size))return null;
  return {stage,accounts,writes,features,policy:[version,stage,writes.slice().sort().join(','),features.slice().sort().join(',')].join('|')};
}
function categoryEnabled(category) {
  return process.env.QIYU_MEMORY_V41_MODE!=='rollout' || !!rollout()?.writes.includes(category);
}

// An operational stop cannot grant access or undo a user restriction. Include
// the mask in admission snapshots so pending work cannot outlive a change.
const stops = Object.freeze({WRITE:1,PROMPT:2,FEEDBACK:4,VECTOR:8,RELATIONS:16,ALL:31});
function suspendedFeatures() {
  const raw=process.env.QIYU_MEMORY_V41_SUSPEND;
  let mask=0;
  if (process.env.QIYU_MEMORY_V41_MODE==='rollout') {
    const plan=rollout();
    if(!plan)return stops.ALL;
    if(!plan.writes.length)mask|=stops.WRITE;
    if(!plan.writes.includes('Q7') || !plan.features.includes('PROMPT'))mask|=stops.PROMPT;
    if(!plan.writes.includes('Q8') || !plan.features.includes('FEEDBACK'))mask|=stops.FEEDBACK;
    mask|=stops.RELATIONS|stops.VECTOR;
  }
  if(!raw)return mask;
  for (const value of raw.split(',')) {
    const name=value.trim().toUpperCase();
    mask |= Object.hasOwn(stops,name) ? stops[name] : stops.ALL;
  }
  return mask;
}
function suspended(name) {return Boolean(suspendedFeatures() & stops[name]);}

function enabled(accountId, env = process.env) {
  if(env.QIYU_MEMORY_V41_MODE==='rollout') {
    const plan=rollout(env);
    if(!plan || typeof accountId!=='string' || !accountId.trim())return false;
    if(plan.accounts.includes(accountId))return true;
    if(plan.stage==='internal')return false;
    const bucket=createHash('sha256').update('qiyu.memory.v4.1\0').update(accountId).digest().readUInt32BE(0)%100;
    return bucket<tiers.get(plan.stage);
  }
  return env.QIYU_MEMORY_V41_MODE === 'isolated' && !!accountId &&
    (env.QIYU_MEMORY_V41_ACCOUNTS || '').split(',').some(id => id.trim() === accountId);
}

// Removing an account from an experiment must not remove its controls.
// When the full reader is unavailable, supply no history to the legacy path.
function dormant(store,id) {
  return !!id && (store.memoryV41GuardedId===id || store.memoryV41State?.has(id)===true) && !enabled(id);
}

function error(status, code, message) {
  return Object.assign(new Error(message), { status, code, expose: true, retryable: false });
}

function state(store, id) {
  if (!enabled(id)) return null;
  // PostgreSQL requests may only participate with an explicitly loaded snapshot.
  if (store.client && !store.memoryV41Loaded) throw error(503, 'MEMORY_SCOPE_UNAVAILABLE', '记忆状态暂时不可核实');
  store.memoryV41State ??= new Map();
  if (!store.memoryV41State.has(id)) store.memoryV41State.set(id, initialState());
  return store.memoryV41State.get(id);
}

function initialState() {
  return {
    grant: 0, categories: [], categoryGrants: {}, paused: false, revision: 0, boundary: 0,
    modes: new Map(), evidence: new Map(), controls: new Map(), continuations: new Map(),
    attempts: new Map(), relations: new Map()
  };
}

function preference(store, account, issue = false) {
  const p = state(store, account.account_id);
  const version = Number(account.automatic_memory_preference_version || 0);
  const data = { enabled: automaticAllowed(account), source: account.automatic_memory_preference_source || 'DEFAULT', version };
  if (!p) return data;
  const policy=rollout()?.policy;
  if (issue && (!p.notice || p.notice.version !== version || p.notice.policy!==policy || p.notice.expires <= Date.now())) {
    p.notice = { token: randomUUID(), version, expires: Date.now() + 600000,...(policy?{policy}:{}) };
  }
  return { ...data, scope_version: 'v4.1', read_paused: p.paused, allowed_categories: p.categories.slice(),
    available_categories: categories.filter(c=>categoryEnabled(c)||p.categories.includes(c)), control_revision: p.revision, capabilities:['clear','controls'],
    ...(issue ? { scope_token: p.notice.token } : {}) };
}

// Only accept client intent. Receipts, account identity, and resulting states
// come from the stored evidence and the authenticated request.
function requireFields(body, allowed) {
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).some(key => !allowed.includes(key))) {
    throw error(400, 'VALIDATION_ERROR', '记忆请求包含不支持的字段');
  }
}

function setPreference(store, account, body) {
  requireFields(body,['enabled','expected_version','scope_token','scope_version','categories','read_paused']);
  const p = state(store, account.account_id);
  const current = Number(account.automatic_memory_preference_version || 0);
  const grant = ['scope_version', 'categories', 'scope_token'].some(k => Object.hasOwn(body, k));
  const pause = Object.hasOwn(body, 'read_paused');
  if ((grant || pause) && body.expected_version !== current) {
    throw error(409, 'VERSION_CONFLICT', '记忆范围已变化，请刷新后重试');
  }
  if (pause && typeof body.read_paused !== 'boolean') throw error(400, 'VALIDATION_ERROR', '暂停状态无效');
  if (grant) {
    if (body.scope_version !== 'v4.1' || !body.enabled || !p.notice || p.notice.version !== current ||
        p.notice.policy!==rollout()?.policy || p.notice.token !== body.scope_token || p.notice.expires <= Date.now()) {
      throw error(409, 'MEMORY_SCOPE_CHANGED', '请查看最新记忆范围');
    }
    if (!Array.isArray(body.categories) || !body.categories.length ||
        body.categories.some(c => !categories.includes(c) || (!categoryEnabled(c) && !p.categories.includes(c))) ||
        new Set(body.categories).size !== body.categories.length) {
      throw error(400, 'VALIDATION_ERROR', '请选择有效的记忆范围');
    }
    p.grant++;
    p.categoryGrants = Object.fromEntries(body.categories.map(q => [q,
      p.categories.includes(q) ? (p.categoryGrants?.[q] ?? p.grant-1) : p.grant]));
    if (!body.categories.includes('Q7')) for (const task of p.continuations.values()) closeOpportunity(task);
    p.categories = [...body.categories];
    p.boundary++;
  }
  if (pause && p.paused !== body.read_paused) {
    p.paused = body.read_paused;
    p.boundary++;
  }
  p.revision++;
  delete p.notice;
  account.automatic_memory_enabled = body.enabled;
  account.automatic_memory_preference_source = 'USER';
  account.automatic_memory_preference_version = current + 1;
  return preference(store, account);
}

function setMode(store, account, conversation, body) {
  requireFields(body,['mode','expected_version']);
  const p = state(store, account.account_id);
  const key = conversation.conversation_id;
  const current = p.modes.get(key) || { version: 0, mode: 'RESUME' };
  if (!['RESUME','TEMPORARY'].includes(body?.mode)) throw error(400, 'VALIDATION_ERROR', '会话模式无效');
  if (body.expected_version !== current.version) throw error(409, 'VERSION_CONFLICT', '会话模式已变化');
  if (current.mode === body.mode) return current;
  const next = { mode: body.mode, version: current.version + 1 };
  p.modes.set(key, next);
  p.revision++;
  return next;
}

function snapshot(store, account, conversation) {
  if (dormant(store,account.account_id)) return {
    dormant:true,readable:false,writable:false,grant:0,
    character_id:conversation.character_id,character_version:store.characters.get(conversation.character_id)?.version
  };
  const p = state(store, account.account_id);
  if (!p) return null;
  const c = store.characters.get(conversation.character_id);
  const mode = p.modes.get(conversation.conversation_id);
  const rolePaused = [...p.controls.values()].some(item=>item.active && item.kind==='ROLE_PAUSE' && item.character_id===conversation.character_id);
  const readable = !rolePaused && !p.paused && mode?.mode !== 'TEMPORARY' && c?.status === 'ACTIVE' && !c.deleted_at &&
    c.account_id === account.account_id && account.account_status === 'OPEN';
  const stopped=suspendedFeatures();
  const plan=rollout();
  return { grant: p.grant, revision: p.revision, boundary: p.boundary, interval: mode?.version ?? 0,
    ...(plan?{policy:plan.policy,write_categories:plan.writes}:{}),
    ...(stopped ? { stopped } : {}),
    character_id: conversation.character_id, character_version: c?.version, readable,
    writable: readable && p.grant > 0 && !(stopped & stops.WRITE) && automaticAllowed(account) };
}

// A legacy opt-in only covers ordinary turns before the expanded grant.
// Pauses and temporary sessions also apply to old writers and their queues.
function allowsLegacyWrite(interval) {
  return !interval || (!interval.grant && interval.readable === true && !interval.reported && !(interval.stopped & stops.WRITE));
}

function sameScope(stamp, current) {
  return Boolean(stamp && current && stamp.grant === current.grant && stamp.revision === current.revision &&
    stamp.stopped === current.stopped && stamp.dormant===current.dormant && stamp.policy===current.policy &&
    stamp.interval === current.interval && stamp.boundary === current.boundary && stamp.character_id === current.character_id &&
    stamp.character_version === current.character_version && stamp.readable === current.readable);
}

function sameInterval(message, current) {
  const old = message.memory_turn?.v41;
  return !current.dormant && !old?.dormant && (old?.interval ?? 0) === current.interval && (old?.boundary ?? 0) === current.boundary &&
    !message.memory_turn?.context_blocked;
}

function permittedSource(store, accountId, characterId, source, category) {
  return validStoredSource(store,state(store,accountId),accountId,characterId,source,category);
}

// Deletion can preserve an independent proof while an account is outside the
// rollout. This checks the stored grant, never permission to read or publish.
function validStoredSource(store, p, accountId, characterId, source, category) {
  if (!p || p!==store.memoryV41State?.get(accountId)) return false;
  const message = store.messages.get(source.id);
  const c = message && store.conversations.get(message.conversation_id);
  if (!message || !c || c.character_id !== characterId || c.account_id !== accountId ||
      c.status === 'DELETED' || c.deleted_at || retentionExpired(c) || retentionExpired(message) ||
      message.memory_refused || message.memory_revoked_at || message.revoked_at || message.deleted_at ||
      !message.memory_turn?.completed || !message.memory_turn.v41?.writable ||
      message.actor !== source.actor || String(message.version ?? message.source_version ?? 1) !== source.version) return false;
  const grant = message.memory_turn.v41.grant;
  const permitted=message.memory_turn.v41.write_categories;
  if(permitted!==undefined && (!Array.isArray(permitted)||!permitted.includes(category)))return false;
  return p.categories.includes(category) && Number.isSafeInteger(grant) && grant > 0 &&
    grant >= (p.categoryGrants?.[category] ?? p.grant) && grant <= p.grant;
}

function closeOpportunity(task) {
  if (task && task.opportunity !== 'CLOSED') {
    task.opportunity = 'CLOSED';
    task.revision++;
  }
}

function restrictions(p, row) {
  if(!p.controls.size)return [];
  const {matchesTopicControl}=require('./memory-v41-query');
  return [...p.controls.values()].filter(c => c.active && row.character_id === c.character_id &&
    (c.kind==='ROLE_PAUSE' || (c.asset_id && c.asset_id === row.asset_id) || matchesTopicControl(c,row)));
}

function suppressed(store, row, action = 'READ') {
  if (row && dormant(store,row.account_id))return true;
  const p = row && state(store,row.account_id);
  if (!p) return false;
  return p.paused || restrictions(p,row).some(c => c.kind !== 'NO_PROMPT' || action === 'PROMPT');
}

function readableAsset(store,row) {
  if (!row || suppressed(store,row)) return false;
  return row.automatic_policy_version !== 'v4.1' || (enabled(row.account_id) && eligibleTyped(store,row));
}

function eligibleTyped(store, row) {
  return validStoredAsset(store,state(store,row.account_id),row);
}

function validStoredAsset(store, p, row) {
  const link = p?.evidence.get(row.asset_id);
  if (!link || link.version !== row.version || !link.sources.length || row.state !== 'ACTIVE' || row.deleted_at ||
      !withinAssetWindow(row) || !p.categories.includes(link.category) || link.character_id !== row.character_id) return false;
  return link.sources.every(s => validStoredSource(store, p, row.account_id, row.character_id, s, link.category));
}

module.exports = { enabled, rollout, categoryEnabled, dormant, suspended, state, preference, requireFields, setPreference, setMode, snapshot, allowsLegacyWrite, sameScope, sameInterval,
  initialState, validStoredSource, validStoredAsset, permittedSource, eligibleTyped, suppressed, readableAsset, restrictions, closeOpportunity, error };
