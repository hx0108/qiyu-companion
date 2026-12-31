'use strict';

const { createHash } = require('node:crypto');
const { invalidateAssetEmbedding } = require('./asset-embedding-worker');
const { cancelConversationSummaryJobs } = require('./conversation-summary-worker');
const { clearExpiredMessageMemoryLinks } = require('./memory-reference-service');
const { normalizeFact, sameFact } = require('./memory-fact-controls');
const { withoutConversation } = require('./memory-v41-reinforcement');
const { BACKUP_RETENTION_DAYS, deletionReceipt, registerDeletionTargets, completeDeletionTarget } = require('./deletion-orchestration');

const RECEIPT = 'qiyu-memory-deletion-v2';
const VECTOR = 'RELATIONSHIP_ASSET_EMBEDDINGS';
const scopes = new Set(['RELATIONSHIP_ASSET', 'LIFE_EVENT', 'CONVERSATION']);
const values = map => [...(map?.values() || [])];

function fail(status, code, message) {
  throw Object.assign(new Error(message), { status, code, expose: true });
}

// Resolve dependencies before removing any source pointers. Similar titles
// never establish a link between two events.
function resolveScope(store, account, scope, id, ledger = null) {
  const root = { RELATIONSHIP_ASSET: store.assets, LIFE_EVENT: store.lifeEvents, CONVERSATION: store.conversations }[scope]?.get(id);
  if (!scopes.has(scope) || !root || root.account_id !== account.account_id) fail(404, 'RESOURCE_NOT_FOUND', '删除对象不存在');
  const owned = item => item.account_id === account.account_id && item.character_id === root.character_id;
  const assets = values(store.assets).filter(owned);
  const events = values(store.lifeEvents).filter(owned);
  const candidates = values(store.candidates).filter(owned);
  const byConversation = scope === 'CONVERSATION';
  const messages = byConversation ? values(store.messages).filter(m => m.conversation_id === id) : [];
  const messageIds = new Set(messages.map(m => m.message_id));
  const candidateIds = new Set(candidates.filter(c => messageIds.has(c.source_message_id)).map(c => c.candidate_id));
  const memory = store.memoryV41State?.get(account.account_id);
  if (store.memoryV41GuardedId===account.account_id && !memory) {
    fail(503,'MEMORY_SCOPE_UNAVAILABLE','记忆删除范围暂时不可核实');
  }
  const assetIds = new Set();
  const eventIds = new Set();
  if (scope === 'RELATIONSHIP_ASSET') assetIds.add(id);
  if (scope === 'LIFE_EVENT') eventIds.add(id);
  for (const target of ledger?.targets || []) {
    if (target.account_id && target.account_id !== account.account_id) continue;
    if (target.deletion_job_id && target.deletion_job_id !== ledger.deletion_job_id) continue;
    if (target.target_type === 'RELATIONSHIP_ASSET') assetIds.add(target.target_ref);
    if (target.target_type === 'LIFE_EVENT') eventIds.add(target.target_ref);
  }
  for (const event of events) {
    if (eventIds.has(event.event_id) || messageIds.has(event.source_message_id)) assetIds.add(event.current_asset_id);
  }
  const fact = byConversation ? null : normalizeFact(scope === 'LIFE_EVENT' ? store.assets.get(root.current_asset_id) : root);
  const retainedProofs = new Map();
  for (const asset of assets) {
    const evidence = memory?.evidence.get(asset.asset_id);
    if (byConversation && !assetIds.has(asset.asset_id)) {
      const update=withoutConversation(store,asset,evidence,messageIds);
      if (update) {
        retainedProofs.set(asset.asset_id,update);
        continue;
      }
    }
    if ((byConversation && evidence?.sources.some(s=>messageIds.has(s.id))) ||
        messageIds.has(asset.automatic_source_message_id) || candidateIds.has(asset.source_candidate_id) ||
        (fact && sameFact(fact, normalizeFact(asset)))) assetIds.add(asset.asset_id);
  }
  // Include earlier revisions. A later independent fact is not a dependent
  // merely because it superseded a record in the deleted conversation.
  const predecessors = new Map();
  for (const asset of assets) {
    if (!asset.superseded_by) continue;
    if (!predecessors.has(asset.superseded_by)) predecessors.set(asset.superseded_by, []);
    predecessors.get(asset.superseded_by).push(asset.asset_id);
  }
  for (const assetId of assetIds) {
    for (const parent of predecessors.get(assetId) || []) assetIds.add(parent);
  }
  for (const asset of assets) {
    if (!assetIds.has(asset.asset_id)) continue;
    if (asset.source_candidate_id) candidateIds.add(asset.source_candidate_id);
    if (asset.automatic_source_message_id) messageIds.add(asset.automatic_source_message_id);
    if (!byConversation) for (const other of memory?.evidence.get(asset.asset_id)?.alternatives || []) messageIds.add(other.id);
  }
  for (const event of events) {
    if (assetIds.has(event.current_asset_id)) eventIds.add(event.event_id);
  }
  for (const candidate of candidates) {
    if (candidateIds.has(candidate.candidate_id) || assetIds.has(candidate.v3_revision?.asset_id) ||
        (fact && sameFact(fact, normalizeFact(candidate)))) {
      candidateIds.add(candidate.candidate_id);
      if (candidate.source_message_id) messageIds.add(candidate.source_message_id);
    }
  }
  const linkedEvents = events.filter(e => eventIds.has(e.event_id));
  const related = memory ? [...memory.relations.values()].filter(edge => edge.active &&
    edge.character_id === root.character_id && (assetIds.has(edge.from_id) || assetIds.has(edge.to_id) ||
    edge.sources?.some(s=>messageIds.has(s.id)))) : [];
  if (memory) for (const target of assetIds) {
    const local = memory.attempts.get(target);
    if (local?.message_id) messageIds.add(local.message_id);
  }
  for (const event of linkedEvents) if (event.source_message_id) messageIds.add(event.source_message_id);
  const linked = item => item.account_id === account.account_id && eventIds.has(item.event_id);
  return {
    root, messages, messageIds, assetIds, eventIds, events: linkedEvents, memory, related, retainedProofs,
    candidates: candidates.filter(c => candidateIds.has(c.candidate_id)),
    assets: assets.filter(a => assetIds.has(a.asset_id)),
    followups: values(store.followupJobs).filter(j => linked(j) && ['PENDING', 'LEASED', 'READY'].includes(j.state)),
    grants: values(store.followupGrants).filter(g => linked(g) && g.state === 'ACTIVE'),
    plans: values(store.companionPlans).filter(linked),
    retained: {
      assets: assets.filter(a => a.state === 'ACTIVE' && !assetIds.has(a.asset_id)).length,
      life_events: events.filter(e => !e.deleted_at && !eventIds.has(e.event_id)).length
    }
  };
}

function memoryDeletionImpact(store, account, scope, id) {
  const data = resolveScope(store, account, scope, id);
  const parts = [account.account_id, account.revocation_epoch, data.root.character_id, scope, id, data.retained];
  const roleData=store.roleCreation || store.roleCreationAccounts?.get(account.account_id);
  const intro=scope==='CONVERSATION' && roleData
    ? [...roleData.intro.values()].filter(i=>i.account_id===account.account_id && i.conversation_id===id &&
      !i.revoked_at && Date.parse(i.expires_at)>Date.now()).map(i=>i.id).sort() : [];
  if(intro.length) parts.push(intro);
  if (data.memory) {
    if (data.retainedProofs.size) parts.push([...data.retainedProofs.keys()].map(id=>[id,data.memory.evidence.get(id)]).sort());
    parts.push(data.memory.revision, data.related.map(r=>[r.relation_id,r.version]).sort(),
      [...data.assetIds].map(id=>[id,data.memory.evidence.get(id),data.memory.continuations.get(id)?.revision,
        data.memory.attempts.get(id)?.outcome]).sort());
  }
  for (const [type, key] of Object.entries({ messages: 'message_id', candidates: 'candidate_id', assets: 'asset_id',
    events: 'event_id', followups: 'job_id', grants: 'grant_id', plans: 'plan_id' })) {
    parts.push(data[type].map(item => [item[key], item.version ?? item.source_version, item.state || item.status, item.deleted_at]).sort());
  }
  return {
    scope, target_id: id, impact_version: createHash('sha256').update(JSON.stringify(parts)).digest('hex'),
    affected: { messages: data.messages.length, ...(data.memory?{relations:data.related.length,
      continuations:[...data.assetIds].filter(id=>data.memory.continuations.has(id)).length}:{}),
      ...(intro.length?{intro_items:intro.length}:{}), candidates: data.candidates.length, assets: data.assets.length,
      life_events: data.events.length, followups: data.followups.length, plans: data.plans.length },
    retained: data.retained, history_visible: scope !== 'CONVERSATION'
  };
}

function assertMemoryDeletionImpact(store, account, scope, id, expected) {
  if (expected === undefined) return;
  if (memoryDeletionImpact(store, account, scope, id).impact_version !== expected) {
    fail(409, 'DELETION_IMPACT_CHANGED', '删除范围已变化，请重新确认');
  }
}

function filterRevokedMessages(store, accountId, characterId, messages) {
  return messages.filter(message => !message.memory_revoked_at);
}

function revokeMessages(store, data, now) {
  const affected = new Set(data.messageIds);
  const sharedSourceIds = new Set();
  if (data.memory && !data.root.conversation_id) {
    // One utterance may contain two independently stated facts. Prohibit
    // reusing its raw text without revoking the unrelated structured value.
    for (const [id,link] of data.memory.evidence) {
      const row=store.assets.get(id);
      if (row?.state!=='ACTIVE' || row.account_id!==data.root.account_id ||
          row.character_id!==data.root.character_id || data.assetIds.has(id) ||
          (!['Q1','Q2'].includes(link.category) && link.independent!==true)) continue;
      if (affected.has(row.automatic_source_message_id)) sharedSourceIds.add(row.automatic_source_message_id);
      for (const source of link.alternatives || []) if (affected.has(source.id)) sharedSourceIds.add(source.id);
    }
  }
  const conversations = new Set();
  const echoes = new Set(data.events.map(event => event.title).filter(Boolean));
  const facts = new Map();
  for (const asset of data.assets) {
    const sourceId = asset.automatic_source_message_id || store.candidates.get(asset.source_candidate_id)?.source_message_id;
    const source = store.messages.get(sourceId);
    if (source?.text?.length > 1) echoes.add(source.text);
    const fact = normalizeFact(asset);
    if (fact) {
      if (!facts.has(fact.key)) facts.set(fact.key, new Set());
      facts.get(fact.key).add(fact.value);
      if (fact.value.length > 1) echoes.add(fact.value);
    }
    if (asset.display_text) echoes.add(asset.display_text);
  }
  for (const ref of values(store.messageMemoryRefs)) {
    if (ref.account_id !== data.root.account_id || ref.character_id !== data.root.character_id) continue;
    if (ref.refs_json?.refs?.some(item => {
      if (item.kind !== 'ASSET') return item.kind === 'LIFE_EVENT' && data.eventIds.has(item.id);
      if (data.assetIds.has(item.id)) return true;
      // A surviving Q2 card may have switched sources before this pass.
      // Its historical references identify the card version, not the source.
      // Revoke only stale replies for cards affected by this deletion.
      return data.retainedProofs?.has(item.id) && item.version !== store.assets.get(item.id)?.version;
    })) affected.add(ref.message_id);
  }
  // Legacy messages can predate reference snapshots. Match exact echoes only
  // for model-use suppression, never as an authority to erase source chats.
  if (echoes.size || facts.size) {
    for (const message of store.messages.values()) {
      const conversation = store.conversations.get(message.conversation_id);
      if (conversation?.account_id !== data.root.account_id || conversation.character_id !== data.root.character_id ||
          message.memory_revoked_at || affected.has(message.message_id) || !message.text) continue;
      if (message.actor === 'ASSISTANT') {
        for (const echo of echoes) {
          if (message.text.includes(echo)) { affected.add(message.message_id); break; }
        }
      } else if (!data.root.conversation_id && facts.size) {
        const fact = normalizeFact(message.text);
        if (fact && facts.get(fact.key)?.has(fact.value)) affected.add(message.message_id);
      }
    }
  }
  // For legacy assistant messages without reliable provenance, discard the
  // remainder of the affected conversation's assistant history, not its UI.
  const cutoffs = new Map();
  for (const id of affected) {
    const source = store.messages.get(id);
    if (source) cutoffs.set(source.conversation_id, Math.min(cutoffs.get(source.conversation_id) ?? Infinity, Date.parse(source.created_at) || 0));
  }
  for (const message of store.messages.values()) {
    const conversation = store.conversations.get(message.conversation_id);
    if (!conversation || conversation.account_id !== data.root.account_id || conversation.character_id !== data.root.character_id) continue;
    const cutoff = cutoffs.get(message.conversation_id);
    const linked = message.memory_turn?.source_id && affected.has(message.memory_turn.source_id);
    const derived = message.actor === 'ASSISTANT' && (linked || ((!data.memory || !message.memory_turn?.v41) &&
      cutoff !== undefined && (Date.parse(message.created_at) || 0) >= cutoff));
    if (!affected.has(message.message_id) && !derived) continue;
    conversations.add(message.conversation_id);
    affected.add(message.message_id);
    if (sharedSourceIds.has(message.message_id)) {
      message.memory_turn={...message.memory_turn,context_blocked:true};
      continue;
    }
    if (!message.memory_revoked_at) store.messages.set(message.message_id, { ...message, memory_revoked_at: now });
  }
  if (data.root.conversation_id) conversations.add(data.root.conversation_id);
  for (const [id, summary] of store.conversationSummaries) {
    if (conversations.has(summary.conversation_id)) store.conversationSummaries.set(id, Object.freeze({
      ...summary, state: 'INVALIDATED', invalidated_at: summary.invalidated_at || now, text: ''
    }));
  }
  for (const id of conversations) cancelConversationSummaryJobs(store, id, now);
  for (const [id, job] of store.lifeEventExtractionJobs) {
    if (job.account_id === data.root.account_id && affected.has(job.message_id) && ['PENDING', 'PROCESSING'].includes(job.state)) {
      store.lifeEventExtractionJobs.set(id, { ...job, state: 'CANCELLED', completed_at: now, last_error: 'memory revoked' });
    }
  }
  // Keep the request hash and key to prevent duplicate billing. A retry can
  // return the prior receipt or a tombstone, never cached revoked content.
  const candidates = new Set(data.candidates.map(c => c.candidate_id));
  for (const [key, item] of store.idempotency) {
    const [owner, method] = key.split(':', 2);
    const body = item.result?.body;
    if (owner !== data.root.account_id || method === 'DELETE' || !body || body.deletion_job) continue;
    const matches = [body.user_message, body.assistant_message, body.message].some(m => m && affected.has(m.message_id)) ||
      candidates.has(body.candidate?.candidate_id) || candidates.has(body.memory_candidate?.candidate_id) ||
      data.assetIds.has(body.asset?.asset_id) || data.eventIds.has(body.event?.event_id);
    if (matches) store.idempotency.set(key, { bodyHash: item.bodyHash, result: { status: 410, body: {
      error: { code: 'CONTENT_REVOKED', message: '原响应的消息来源已失效', retryable: false, details: {} }
    } } });
  }
}

// A clear can target legacy candidates even when there is no asset to delete.
// Invalidate the same generation inputs and idempotency receipts as deletion
// does, without claiming that the original conversation was erased.
function revokeCandidateSources(store,account,candidates,now) {
  const groups=new Map();
  for(const c of candidates) {
    if(c.deleted_at || c.account_id!==account.account_id)continue;
    if(!groups.has(c.character_id))groups.set(c.character_id,[]);
    groups.get(c.character_id).push(c);
  }
  if(!groups.size)return;
  account.revocation_epoch=Number(account.revocation_epoch||0)+1;
  for(const [character_id,items] of groups){
    const messageIds=new Set();
    for(const item of items) {
      const source=store.messages.get(item.source_message_id);
      const c=source && store.conversations.get(source.conversation_id);
      if(c?.account_id===account.account_id && c.character_id===character_id)messageIds.add(source.message_id);
    }
    revokeMessages(store,{root:{account_id:account.account_id,character_id},messageIds,candidates:items,
      assets:[],events:[],assetIds:new Set(),eventIds:new Set(),memory:store.memoryV41State?.get(account.account_id)},now);
  }
}

function findJob(store, accountId, scope, id) {
  const targetType = { CONVERSATION: 'MESSAGES', LIFE_EVENT: 'LIFE_EVENT', RELATIONSHIP_ASSET: 'RELATIONSHIP_ASSET' }[scope];
  for (const target of store.deletionTargets.values()) {
    if (target.account_id !== accountId || target.target_type !== targetType || target.target_ref !== id) continue;
    const job = store.deletionJobs.get(target.deletion_job_id);
    if (job?.account_id === accountId && scopes.has(job.scope) && job.state !== 'CANCELLED') return job;
  }
}

function refreshProgress(store, job) {
  const targets = values(store.deletionTargets).filter(t => t.deletion_job_id === job.deletion_job_id);
  const failed = targets.some(t => t.state === 'FAILED');
  const pending = targets.some(t => t.state !== 'COMPLETED');
  const review = targets.some(t => t.last_error_code === 'AUDIT_BODY_REVIEW_REQUIRED');
  job.state = failed ? 'FAILED' : pending ? 'IN_PROGRESS' : 'COMPLETED';
  job.physical_cleanup_state = failed ? 'PARTIAL_CLEANUP_FAILED' : review ? 'NEEDS_REVIEW' :
    pending ? 'PENDING_CLEANUP_WORKER' : store.assetEmbeddingWritesDeferred ? 'PRODUCTION_CLEANUP_COMPLETED' : 'ROWS_CLEANED_INLINE';
  job.note = failed ? '已停用，部分清理失败。' : review ? '已停用，审计记录的清理范围待核实。' :
    pending ? '已停用，相关数据正在清理。' : store.assetEmbeddingWritesDeferred ? '已核实本次清理范围。' : '已清理本地派生内容，保留防止重新生成的控制记录。';
  // Existing clients consume the vector shorthand as well as the full receipt.
  job.targets = targets.map(target => {
    if (target.target_type !== VECTOR) return { type: target.target_type, state: target.state };
    const proof = target.provider_receipt ? JSON.parse(target.provider_receipt) : null;
    return { type: 'VECTOR_INDEX', state: target.state === 'PENDING' ? 'PENDING_WORKER_CLEANUP' :
      proof?.vector_state === 'REMOVED' ? 'INVALIDATED' : proof?.vector_state || target.state, cancelled_jobs: proof?.cancelled_jobs || 0 };
  });
}

function deleteMemory({ store, account, scope, id, now = new Date(), ledger = null }) {
  const data = resolveScope(store, account, scope, id, ledger);
  const prior = ledger ? store.deletionJobs.get(ledger.deletion_job_id) : findJob(store, account.account_id, scope, id);
  if (prior && (prior.account_id !== account.account_id || (ledger && prior.scope !== scope))) fail(409, 'INVALID_DELETION_SCOPE', '删除任务归属不一致');
  const disabled = Boolean(data.root.deleted_at || data.root.state === 'DELETED' || data.root.status === 'DELETED');
  if (prior && disabled && !ledger) return { deletion_job: prior, deletion_receipt: deletionReceipt(store, prior) };
  const timestamp = now.toISOString();
  if (!disabled || data.events.some(e => !e.deleted_at) || data.assets.some(a => a.state !== 'DELETED')) account.revocation_epoch += 1;
  if (ledger) account.revocation_epoch = Math.max(account.revocation_epoch, Number(ledger.revocation_epoch) || 0);
  const job = prior || {
    deletion_job_id: ledger?.deletion_job_id || store.next('del'), account_id: account.account_id, scope,
    asset_id: scope === 'RELATIONSHIP_ASSET' ? id : data.root.current_asset_id || null,
    ...(scope === 'LIFE_EVENT' ? { event_id: id } : {}),
    ...(scope === 'CONVERSATION' ? { conversation_id: id } : {}),
    created_at: timestamp, revocation_epoch: account.revocation_epoch, state: 'ONLINE_DISABLED'
  };
  job.receipt_version = RECEIPT;
  job.online_disabled_at ||= ledger?.online_disabled_at || timestamp;
  job.backup_deadline ||= ledger?.backup_deadline || new Date(Date.parse(job.online_disabled_at) + BACKUP_RETENTION_DAYS * 86400000).toISOString();
  store.deletionJobs.set(job.deletion_job_id, job);
  const targets = new Map(values(store.deletionTargets).filter(t => t.deletion_job_id === job.deletion_job_id).map(t => [t.target_type + '/' + t.target_ref, t]));
  function register(type, ref, evidence, review = false) {
    const key = type + '/' + ref;
    const target = targets.get(key) || registerDeletionTargets(store, job, [{ target_type: type, target_ref: ref }], timestamp)[0];
    if (review || !evidence) {
      target.state = 'PENDING';
      target.last_error_code = review ? 'AUDIT_BODY_REVIEW_REQUIRED' : null;
      target.provider_receipt = null;
    } else if (target.state !== 'COMPLETED') completeDeletionTarget(store, job, type, ref, { ...evidence, completed_at: timestamp }, timestamp);
    targets.set(key, target);
  }
  const deferred = store.assetEmbeddingWritesDeferred === true;
  if (data.memory) {
    for (const [key,update] of data.retainedProofs) if (!data.assetIds.has(key)) update();
    for (const edge of data.related) {
      edge.active=false;
      edge.version++;
    }
    for (const target of data.assetIds) {
      const task=data.memory.continuations.get(target);
      if (task) {
        task.task='CANCELLED';
        task.opportunity='CLOSED';
        task.revision++;
      }
      const evidence=data.memory.evidence.get(target);
      // A previous correction has its own immutable stop receipt. Deletion
      // is recorded on the asset and ledger, never by rewriting that receipt.
      if (evidence) evidence.stopped ??= 'DELETED';
      for (const c of data.memory.controls.values()) if (c.asset_id===target && c.active) {
        c.active=false;
        c.version++;
      }
    }
    data.memory.revision++;
  }
  revokeMessages(store, data, timestamp);
  let followup, plans;
  for (const event of data.events) {
    const result = require('./life-event-service').disableLifeEvent({ store, event, now });
    if (event.event_id === id) { followup = result.followup; plans = result.plans; }
    register('LIFE_EVENT', event.event_id, { projection_redacted: true }, deferred);
  }
  for (const candidate of data.candidates) {
    candidate.state = 'DELETED';
    candidate.deleted_at ||= timestamp;
    if (!deferred) { candidate.normalized_value = {}; candidate.display_text = ''; }
  }
  for (const asset of data.assets) {
    asset.state = 'DELETED';
    asset.deleted_at ||= timestamp;
    const cleanup = invalidateAssetEmbedding(store, asset.asset_id, 'memory revoked', timestamp);
    if (!deferred) {
      const fact = normalizeFact(asset);
      asset.value = fact ? { fact_key: fact.key, fact_value: fact.value } : {};
      asset.display_text = '';
    }
    register('RELATIONSHIP_ASSET', asset.asset_id, { display_removed: true, control_record_retained: true }, deferred);
    register(VECTOR, asset.asset_id, cleanup.deferred_to_worker ? null : {
      vector_state: cleanup.vector_removed ? 'REMOVED' : 'NOT_INDEXED', checked: 'LOCAL_EMBEDDING_STORE', cancelled_jobs: cleanup.jobs_cancelled
    });
  }
  if (scope === 'CONVERSATION') {
    const ids = new Set(data.messages.map(m => m.message_id));
    clearExpiredMessageMemoryLinks({ store, expiredMessageIds: ids, now });
    for (const messageId of ids) store.messages.delete(messageId);
    for (const [feedbackId, feedback] of store.messageFeedback) if (ids.has(feedback.message_id)) store.messageFeedback.delete(feedbackId);
    data.root.status = 'DELETED';
    data.root.deleted_at ||= timestamp;
    register('MESSAGES', id, { removed: ids.size });
    register('CONVERSATION_SUMMARIES', id, { remaining_bodies: 0 });
    register('MESSAGE_MEMORY_REFS', id, { remaining: 0 });
    if (data.candidates.length) register('MEMORY_CANDIDATES', id, { redacted: data.candidates.length }, deferred);
  }
  refreshProgress(store, job);
  return { deletion_job: job, deletion_receipt: deletionReceipt(store, job), followup_revoked: followup, plans_cleaned_up: plans };
}

module.exports = { deleteMemory, revokeCandidateSources, filterRevokedMessages, memoryDeletionImpact, assertMemoryDeletionImpact, refreshProgress, RECEIPT, VECTOR };
