'use strict';
const {loadShareGrants,persistShareGrant}=require('./postgres-share-grants');
const {loadRoomEvents,persistRoomEvent}=require('./postgres-room-events');
const { persistRoomCall, decodeRoomCall } = require('./postgres-room-calls');
const { loadCompanionJob, persistCompanionJob } = require('./postgres-companion-jobs');
const { loadJournalState, listJournalEntries, persistJournal } = require('./postgres-journal');

const { changedJournalSources, invalidateJournalSources } = require('./postgres-journal-invalidation');
const { loadRoomState, persistRoom, persistRoomTurn, persistRoomMessage, persistRoomAction, cancelCharacterRooms, listRoomMetadata } = require('./postgres-rooms');
const { loadActivityState, persistActivity, persistActivityAction, loadActivityMessageSources, persistActivityMessage } = require('./postgres-activities');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { bindAssetClock, activationDelay, bindRetentionClock } = require('../domain/memory-validity');
const { rejectionStamp, restoreRejectionClock } = require('../domain/memory-turn');
const { DevelopmentStore } = require('../domain/store');
const { PostgresRepository } = require('./postgres-repository');
const dispatch = require('./postgres-turn-dispatch');
const { roleMode, loadRoleCreation, flushRoleCreation } = require('./postgres-role-creation');
const { PostgresTrialInviteAuthRepository } = require('./postgres-trial-invite-auth-repository');
const { PostgresReviewerIdentityRepository } = require('./postgres-reviewer-identity-repository');
const { MediaEntitlementService } = require('../domain/media-entitlement-service');
const { usageDate, usageKey } = require('../domain/daily-chat-usage');
const { evaluateAccess } = require('../domain/access-policy');
const { memoryV3Mode, memoryV3ReadEnabled } = require('../domain/memory-v3-rollout');
const memoryV41 = require('./postgres-memory-v41');

const DEVELOPMENT_DATABASE_ACCOUNT_IDS = Object.freeze({
  acct_dev_alice: '00000000-0000-7000-8000-0000000000a1',
  acct_dev_bob: '00000000-0000-7000-8000-0000000000b2'
});
const automaticMemoryLockBackoffMs = [0, 25, 50, 100, 200];

class PostgresStore {
  constructor({ pool, cnMembershipEnabled=false }) {
    this.cnMembershipEnabled = cnMembershipEnabled === true;
    if (!pool || typeof pool.connect !== 'function') throw new TypeError('PostgresStore requires a pg-compatible pool');
    this.pool = pool;
    this.trialAuth = new PostgresTrialInviteAuthRepository({ pool });
    // 审核员身份 / 双人审批 / 追加写审计的 PG 仓库（迁移 055）。
    // app.js 的 /internal 认证与审批路由检测到它时走 PG 路径。
    this.reviewerIdentity = new PostgresReviewerIdentityRepository({ pool });
  }

  resolveAccountId(developmentAccountId) { return DEVELOPMENT_DATABASE_ACCOUNT_IDS[developmentAccountId]; }
  account() { return undefined; }
  createTrialSession(input) { return this.trialAuth.createSession(input); }
  resolveTrialAccessToken(token) { return this.trialAuth.resolveAccessToken(token); }
  refreshTrialSession(input) { return this.trialAuth.refreshSession(input); }

  // PCM frames arrive every 100ms: check only revocation/authorization rows rather
  // than materializing and flushing every account table or locking daily usage.
  subscribeRealtimeRevocations(invalidate) {
    return require('./postgres-memory-revocations').subscribe(this, invalidate);
  }

  async checkRealtimeAccess({ accountId, conversationId, characterId, revocationEpoch, characterVersion, realtimeContextVersion, voiceGrant }) {
    const client = await this.pool.connect(); const repository = new PostgresRepository(client);
    try {
      await repository.beginAccountScope(accountId);
      const params = [accountId, conversationId, characterId];
      if (voiceGrant != null) params.push(require('../production/email-companion-features').voiceNotice);
      const result = await client.query(`SELECT a.account_id, a.account_status, a.age_status, a.revocation_epoch,
        ${voiceGrant == null ? '' : `(SELECT f.xmin::text FROM companion_feature_access f
          WHERE f.account_id=a.account_id AND f.feature='voice' AND f.notice_version=$4 AND f.enabled) AS voice_grant,`}
        COALESCE((SELECT revision FROM memory_context_versions v WHERE v.account_id=a.account_id),0)::text AS realtime_context_version,
        controls.user_pause_state, controls.safety_mode, controls.service_mode,
        ch.version AS character_version, c.status AS conversation_status,
        c.retention_expires_at > CURRENT_TIMESTAMP AS retention_valid,
        (SELECT CASE WHEN n.state='DISPLAYED' AND n.notice_version='ai_identity_m1.0' THEN n.displayed_at END
          FROM required_notices n WHERE n.account_id = a.account_id AND n.type='AI_IDENTITY'
          AND n.deleted_at IS NULL ORDER BY n.due_at DESC,n.created_at DESC,n.notice_id DESC LIMIT 1) AS notice_displayed_at
        FROM accounts a JOIN account_interaction_controls controls USING (account_id)
        JOIN conversations c ON c.account_id = a.account_id AND c.conversation_id = $2
        JOIN characters ch ON ch.account_id = a.account_id AND ch.character_id = c.character_id AND ch.character_id = $3
        WHERE a.account_id = $1 AND a.deleted_at IS NULL AND controls.deleted_at IS NULL
          AND c.deleted_at IS NULL AND ch.deleted_at IS NULL AND ch.status = 'ACTIVE'`, params);
      const row = result.rows[0];
      const error = (status, code, message) => Object.assign(new Error(message), { status, code });
      if (!row) throw error(404, 'RESOURCE_NOT_FOUND', '实时通话来源已不可用');
      if (voiceGrant != null && (!voiceGrant || row.voice_grant !== voiceGrant)) {
        throw error(409, 'REALTIME_CONTEXT_CHANGED', '语音授权已变化，请重新接通');
      }
      if (this.memoryListenerReady === false || (realtimeContextVersion != null && row.realtime_context_version !== String(realtimeContextVersion))) {
        throw error(409, 'REALTIME_CONTEXT_CHANGED', '记忆或授权已变化，请重新接通');
      }
      const decision = evaluateAccess(row, 'VOICE_CALL', { noticeDisplayed: Boolean(row.notice_displayed_at) });
      if (!decision.allowed) throw error(decision.status, decision.code, decision.message);
      if (row.conversation_status !== 'ACTIVE' || !row.retention_valid) throw error(409, 'REALTIME_CONTEXT_CHANGED', '会话已暂停或过期');
      if (Number(row.revocation_epoch) !== Number(revocationEpoch) || Number(row.character_version) !== Number(characterVersion)) throw error(409, 'REALTIME_CONTEXT_CHANGED', '角色或记忆已更新，请重新接通');
      await repository.commit(); return true;
    } catch (error) { try { await repository.rollback(); } catch {} throw error; }
    finally { client.release(); }
  }

  async withAccountTransaction(accountId, operation, options = {}) {
    const roleScope = options.roleCreationScope;
    const sessionOnly = roleMode(roleScope) === 'session';
    const lockRoleCreation = sessionOnly || roleMode(roleScope) === 'full';
    const { lockDailyUsage = false, lockCharacterId = null, lockMemory = false, lockPayment = false, activityScope = null, activitySourceScope = null, roomJournalSourceScope = null, shareGrantScope = null, historyReadScope = null, roomSummaryScope = null, roomScope = null, roomListScope = null, roomEventScope = null, roomCallScope = null, journalScope = null, journalListScope = null, companionJobScope = null, interactionExportScope = false, interactionRetentionScope = false, characterDeletionScope = null, characterDeletionImpactScope = null } = options;
    const deletion = options.memoryDeletionScope===true || Boolean(characterDeletionScope);
    if (deletion && (sessionOnly || historyReadScope || characterDeletionImpactScope || lockDailyUsage || shareGrantScope)) {
      throw new TypeError('MEMORY_DELETION_SCOPE_EXCLUSIVE');
    }
    let client = await this.pool.connect();
    let repository = new PostgresRepository(client);
    let ticket, detached = false, resumeFailure;
    const rollbackEffects = [];
    const committedEffects = [];
    let released = false;
    let commitAttempted = false;
    try {
      if (sessionOnly && (historyReadScope || characterDeletionImpactScope || lockDailyUsage || interactionExportScope || characterDeletionScope)) {
        throw new TypeError('ROLE_SESSION_SCOPE_EXCLUSIVE');
      }
      if(historyReadScope && (lockDailyUsage||lockCharacterId||lockMemory||lockPayment||shareGrantScope||roomScope||roomCallScope||activityScope||journalScope||companionJobScope||interactionExportScope||interactionRetentionScope||characterDeletionScope))throw new TypeError('HISTORY_READ_SCOPE_EXCLUSIVE');
      if(characterDeletionImpactScope && (historyReadScope||lockDailyUsage||lockCharacterId||lockMemory||lockPayment||shareGrantScope||roomScope||roomCallScope||activityScope||journalScope||companionJobScope||interactionExportScope||interactionRetentionScope||characterDeletionScope))throw new TypeError('CHARACTER_IMPACT_SCOPE_EXCLUSIVE');
      // A catalog GET never mutates state or reserves an operation. Observe a
      // consistent RLS snapshot without queuing every reader behind an account write.
      const readOnly=Boolean(historyReadScope||characterDeletionImpactScope||
        (sessionOnly && roleScope.read==='role-catalog'));
      // Batch only the fixed BEGIN and SET LOCAL ROLE commands. Admission,
      // outbound verification and finalization still bind the account afresh.
      const batchRole = roleScope?.mode === 'chat' || (sessionOnly && roleScope.textAccess === true &&
        (roleScope.read === 'role-catalog' || Boolean(roleScope.matchKey)));
      await repository.beginAccountScope(accountId, memoryV3Mode(accountId),{readOnly,batchRole});
      if(characterDeletionImpactScope){const account=await client.query('SELECT 1 FROM accounts a JOIN account_interaction_controls c USING(account_id) WHERE a.account_id=$1 AND a.deleted_at IS NULL AND EXISTS(SELECT 1 FROM required_notices n WHERE n.account_id=a.account_id AND n.deleted_at IS NULL)',[accountId]);if(!account.rowCount)throw Object.assign(new Error('RESOURCE_NOT_FOUND'),{code:'RESOURCE_NOT_FOUND',status:404});}
      if (!readOnly && Object.values(DEVELOPMENT_DATABASE_ACCOUNT_IDS).includes(accountId)) {
        await repository.seedDevelopmentAccount(accountId, noticeIdFor(accountId));
      }
      // Serialize memory writes, revocation and opt-out with chat/voice writes.
      // The lock is taken before loading the account-scoped snapshot.
      if ((lockRoleCreation && !readOnly) || lockDailyUsage || lockMemory || lockPayment || roomScope || roomCallScope || activityScope || activitySourceScope || roomJournalSourceScope || shareGrantScope || journalScope || companionJobScope || interactionExportScope || interactionRetentionScope || deletion) await client.query('SELECT account_id FROM accounts WHERE account_id = $1 FOR UPDATE', [accountId]);
      if (lockCharacterId) {
        // Serialize persona edits/restores before loading snapshots/idempotency.
        // RLS remains active; text comparison makes malformed UUIDs a 404 rather
        // than a PostgreSQL cast error. No provider call occurs while locked.
        await client.query('SELECT character_id FROM characters WHERE account_id = $1 AND character_id::text = $2 AND deleted_at IS NULL FOR UPDATE', [accountId, lockCharacterId]);
      }
      const scopedStore = sessionOnly ? new PostgresRequestStore(client, accountId) :
        await PostgresRequestStore.load(client, accountId, { clockOwner:this.pool, batchHome:lockMemory && options.memoryReadScope?.batchHome === true, refusalScope:options.refusalScope, lockDailyUsage, activityScope, activitySourceScope, roomJournalSourceScope, shareGrantScope, historyReadScope, roomSummaryScope, roomScope, roomListScope, roomEventScope, roomCallScope, journalScope, journalListScope, companionJobScope, interactionExportScope, interactionRetentionScope, characterDeletionScope });
      if (this.cnMembershipEnabled) await require('../domain/cn-membership').attachMembership(scopedStore);
      if (deletion && scopedStore.memoryV41GuardedId===accountId) {
        // Use the same locked account and full snapshot for preview, removal
        // and restore. This never enables the rollout or a model reader.
        await memoryV41.load(scopedStore,null,{forDeletion:true});
      }
      // Before any callback, reservation or provider call. A backwards DB clock
      // can otherwise resurrect the previous stage. Never sleep holding a lock.
      const character = scopedStore.conversations.get(shareGrantScope?.conversationId)?.character_id;
      const wait = (character || options.memoryReadScope) && !historyReadScope
        ? activationDelay(scopedStore, character ?? options.memoryReadScope.characterId) : 0;
      if (wait) {
        if (wait > 2000 || options.clockRechecked) {
          throw Object.assign(new Error('记忆时间暂时无法核实，请稍后重试。'),
            { status:409, code:'MEMORY_CONTEXT_CHANGED', expose:true });
        }
        await repository.rollback();
        client.release();
        released = true;
        await delay(wait + 1);
        return this.withAccountTransaction(accountId, operation, { ...options, clockRechecked:true });
      }
      if (roleScope) await loadRoleCreation(client, scopedStore, accountId, roleScope);
      if(characterDeletionImpactScope) await require('./postgres-character-deletion').loadCharacterDeletionScope(client,scopedStore,accountId,characterDeletionImpactScope);
      // 媒体权益按请求作用域绑定：账本与订阅都在本请求加载的 store 内。
      scopedStore.mediaEntitlementService = new MediaEntitlementService({ store: scopedStore });
      // SSE 的 produce 在 HTTP 路由返回之后才执行，不能继续使用这个即将提交并
      // 释放 client 的请求级 store。向流式响应暴露一个受控的延迟事务入口，确保
      // 助手终稿、用量与候选在 SSE 结束前真正 flush 到 PostgreSQL。
      scopedStore.runDeferredAccountTransaction = (deferredOperation, options = {}) => {
        if (roleScope?.mode === 'chat' && options.lockDailyUsage && !options.roleCreationScope) {
          const conversationId = options.shareGrantScope?.conversationId ?? roleScope.conversationId;
          options = { ...options, roleCreationScope: { ...roleScope, conversationId } };
        }
        return this.withAccountTransaction(accountId, deferredOperation, options);
      };
      scopedStore.onCommit = (effect) => committedEffects.push(effect);
      scopedStore.onRollback = (cleanup) => rollbackEffects.push(cleanup);
      if (lockDailyUsage) scopedStore.runMemoryProvider = async (input, generate) => {
        if (ticket || detached) throw dispatch.stopped();
        // Phase one persists control intents, the request fence and quota.
        // This helper is only used by the chat endpoints, not arbitrary jobs.
        const request = await dispatch.reserve(client,scopedStore,input);
        if (roleScope?.mode === 'chat') {
          const {rows:[binding]} = await client.query('SELECT app.bind_role_dispatch($1,$2) AS attached',
            [request.operationHash, request.conversationId]);
          if (!binding?.attached) throw dispatch.stopped();
        }
        await scopedStore.flush();
        const {rows:[fence]} = await client.query('SELECT revision FROM memory_context_versions WHERE account_id=$1',[accountId]);
        request.revision = String(fence?.revision ?? 0);
        commitAttempted = true;
        await repository.commit();
        ticket = request;
        client.release();
        released = detached = true;
        commitAttempted = false;
        scopedStore.client = null;
        scopedStore.verifyTurnContext = async () => {
          try {
            await dispatch.scoped(this.pool,accountId,reader => dispatch.verify(reader,ticket),{batchRole});
          } catch { throw dispatch.stopped(); }
        };
        let output, upstreamError;
        try {
          await scopedStore.verifyTurnContext();
          output = await generate();
        } catch (error) { upstreamError = error; }
        // Phase two always reloads. Mutating the admission snapshot would
        // overwrite edits made while waiting for the provider.
        try {
          // A clock step can also happen while the model is running. Reload the
          // final snapshot alone. Never replay the billable request or its ticket.
          for (let attempt=0;;attempt++) {
            client = await this.pool.connect();
            released = false;
            repository = new PostgresRepository(client);
            await repository.beginAccountScope(accountId,memoryV3Mode(accountId),{batchRole});
            await client.query('SELECT account_id FROM accounts WHERE account_id=$1 FOR UPDATE',[accountId]);
            const fresh = await PostgresRequestStore.load(client,accountId,{clockOwner:this.pool,lockDailyUsage:true,shareGrantScope,priorReservation:input.reservation});
            if (this.cnMembershipEnabled) await require('../domain/cn-membership').attachMembership(fresh);
            const pending = character ? activationDelay(fresh,character) : 0;
            if (!pending) {
              if (roleScope) await loadRoleCreation(client, fresh, accountId, roleScope);
              Object.assign(scopedStore,fresh);
              break;
            }
            if (attempt || pending > 2000) throw dispatch.stopped();
            await repository.rollback();
            client.release();
            released = true;
            await delay(pending + 1);
          }
          delete scopedStore.verifyTurnContext;
          detached = false;
          await dispatch.verify(client,ticket);
        } catch (error) {
          resumeFailure = error;
          throw dispatch.stopped();
        }
        if (upstreamError) throw upstreamError;
        return output;
      };
      const result = await operation(scopedStore);
      if (resumeFailure || detached) throw resumeFailure || dispatch.stopped();
      if (ticket) await dispatch.settle(client,ticket,scopedStore.turnUnresolved ? 'UNKNOWN' : 'SETTLED');
      const publishingMedia = [...scopedStore.mediaJobs.values()].filter(job =>
        job.type === 'IMAGE_GENERATION' && job.state === 'COMPLETED' && scopedStore.baseline?.mediaJobs?.get(job.job_id)?.state !== 'COMPLETED');
      if (publishingMedia.length) {
        // Archive takes this same account lock before changing character state.
        // Acquire it only after provider work, then re-read authoritative versions.
        await client.query('SELECT account_id FROM accounts WHERE account_id = $1 FOR UPDATE', [accountId]);
        for (const job of publishingMedia) {
          const current = await client.query('SELECT status, version, deleted_at FROM characters WHERE account_id = $1 AND character_id = $2', [accountId, job.character_id]);
          const character = current.rows[0];
          if (!character || character.status !== 'ACTIVE' || character.deleted_at || job.character_version == null || Number(character.version) !== Number(job.character_version)) {
            throw Object.assign(new Error('角色已更新，媒体结果不可提交'), { status: 409, code: 'CHARACTER_SCOPE_CHANGED', expose: true });
          }
        }
      }
      if (!readOnly) await scopedStore.flush();
      commitAttempted = true;
      await repository.commit();
      client.release(); released = true;
      for (const effect of committedEffects) await effect();
      return result;
    } catch (error) {
      try { if (!released) await repository.rollback(); } catch { /* Preserve the original failure. */ }
      if (ticket && !commitAttempted) {
        if (!released) { client.release(); released = true; }
        await dispatch.abandon(this.pool,ticket);
      }
      // A failed COMMIT may already have succeeded remotely; never delete its objects.
      if (!commitAttempted) {
        const cleanup = await Promise.allSettled(rollbackEffects.map(fn => Promise.resolve().then(fn)));
        if (cleanup.some(item => item.status === 'rejected')) error.rollback_cleanup_failed = true;
      }
      throw error;
    } finally {
      if (!released) client.release();
    }
  }

  async withAutomaticMemoryTransaction(accountId, operation, { write = false } = {}) {
    const waits = write ? automaticMemoryLockBackoffMs : [0];
    for (const [attempt, wait] of waits.entries()) {
      if (wait) await delay(wait);
      const client = await this.pool.connect();
      const repository = new PostgresRepository(client);
      try {
        await repository.beginAccountScope(accountId, write ? memoryV3Mode(accountId) : 'off');
        if (write) {
          // Avoid joining the foreground lock queue on a busy account. Fall back
          // to waiting after a short bound so sustained chat cannot starve memory.
          const yieldToChat = attempt < waits.length - 1;
          const lock = 'SELECT account_id FROM accounts WHERE account_id = $1 FOR UPDATE';
          try {
            await client.query(yieldToChat ? lock + ' NOWAIT' : lock, [accountId]);
          } catch (error) {
            if (!yieldToChat || error.code !== '55P03') throw error;
            await repository.rollback();
            continue;
          }
        }
        const result = await operation({
          client,
          loadSource: async (messageId, evidenceIds) =>
            (await loadAutomaticMemorySources(client, this.pool, accountId, [messageId], evidenceIds)).get(messageId),
          loadSources: (messageIds) => loadAutomaticMemorySources(client, this.pool, accountId, messageIds),
          loadMemoryChanges: (characterId, suggestions) => loadAutomaticMemoryChanges(client, this.pool, accountId, characterId, suggestions)
        });
        await repository.commit();
        return result;
      } catch (error) {
        try { await repository.rollback(); } catch { /* Preserve the original failure. */ }
        throw error;
      } finally {
        client.release();
      }
    }
  }
}

async function loadAutomaticMemorySources(client, clockOwner, accountId, messageIds, evidenceIds = []) {
  const { rows } = await client.query(`
    SELECT a.account_id, a.account_status, a.revocation_epoch, a.automatic_memory_enabled, a.automatic_memory_preference_source, a.automatic_memory_preference_version,
      a.proactive_preferences_json, controls.user_pause_state, c.status, c.character_id, ch.version AS character_version, m.message_id, m.conversation_id,
      m.version::text AS source_version, m.actor, m.attachments, m.created_at, m.retention_expires_at, m.memory_turn, m.memory_refused, m.memory_revoked_at, convert_from(m.content_ciphertext, 'UTF8') AS text,
      history.messages AS history, c.retention_expires_at AS conversation_deadline, statement_timestamp() AS observed_at
    FROM messages m
    JOIN conversations c USING (conversation_id)
    JOIN characters ch ON ch.character_id = c.character_id AND ch.account_id = c.account_id
    JOIN accounts a ON a.account_id = c.account_id
    JOIN account_interaction_controls controls ON controls.account_id = a.account_id
    CROSS JOIN LATERAL (
      SELECT COALESCE(jsonb_agg(h), '[]'::jsonb) AS messages
      FROM (
        SELECT message_id, conversation_id, actor, attachments, created_at, retention_expires_at, memory_turn, memory_refused, memory_revoked_at,
          convert_from(content_ciphertext, 'UTF8') AS text
        FROM messages WHERE conversation_id = m.conversation_id AND deleted_at IS NULL AND (
          message_id = ANY($3::uuid[]) OR message_id IN (
            SELECT message_id FROM messages WHERE conversation_id = m.conversation_id
              AND created_at < date_trunc('milliseconds', m.created_at)
              AND deleted_at IS NULL
            ORDER BY created_at DESC, (actor = 'ASSISTANT') DESC, message_id DESC LIMIT 4
          )
        )
      ) h
    ) history
    WHERE m.message_id = ANY($1::uuid[]) AND a.account_id = $2 AND m.deleted_at IS NULL AND a.deleted_at IS NULL
      AND ch.status = 'ACTIVE' AND ch.deleted_at IS NULL AND c.deleted_at IS NULL`,
  [messageIds, accountId, evidenceIds]);
  return new Map(rows.map(({ history, conversation_deadline, observed_at, ...row }) => {
    const messages = new Map(history.map((item) => [item.message_id, item]));
    messages.set(row.message_id, row);
    const conversations = new Map([[row.conversation_id, { account_id: accountId, character_id: row.character_id,
      character_version: Number(row.character_version), status: row.status, retention_expires_at: conversation_deadline }]]);
    bindRetentionClock({messages, conversations}, clockOwner, observed_at);
    return [row.message_id, { messages, conversations, account: () => ({ ...row, proactive_preferences: row.proactive_preferences_json }) }];
  }));
}

async function loadAutomaticMemoryChanges(client, clockOwner, accountId, characterId, suggestions) {
  const keys = [...new Set(suggestions.flatMap(({ key, relatedKeys, legacyEventKeys = [] }) => [key, ...relatedKeys, ...legacyEventKeys]))];
  const quotes = suggestions.map(({ quote }) => quote);
  const { rows: [{ assets: assetRows, candidates: candidateRows, preference, observed_at }] } = await client.query(`
    SELECT statement_timestamp() AS observed_at,
      COALESCE((SELECT jsonb_agg(to_jsonb(a)) FROM (
        SELECT asset_id, account_id, character_id, state, activation_actor, automatic_policy_version, value_json, display_text, superseded_by, index_state, deleted_at, valid_until, fact_conflict
        FROM relationship_assets WHERE account_id = $1 AND character_id = $2 AND (
          state = 'DELETED' OR fact_conflict = 'OPEN' OR value_json->>'fact_key' = ANY($3::text[]) OR value_json->>'fact_value' = ANY($4::text[]) OR display_text = ANY($4::text[])
        )
      ) a), '[]'::jsonb) AS assets,
      COALESCE((SELECT jsonb_agg(to_jsonb(c)) FROM (
        SELECT candidate_id, account_id, character_id, state, decoded.value AS normalized_value, display_text, expires_at
        FROM memory_candidates
        CROSS JOIN LATERAL (
          SELECT CASE WHEN pg_input_is_valid(normalized_value, 'jsonb') THEN normalized_value::jsonb END AS value
        ) decoded
        WHERE account_id = $1 AND character_id = $2 AND state IN ('CANDIDATE','REJECTED') AND (
          state = 'REJECTED' OR decoded.value->>'fact_key' = ANY($3::text[]) OR decoded.value->>'fact_value' = ANY($4::text[]) OR display_text = ANY($4::text[])
        )
      ) c), '[]'::jsonb) AS candidates,
      (SELECT jsonb_build_object('style', style) FROM user_preferences WHERE account_id = $1 AND character_id = $2) AS preference
    `, [accountId, characterId, keys, quotes]);
  const state = {
    assets: new Map(assetRows.map((row) => [row.asset_id, { ...row, value: row.value_json, origin: row.activation_actor === 'SYSTEM' ? 'AUTOMATIC' : 'USER_CONFIRMED' }])),
    candidates: new Map(candidateRows.map((row) => [row.candidate_id, row])),
    userPreferences: new Map([[`${accountId}:${characterId}`, preference]]),
    assetEmbeddingWritesDeferred: true, assetEmbeddingJobs: new Map(), outboxEvents: new Map(), next: () => randomUUID()
  };
  bindRetentionClock(state, clockOwner, observed_at);
  return { state, async flush() {
    for (const row of assetRows) {
      if (row.state === 'ACTIVE' && state.assets.get(row.asset_id).state === 'SUPERSEDED') {
        await client.query("UPDATE relationship_assets SET state = 'SUPERSEDED' WHERE asset_id = $1 AND account_id = $2", [row.asset_id, accountId]);
      }
    }
    const previous = new Set(assetRows.map((row) => row.asset_id));
    for (const asset of state.assets.values()) {
      if (!previous.has(asset.asset_id)) await persistAsset(client, asset, false);
    }
    for (const row of assetRows) {
      const asset = state.assets.get(row.asset_id);
      if (asset.state !== row.state) await persistAsset(client, asset, true);
    }
    const existing = new Set(candidateRows.map((row) => row.candidate_id));
    for (const candidate of state.candidates.values()) {
      if (!existing.has(candidate.candidate_id)) await persistCandidate(client, candidate, false);
    }
    for (const item of state.outboxEvents.values()) await persistOutboxEvent(client, item, false);
    for (const job of state.assetEmbeddingJobs.values()) await persistAssetEmbeddingJob(client, job, false);
  } };
}

const memoryTopicAssetsQuery = `SELECT d.source_id AS asset_id, d.source_version::text AS version
  FROM recallable_memory_topics t JOIN memory_derivations d USING (topic_id, account_id, character_id)
  JOIN relationship_assets s ON s.asset_id = d.source_id AND s.account_id = t.account_id AND s.character_id = t.character_id
  WHERE t.account_id = $1 AND t.character_id = $2 AND d.source_kind = 'ASSET'
    AND COALESCE(s.fact_conflict, '') NOT IN ('OPEN','RESOLVED_NEW')
    AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.message_id = s.automatic_source_message_id
      AND (m.memory_refused OR m.memory_revoked_at IS NOT NULL OR m.deleted_at IS NOT NULL))
  ORDER BY t.updated_at DESC, t.topic_id, d.source_id LIMIT 20`;

// Migration 077 predates refusal and conflict controls. In both the page and
// its cursor lookup, only use entries that are still visible in this scope.
const visibleThreadEntries = `WITH visible_entries AS NOT MATERIALIZED (
  SELECT e.* FROM recallable_memory_thread_entries e
  JOIN relationship_assets s ON s.asset_id = e.asset_id AND s.account_id = e.account_id AND s.character_id = e.character_id
  JOIN messages m ON m.message_id = e.message_id AND m.version = e.message_version
  WHERE e.account_id = $1 AND e.character_id = $2
    AND NOT m.memory_refused AND m.memory_revoked_at IS NULL
    AND COALESCE(s.fact_conflict, '') NOT IN ('OPEN', 'RESOLVED_NEW')
)`;

// Resolve the link at detail read time so event edits and source withdrawal
// take effect immediately. A matching name alone cannot identify an occurrence.
const memoryThreadsQuery = `${visibleThreadEntries} SELECT t.thread_id, t.version::text, current.stage, current.display_text,
  current.asset_id, current.asset_version::text, current.message_id, current.expressed_at, current.effective_date,
  linked.event_id AS life_event_id, linked.version::text AS life_event_version,
  CASE WHEN $6 THEN ARRAY(SELECT e.asset_id FROM visible_entries e
    WHERE e.thread_id = t.thread_id AND e.asset_id <> current.asset_id
    ORDER BY e.chronology_date DESC, e.expressed_at DESC, e.asset_id DESC LIMIT 20) ELSE '{}'::uuid[] END AS prior_asset_ids
  FROM memory_threads t CROSS JOIN LATERAL (
    SELECT e.stage, e.display_text, e.asset_id, e.asset_version, e.message_id, e.expressed_at, e.effective_date::text
    FROM visible_entries e WHERE e.thread_id = t.thread_id
    ORDER BY e.chronology_date DESC, e.expressed_at DESC, e.message_id DESC, e.asset_id DESC LIMIT 1
  ) current
  LEFT JOIN LATERAL (
    SELECT le.event_id, le.version, count(*) OVER () AS match_count
    FROM life_events le JOIN relationship_assets a ON a.asset_id = le.current_asset_id
      AND a.account_id = le.account_id AND a.character_id = le.character_id AND a.version = le.asset_version
    WHERE $5::uuid IS NOT NULL AND le.account_id = t.account_id AND le.character_id = t.character_id
      AND le.domain = 'REAL_LIFE' AND le.deleted_at IS NULL
      AND a.activation_actor = 'USER' AND a.state = 'ACTIVE' AND a.deleted_at IS NULL
      AND COALESCE(a.fact_conflict, '') NOT IN ('OPEN','RESOLVED_NEW')
      AND a.valid_from <= statement_timestamp() AND (a.valid_until IS NULL OR a.valid_until > statement_timestamp())
      AND t.anchor_digest = encode(sha256(convert_to(t.account_id::text || ':' || t.character_id::text || ':' ||
        lower(normalize(le.title, NFKC) COLLATE "C"), 'UTF8')), 'hex')
      AND EXISTS (SELECT 1 FROM visible_entries e
        WHERE e.thread_id = t.thread_id AND e.message_id = le.source_message_id)
    ORDER BY le.event_id LIMIT 1
  ) linked ON linked.match_count = 1
  WHERE t.account_id = $1 AND t.character_id = $2 AND ($3::uuid IS NULL OR t.thread_id < $3)
    AND ($5::uuid IS NULL OR t.thread_id = $5)
  ORDER BY t.thread_id DESC LIMIT $4`;

// Recall only needs source IDs and versions. Materialize the scoped sets so the
// planner does not repeatedly expand the richer detail views and their joins.
function recallQuery(v41) {
  return `WITH scope AS MATERIALIZED (
  SELECT a.account_id, c.character_id FROM accounts a JOIN characters c USING (account_id)
  WHERE a.account_id = $1 AND c.character_id = $2 AND a.account_status = 'OPEN'
    AND a.deleted_at IS NULL AND c.status = 'ACTIVE' AND c.deleted_at IS NULL
), eligible_assets AS MATERIALIZED (
  SELECT s.asset_id, s.version, s.automatic_source_message_id, s.activation_actor FROM relationship_assets s JOIN scope USING (account_id, character_id)
  WHERE s.state = 'ACTIVE' AND s.deleted_at IS NULL AND COALESCE(s.fact_conflict,'') NOT IN ('OPEN','RESOLVED_NEW') AND s.valid_from <= statement_timestamp()
    AND (s.valid_until IS NULL OR s.valid_until > statement_timestamp())
    AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.message_id = s.automatic_source_message_id
      AND (m.memory_refused OR m.memory_revoked_at IS NOT NULL OR m.deleted_at IS NOT NULL))
    AND NOT EXISTS (SELECT 1 FROM memory_candidates n JOIN messages m ON m.message_id = n.source_message_id
      WHERE n.candidate_id = s.source_candidate_id AND n.account_id = s.account_id AND n.character_id = s.character_id
        AND (m.memory_refused OR m.memory_revoked_at IS NOT NULL OR m.deleted_at IS NOT NULL))
), scoped_topics AS MATERIALIZED (
  SELECT t.topic_id, t.updated_at FROM memory_topic_views t JOIN scope USING (account_id, character_id) WHERE t.summary IS NOT NULL
), topic_dependencies AS MATERIALIZED (
  SELECT d.topic_id, d.source_id, d.source_version, d.source_kind = 'ASSET' AND a.asset_id IS NOT NULL AS eligible
  FROM memory_derivations d JOIN scoped_topics t USING (topic_id)
  LEFT JOIN eligible_assets a ON a.asset_id = d.source_id AND a.version = d.source_version
), recallable_memory_topics AS (
  SELECT d.source_id AS asset_id, d.source_version::text AS version
  FROM topic_dependencies d JOIN scoped_topics t USING (topic_id)
  WHERE NOT EXISTS (SELECT 1 FROM topic_dependencies invalid WHERE invalid.topic_id = t.topic_id AND NOT invalid.eligible)
    AND ($3::uuid[] IS NULL OR d.source_id = ANY($3::uuid[]))
  ORDER BY t.updated_at DESC, t.topic_id, d.source_id${v41 ? '' : ' LIMIT 20'}
), matched_threads AS MATERIALIZED (
  SELECT DISTINCT hit.thread_id FROM memory_thread_entries hit JOIN scope USING (account_id, character_id)
  WHERE $3::uuid[] IS NULL OR hit.asset_id = ANY($3::uuid[])
), candidate_entries AS MATERIALIZED (
  SELECT e.thread_id, e.asset_id, e.asset_version, e.message_id, e.message_version, e.effective_date, e.source_utc_offset_minutes
  FROM memory_thread_entries e JOIN scope USING (account_id, character_id) JOIN matched_threads USING (thread_id)
  JOIN eligible_assets a ON a.asset_id = e.asset_id AND a.version = e.asset_version
  WHERE (a.activation_actor = 'SYSTEM' AND a.automatic_source_message_id = e.message_id)
     OR EXISTS (SELECT 1 FROM confirmed_v2_event_sources verified
       WHERE verified.asset_id = e.asset_id AND verified.asset_version = e.asset_version
         AND verified.message_id = e.message_id AND verified.message_version = e.message_version
         AND verified.account_id = e.account_id AND verified.character_id = e.character_id)
), eligible_messages AS MATERIALIZED (
  SELECT m.message_id, m.version, m.created_at FROM messages m JOIN conversations c USING (conversation_id)
  JOIN scope USING (account_id, character_id)
  WHERE m.message_id IN (SELECT message_id FROM candidate_entries)
    AND m.memory_revoked_at IS NULL AND NOT m.memory_refused
    AND m.actor = 'USER' AND m.safety_level = 'R0' AND m.deleted_at IS NULL AND m.retention_expires_at > statement_timestamp()
    AND c.status <> 'DELETED' AND c.deleted_at IS NULL AND c.retention_expires_at > statement_timestamp()
), recallable_memory_thread_entries AS MATERIALIZED (
  SELECT e.thread_id, e.asset_id, e.asset_version, e.message_id, m.created_at AS expressed_at,
    LEAST(e.effective_date, (m.created_at AT TIME ZONE 'UTC' + make_interval(mins => COALESCE(e.source_utc_offset_minutes, 0)))::date) AS chronology_date
  FROM candidate_entries e JOIN eligible_messages m ON m.message_id = e.message_id AND m.version = e.message_version
)${v41 ? `, guarded_entries AS (
  -- Keep membership, not content, for a blocked or expired stage. A null
  -- version is never selected and prevents the fallback to a prior stage.
  SELECT e.thread_id,e.asset_id,valid.asset_version,e.message_id,m.created_at AS expressed_at,
    LEAST(e.effective_date,(m.created_at AT TIME ZONE 'UTC'
      + make_interval(mins=>COALESCE(e.source_utc_offset_minutes,0)))::date) AS chronology_date
  FROM memory_thread_entries e JOIN scope USING(account_id,character_id)
  JOIN matched_threads t ON t.thread_id=e.thread_id
  JOIN messages m ON m.message_id=e.message_id
  JOIN conversations c ON c.conversation_id=m.conversation_id AND c.account_id=e.account_id AND c.character_id=e.character_id
  LEFT JOIN recallable_memory_thread_entries valid ON valid.thread_id=e.thread_id AND valid.asset_id=e.asset_id
)` : ''}, ordered_entries AS (
  SELECT thread_id,
    array_agg(asset_id ORDER BY chronology_date DESC, expressed_at DESC, message_id DESC, asset_id DESC) AS ids,
    array_agg(asset_version::text ORDER BY chronology_date DESC, expressed_at DESC, message_id DESC, asset_id DESC) AS versions
  FROM ${v41 ? 'guarded_entries' : 'recallable_memory_thread_entries'} GROUP BY thread_id
), threads AS (
  SELECT ids[1] AS asset_id, versions[1] AS asset_version,
    ids[2:] AS prior_asset_ids, versions[2:] AS prior_asset_versions
  FROM ordered_entries ORDER BY thread_id DESC
) SELECT
  COALESCE((SELECT jsonb_agg(t) FROM recallable_memory_topics t), '[]'::jsonb) AS "topicAssets",
  COALESCE((SELECT jsonb_agg(t) FROM threads t), '[]'::jsonb) AS threads`;
}
const memoryV3RecallQuery = recallQuery(false);
const memoryV41RecallQuery = recallQuery(true);

class PostgresRequestStore extends DevelopmentStore {
  constructor(client, accountId) {
    super({ accountIds: [] });
    this.client = client;
    this.accountId = accountId;
    this.baseline = null;
    this.recallSource = 'postgres-structured-development-store';
    this.assetEmbeddingWritesDeferred = true;
    this.automaticMemoryJobs = [];
  }

  resolveAccountId(developmentAccountId) { return DEVELOPMENT_DATABASE_ACCOUNT_IDS[developmentAccountId]; }

  async rejectionClock(candidate) {
    // Only undo needs the private stamp. Do not add it to chat snapshots.
    const { rows: [row] } = candidate
      ? await this.client.query(`SELECT clock_timestamp() AS observed_at, rejection_clock
          FROM memory_candidates WHERE account_id = $1 AND candidate_id = $2 AND version = $3
          AND state = 'REJECTED' AND deleted_at IS NULL`, [this.accountId,candidate.candidate_id,candidate.version])
      : await this.client.query('SELECT clock_timestamp() AS observed_at');
    if (candidate && !row) throw Object.assign(new Error('候选记忆版本冲突'),{status:409,code:'VERSION_CONFLICT'});
    const now = row?.observed_at?.getTime();
    if (!Number.isFinite(now)) throw new Error('Invalid database rejection clock');
    if (candidate) restoreRejectionClock(candidate, row.rejection_clock);
    return now;
  }

  async listMemoryTopicAssets({ accountId, characterId }) {
    if (accountId !== this.accountId || !characterId || !memoryV3ReadEnabled(accountId)) return [];
    const { rows } = await this.client.query(memoryTopicAssetsQuery, [accountId, characterId]);
    return rows;
  }

  async loadMemoryV3Recall({ accountId, characterId, matchedAssetIds = null }) {
    const v41 = this.memoryV41Loaded && memoryV41.enabled(accountId);
    if (accountId !== this.accountId || !characterId || (!v41 && !memoryV3ReadEnabled(accountId)) ||
      (v41 && (this.memoryV41State.get(accountId)?.paused || matchedAssetIds?.length === 0))) return { topicAssets: [], threads: [] };
    // Most new roles have only direct memories. Check both index families
    // under RLS; any hit still requires the full source/version checks below.
    const { rows:[index] } = await this.client.query({
      name:'qiyu-memory-evidence-v1',
      text:`SELECT EXISTS (SELECT 1 FROM memory_topic_views
              WHERE account_id=$1 AND character_id=$2 AND summary IS NOT NULL)
          OR EXISTS (SELECT 1 FROM memory_thread_entries
              WHERE account_id=$1 AND character_id=$2) AS present`,
      values:[accountId, characterId]
    });
    if (index.present === false) return { topicAssets: [], threads: [] };
    const { rows: [row] } = await this.client.query({
      name: v41 ? 'qiyu-memory-v41-recall-v1' : 'qiyu-memory-v3-recall-v5',
      text: v41 ? memoryV41RecallQuery : memoryV3RecallQuery,
      values: [accountId, characterId, matchedAssetIds]
    });
    return row;
  }

  async listMemoryTopics({ accountId, characterId }) {
    if (accountId !== this.accountId || !characterId || !memoryV3ReadEnabled(accountId)) return [];
    const { rows } = await this.client.query(`SELECT t.topic_key, t.version::text, t.updated_at,
      jsonb_agg(jsonb_build_object('asset_id', s.asset_id, 'asset_version', s.version::text, 'display_text', s.display_text,
        'message_id', evidence.message_id) ORDER BY s.created_at DESC, s.asset_id) AS entries
      FROM recallable_memory_topics t JOIN memory_derivations d USING (topic_id, account_id, character_id)
      JOIN relationship_assets s ON s.asset_id = d.source_id AND s.account_id = t.account_id AND s.character_id = t.character_id
        AND s.version = d.source_version
      LEFT JOIN LATERAL (
        SELECT m.message_id FROM messages m JOIN conversations c USING (conversation_id)
        WHERE m.message_id = s.automatic_source_message_id AND c.account_id = t.account_id AND c.character_id = t.character_id
          AND m.actor = 'USER' AND m.deleted_at IS NULL AND m.retention_expires_at > statement_timestamp()
          AND NOT m.memory_refused AND m.memory_revoked_at IS NULL
          AND regexp_replace(btrim(convert_from(m.content_ciphertext, 'UTF8')), '[。！!]+$', '') = s.display_text
          AND c.deleted_at IS NULL AND c.status <> 'DELETED' AND c.retention_expires_at > statement_timestamp()
      ) evidence ON true
      WHERE t.account_id = $1 AND t.character_id = $2 AND d.source_kind = 'ASSET'
        AND COALESCE(s.fact_conflict, '') NOT IN ('OPEN','RESOLVED_NEW')
        AND NOT EXISTS (SELECT 1 FROM messages blocked WHERE blocked.message_id = s.automatic_source_message_id
          AND (blocked.memory_refused OR blocked.memory_revoked_at IS NOT NULL OR blocked.deleted_at IS NOT NULL))
        AND t.topic_key IN ('communication', 'interests', 'goals', 'recent')
      GROUP BY t.topic_id, t.topic_key, t.version, t.updated_at ORDER BY t.updated_at DESC, t.topic_key`, [accountId, characterId]);
    return rows;
  }

  async listMemoryThreads({ accountId, characterId, cursor = null, limit = 20, threadId = null, includePrior = false }) {
    if (accountId !== this.accountId || !characterId || !memoryV3ReadEnabled(accountId)) return [];
    const { rows } = await this.client.query(memoryThreadsQuery, [accountId, characterId, cursor, limit, threadId, includePrior]);
    return rows;
  }

  async listMemoryThreadEntries({ accountId, characterId, threadId, cursor = null, limit = 20 }) {
    if (accountId !== this.accountId || !characterId || !memoryV3ReadEnabled(accountId)) return [];
    const { rows } = await this.client.query(`${visibleThreadEntries} SELECT e.stage, e.display_text, e.asset_id, e.asset_version, e.message_id, e.expressed_at, e.effective_date::text
      FROM visible_entries e WHERE e.account_id = $1 AND e.character_id = $2 AND e.thread_id = $3
        AND ($4::uuid IS NULL OR (e.chronology_date, e.expressed_at, e.message_id, e.asset_id) < (
          SELECT prior.chronology_date, prior.expressed_at, prior.message_id, prior.asset_id FROM visible_entries prior
          WHERE prior.account_id = $1 AND prior.character_id = $2 AND prior.thread_id = $3 AND prior.asset_id = $4
        )) ORDER BY e.chronology_date DESC, e.expressed_at DESC, e.message_id DESC, e.asset_id DESC LIMIT $5`,
    [accountId, characterId, threadId, cursor, limit]);
    return rows;
  }

  static async load(client, accountId, { clockOwner = client, batchHome = false, refusalScope = null, lockDailyUsage = false, priorReservation = null, activityScope = null, activitySourceScope = null, roomJournalSourceScope = null, shareGrantScope = null, historyReadScope = null, roomSummaryScope = null, roomScope = null, roomListScope = null, roomEventScope = null, roomCallScope = null, journalScope = null, journalListScope = null, companionJobScope = null, interactionExportScope = false, interactionRetentionScope = false, characterDeletionScope = null } = {}) {
    if (activityScope || activitySourceScope || roomJournalSourceScope || shareGrantScope || roomScope || roomCallScope || journalScope || companionJobScope || interactionExportScope || interactionRetentionScope || characterDeletionScope) await require('./postgres-interaction-retention').purgeExpiredInteractions(client,accountId);
    const store = new PostgresRequestStore(client, accountId);
    const today = usageDate(new Date());
    // Only message creation needs a row lock.  It makes quota reservation and
    // commit serial for one account/day without blocking ordinary reads.
    if (lockDailyUsage) {
      await client.query(`INSERT INTO daily_chat_usage (account_id, usage_date, chat_rounds, billed_input_tokens, reserved_input_tokens)
        VALUES ($1, $2::date, 0, 0, 0)
        ON CONFLICT (account_id, usage_date) DO NOTHING`, [accountId, today]);
    }
    // A pg Client supports one active query at a time. Keep this sequential so the
    // request's transaction stays scoped and does not rely on driver queueing.
    const queries = [
      [`SELECT a.account_id, a.account_status, a.age_status, a.retention_policy_id, a.revocation_epoch, a.proactive_preferences_json,
        COALESCE((SELECT revision FROM memory_context_versions v WHERE v.account_id=a.account_id),0)::text AS realtime_context_version, a.automatic_memory_enabled,
        a.automatic_memory_preference_source, a.automatic_memory_preference_version, a.automatic_memory_prompted, statement_timestamp() AS retention_observed_at,
        c.user_pause_state, c.safety_mode, c.service_mode,
        to_regclass('public.memory_v41_scope') IS NOT NULL AS has_scope_table
        FROM accounts a JOIN account_interaction_controls c USING (account_id)
        WHERE a.account_id = $1 AND a.deleted_at IS NULL`, [accountId]],
      [`SELECT event_id, world_state_id, account_id, character_id, patch_json, source_type, previous_version, new_version, occurred_at
        FROM world_state_events WHERE account_id = $1 ORDER BY occurred_at ASC, new_version ASC`, [accountId]],
      [`SELECT m.message_id, m.conversation_id, m.actor, convert_from(m.content_ciphertext, 'UTF8') AS text,
        m.provider, m.model_version, m.ai_generated, m.world_state_id, m.world_state_version, m.attachments, m.call_session_id, m.created_at, m.retention_expires_at,
        m.version, m.safety_level, m.memory_turn, m.memory_revoked_at, m.memory_refused, m.shared_dependencies FROM messages m JOIN conversations c ON c.conversation_id = m.conversation_id
        WHERE c.account_id = $1 AND m.deleted_at IS NULL`, [accountId]],
      [`SELECT summary_id, account_id, conversation_id, source_from_id, source_to_id, convert_from(summary_ciphertext, 'UTF8') AS text,
        model_route_id, prompt_version, source_checksum, revocation_epoch, state, created_at, invalidated_at, retention_expires_at
        FROM conversation_summaries WHERE account_id = $1`, [accountId]],
      [`SELECT job_id, account_id, conversation_id, source_to_id, captured_revocation_epoch, captured_character_version, summary_scope,
        allow_previous_summary, state, attempt_count, exhausted_at, next_attempt_at, last_error, created_at, completed_at FROM conversation_summary_jobs WHERE account_id = $1`, [accountId]],
      [`SELECT event_id, account_id, character_id, aggregate_type, aggregate_id, event_type, payload_json, occurred_at
        FROM outbox_events WHERE account_id = $1 AND deleted_at IS NULL`, [accountId]],
      [`SELECT candidate_id, account_id, character_id, state, version, type, normalized_value, display_text,
        provider, expires_at, source_message_id, rejected_at, rejection_undo_until, v3_revision_asset_id,
        v3_revision_asset_version, v3_revision_message_version FROM memory_candidates WHERE account_id = $1 AND deleted_at IS NULL`, [accountId]],
      [`SELECT asset_id, account_id, character_id, type, value_json, display_text, state, index_state, version,
        source_candidate_id, activation_actor, automatic_source_message_id, automatic_policy_version, valid_from, valid_until,
        statement_timestamp() AS observed_at, valid_from <= statement_timestamp() AS started, valid_from = created_at AS immediate,
        superseded_by, fact_conflict, created_at, deleted_at FROM relationship_assets WHERE account_id = $1`, [accountId]],
      [`SELECT job_id, account_id, character_id, character_version, conversation_id, source_message_id, input_asset_id, reference_asset_id, entitlement_id, type, state, attempts,
        provider, provider_request_id, provider_job_id, moderation_policy_version, result_asset_id, transcript_text, transcript_state, failure_code, provider_error_code, world_state_id, world_state_version, scene_contract, voice_id, voice_version, voice_gender, authorization_record_id, rights_review_id, rights_review_state, tts_text, emotion_category, emotion_intensity, emotion_source, tts_speed, created_at
        FROM media_jobs WHERE account_id = $1 AND deleted_at IS NULL`, [accountId]],
      [`SELECT asset_id, account_id, character_id, job_id, type, state, media_type, mime_type, byte_length,
        checksum, object_key, object_version, provider, provider_request_id, ai_generated, aigc_mark_version, confirmation_state, moderation_policy_version, failure_code, created_at, deleted_at, rights_review_id, conversation_id, message_id, width, height, metadata_stripped
        FROM media_assets WHERE account_id = $1 AND deleted_at IS NULL`, [accountId]],
      [`SELECT entitlement_ledger_id, account_id, entitlement_id, capability, action, job_id, quantity, reserved_quantity,
        idempotency_key, source, source_event_id, created_at
        FROM entitlement_ledgers WHERE account_id = $1 ORDER BY created_at ASC, entitlement_ledger_id ASC`, [accountId]],
      [`SELECT subscription_id, account_id, sku, channel, state, auto_renew, disclosure_version, period_start, period_end,
        grace_period_end, refund_status, transaction_ref_hash, created_at, updated_at
        FROM subscriptions WHERE account_id = $1 ORDER BY created_at ASC`, [accountId]],
      [`SELECT order_id, account_id, subscription_id, sku, amount_fen, currency, state, channel, auto_renew, disclosure_version, created_at
        FROM subscription_orders WHERE account_id = $1 ORDER BY created_at ASC`, [accountId]],
      [`SELECT provider_event_id, account_id, subscription_id, event_type, transaction_ref_hash, event_hash, outcome, quarantine_reason, effective_at,
        refund_ref_hash, refund_amount_fen, refund_currency
        FROM payment_events WHERE account_id = $1 ORDER BY created_at ASC`, [accountId]],
      [`SELECT q.provider_event_id, q.reason, q.received_at, q.resolved_at, q.resolution_note
        FROM payment_event_quarantines q JOIN payment_events e USING (provider_event_id)
        WHERE e.account_id = $1 ORDER BY q.received_at ASC`, [accountId]],
      [`SELECT deletion_job_id, account_id, asset_id, to_jsonb(deletion_jobs)->>'character_id' AS character_id, scope, state, revocation_epoch,
        physical_cleanup_state, online_disabled_at, backup_deadline, receipt_version, created_at, note FROM deletion_jobs WHERE account_id = $1 AND deleted_at IS NULL`, [accountId], ''],
      [`SELECT deletion_target_id, deletion_job_id, account_id, target_type, target_ref, state, attempts,
        provider_receipt, last_error_code, created_at, updated_at FROM deletion_targets WHERE account_id = $1 AND deleted_at IS NULL`, [accountId], ''],
      [`SELECT account_id, contact_name, relationship, phone, consent_version, updated_at
        FROM emergency_contacts WHERE account_id = $1`, [accountId], ''],
      [`SELECT complaint_id, account_id, kind, target_resource_id, description, state, resolution_note, created_at, updated_at
        FROM complaints WHERE account_id = $1 ORDER BY created_at ASC`, [accountId], ' ORDER BY rows.created_at ASC'],
      [`SELECT event_id, account_id, character_id, type, title, due_at, time_of_day_local, state, created_at
        FROM proactive_events WHERE account_id = $1`, [accountId], ''],
      [`SELECT message_id, account_id, character_id, event_id, kind, template_slot, text, sent_at
        FROM proactive_messages WHERE account_id = $1 ORDER BY sent_at ASC`, [accountId], ' ORDER BY rows.sent_at ASC'],
      [`SELECT account_id, usage_date, chat_rounds, billed_input_tokens, reserved_input_tokens, updated_at
        FROM daily_chat_usage WHERE account_id = $1 AND usage_date = $2::date${lockDailyUsage ? ' FOR UPDATE' : ''}`, [accountId, today]],
      [`SELECT metric_id, account_id, capability, provider, model_version, input_tokens, output_tokens, latency_ms, outcome, created_at
        FROM operation_metrics WHERE account_id = $1 ORDER BY created_at ASC, metric_id ASC`, [accountId]],
      [`SELECT request_method, request_path, idempotency_key, encode(request_hash, 'hex') AS body_hash,
        response_status, response_body FROM idempotency_keys WHERE account_id = $1 AND deleted_at IS NULL${refusalScope
          ? " AND request_method = 'POST' AND request_path = $2 AND (idempotency_key = $3 OR response_status = 409)" : ''}`,
        // Keep same-key replays and every prior expiry for this path.
        refusalScope ? [accountId, refusalScope.path, refusalScope.key] : [accountId]],
      [`SELECT feedback_id, account_id, message_id, conversation_id, type, severity, note, provider, model_version,
        world_state_id, world_state_version, created_at FROM message_feedback WHERE account_id = $1 ORDER BY created_at ASC`, [accountId]]
      , [`SELECT import_id, account_id, convert_from(source_bytes, 'UTF8') AS source_text, declaration_version, state, proposed_persona, created_at, retention_expires_at
        FROM oc_imports WHERE account_id = $1 AND retention_expires_at > CURRENT_TIMESTAMP`, [accountId]]
      , [`SELECT review_id, account_id, subject_type, subject_ref, declaration_version, risk_codes, state, reviewer_id, decision_reason, created_at, updated_at
        FROM content_rights_reviews WHERE account_id = $1`, [accountId], '']
      , [`SELECT appeal_id, account_id, review_id, statement, state, created_at FROM content_rights_appeals WHERE account_id = $1`, [accountId], '']
      , [`SELECT decision_id, review_id, account_id, reviewer_id, decision, reason, decided_at
        FROM content_rights_review_decisions WHERE account_id = $1 ORDER BY decided_at ASC`, [accountId], ' ORDER BY rows.decided_at ASC']
      , [`SELECT decision_id, account_id, reviewer_id, decision, reason, created_at
        FROM age_review_decisions WHERE account_id = $1 ORDER BY created_at ASC`, [accountId], ' ORDER BY rows.created_at ASC']
      , [`SELECT job_id, account_id, character_id, asset_id, asset_version, state, attempt_count,
        next_attempt_at, exhausted_at, last_error, created_at, completed_at FROM asset_embedding_jobs WHERE account_id = $1`, [accountId]]
      , [`SELECT dead_letter_id, job_id, account_id, asset_id, attempt_count, error_code, state, replay_count,
        occurred_at, last_replayed_at, last_replayed_by, last_replay_reason_sha256 FROM asset_embedding_dead_letters WHERE account_id = $1`, [accountId]]
      , [`SELECT asset_id, account_id, character_id, embedding::text AS embedding_text, embedding_model_version, created_at, updated_at, version
        FROM relationship_asset_embeddings WHERE account_id = $1`, [accountId]]
      , [`SELECT feedback_id, account_id, category, rating, note, created_at FROM trial_feedback
        WHERE account_id = $1 ORDER BY created_at DESC`, [accountId]]
      , [`SELECT call_id, account_id, conversation_id, character_id, state, end_reason, started_at, ended_at,
        last_activity_at, turn_count, interrupted_turn_count, asr_seconds_used, tts_seconds_used,
        to_jsonb(call_sessions)->>'kind' AS kind, to_jsonb(call_sessions)->>'room_id' AS room_id,
        to_jsonb(call_sessions)->'room_payload_json' AS room_payload_json, to_jsonb(call_sessions)->>'room_version' AS room_version
        FROM call_sessions WHERE account_id = $1`, [accountId]]
      , [`SELECT turn_id, call_session_id, account_id, turn_index, state, user_message_id, assistant_message_id,
        asr_job_id, tts_job_id, audio_bytes, chunk_count, transcript_text, interrupted, failure_code, created_at, ended_at
        FROM call_turns WHERE account_id = $1`, [accountId]]
      // Keep reference history and the global suppression counter out of the small scoped batch.
      , [`SELECT ref_id, message_id, account_id, character_id, conversation_id, refs_json, context_bundle_version, created_at
        FROM message_memory_refs WHERE account_id = $1`, [accountId]]
      , [`SELECT action, reason, count FROM followup_suppression_counters`, []]
    ];
    const coreSnapshotQueries = [
      [`SELECT notice_id, account_id, type, notice_version, state, displayed_at
        FROM required_notices WHERE account_id = $1 AND deleted_at IS NULL AND type='AI_IDENTITY'
        ORDER BY due_at DESC,created_at DESC,notice_id DESC LIMIT 1`, ""],
      [`SELECT character_id, account_id, display_name, status, version, active_persona_version, persona_json, (to_jsonb(characters)->>'active_slot')::smallint AS active_slot
        FROM characters WHERE account_id = $1 AND deleted_at IS NULL`, ""],
      [`SELECT character_id, version, persona_json, changed_fields, note, state, parent_version, evaluation_json, canary_json, rollback_json, restored_from_version, created_at, updated_at
        FROM persona_versions WHERE account_id = $1 ORDER BY version ASC`, " ORDER BY rows.version ASC"],
      [`SELECT world_state_id, account_id, character_id, mood_code, location_code, wardrobe_asset_id, active_event_refs,
        source, state_version, expires_at, reset_at, updated_at FROM character_world_states WHERE account_id = $1`, ""],
      [`SELECT conversation_id, account_id, character_id, status, created_at, retention_expires_at
        FROM conversations WHERE account_id = $1 AND deleted_at IS NULL`, ""],
      [`SELECT notification_id, account_id, dedupe_key, type, title, body, read_at, created_at FROM notifications
        WHERE account_id = $1 ORDER BY created_at DESC LIMIT 50`, " ORDER BY rows.created_at DESC"],
      [`SELECT account_id, character_id, address_terms, taboos, schedule, style, version, updated_at
        FROM user_preferences WHERE account_id = $1`, ""],
    ];
    // Keep the original projections and filters in a single scoped round trip.
    const companionQueries = [
      `SELECT event_id, account_id, character_id, current_asset_id, asset_version, version, domain, event_kind,
        title, scheduled_at, timezone, time_precision, status, clarification_required, source_message_id, created_at, updated_at, deleted_at
        FROM life_events WHERE account_id = $1`,
      `SELECT job_id, account_id, character_id, conversation_id, message_id, captured_revocation_epoch, state,
        attempt_count, next_attempt_at, exhausted_at, last_error, created_at, completed_at
        FROM life_event_extraction_jobs WHERE account_id = $1 AND state IN ('PENDING', 'PROCESSING')`,
      `SELECT grant_id, account_id, character_id, event_id, event_version, followup_kind, channel, allowed_from, expires_at,
        version, state, consented_at, revoked_at, created_at, updated_at FROM followup_grants WHERE account_id = $1`,
      `SELECT job_id, account_id, character_id, event_id, event_version, grant_id, followup_kind, due_at, expires_at, local_date,
        state, lease_owner, lease_expires_at, attempts, next_attempt_at, last_error, created_at, published_at
        FROM followup_jobs WHERE account_id = $1 AND state IN ('PENDING', 'LEASED', 'READY')`,
      `SELECT account_id, local_date, claimed_by, created_at FROM proactive_daily_slots WHERE account_id = $1 AND local_date >= CURRENT_DATE - INTERVAL '2 days'`,
      `SELECT plan_id, account_id, character_id, event_id, template_version, support_mode, title, version, state,
        linked_followup_grant_id, state_reason, expires_at, accepted_at, paused_at, completed_at, cancelled_at, created_at, updated_at
        FROM companion_plans WHERE account_id = $1`,
      `SELECT step_id, plan_id, account_id, step_order, title, estimated_minutes, state, version, created_at, updated_at
        FROM companion_plan_steps WHERE account_id = $1`,
      `SELECT artifact_id, account_id, character_id, type, source_type, source_id, source_version, schema_version, created_at
        FROM artifact_cards WHERE account_id = $1`,
      `SELECT action_id, account_id, character_id, action_type, target_ref, target_version, parameters_digest, state,
        expires_at, result_ref, failure_code, idempotency_key, approved_at, executed_at, created_at, updated_at
        FROM action_requests WHERE account_id = $1`,
    ];
    if(characterDeletionScope){
      const full=sql=>sql.replace(/ AND (?:[a-z]\.)?deleted_at IS NULL/g,'').replace(/ AND state IN \('PENDING', '(?:PROCESSING|LEASED)',? ?'?READY'?\)/g,'');
      for(const query of queries)query[0]=full(query[0]);for(const query of coreSnapshotQueries)query[0]=full(query[0]);for(let i=0;i<companionQueries.length;i++)companionQueries[i]=full(companionQueries[i]);
    }
    const aggregate = (sql, order = '') =>
      `(SELECT COALESCE(jsonb_agg(rows${order}), '[]'::jsonb) FROM (${sql}) rows)`;
    // A defined aggregate order opts small, account-only reads into the snapshot.
    // Keep lock-taking and history-heavy reads as native queries.
    const results = [];
    const batched = [];
    // The per-account transaction already bound app.current_account_id(). In
    // chat and locked email home reads, combine fixed single-account SELECTs
    // in one pg simple-query call
    // per side of the daily lock. No user value is interpolated. Keeping native
    // rowsets preserves timestamps, bigint precision, projection and row order.
    const pendingReads = [];
    async function readBatch() {
      if (!pendingReads.length) return;
      const sql = pendingReads.map(item => item.sql).join(';\n');
      const output = await client.query(sql);
      const sets = Array.isArray(output) ? output : [output];
      if (sets.length !== pendingReads.length || sets.some(set => !Array.isArray(set.rows))) {
        throw new Error('Incomplete PostgreSQL account snapshot');
      }
      pendingReads.forEach(({ index }, offset) => { results[index] = sets[offset]; });
      pendingReads.length = 0;
    }
    for (const [index, [sql, values, order]] of queries.entries()) {
      if (order !== undefined) {
        batched.push({ index, projection: aggregate(sql, order) });
      } else if ((batchHome || shareGrantScope?.conversationId || refusalScope) && values.length === 1 && values[0] === accountId &&
          sql.startsWith('SELECT ') && !sql.includes(';') && !/FOR (?:UPDATE|SHARE)/.test(sql)) {
        pendingReads.push({ index, sql:sql.replace(/\$1\b/g, 'app.current_account_id()') });
      } else {
        await readBatch();
        results[index] = await client.query(sql, values);
      }
    }
    await readBatch();
    const projections = [
      ...coreSnapshotQueries.map(([sql, order]) => aggregate(sql, order)),
      ...companionQueries.map((sql) => aggregate(sql)),
      ...batched.map(({ projection }) => projection)
    ];
    const { rows: [{ scoped_snapshot: snapshots }] } = await client.query(
      `SELECT jsonb_build_array(${projections.join(',\n')}) AS scoped_snapshot`, [accountId]);
    // pg returns timestamptz as Date; restore that shape before the existing mappers.
    const snapshotDates = ['displayed_at', 'reset_at', 'read_at', 'scheduled_at', 'created_at', 'updated_at', 'deleted_at', 'next_attempt_at',
      'exhausted_at', 'completed_at', 'allowed_from', 'expires_at', 'consented_at', 'revoked_at', 'due_at',
      'lease_expires_at', 'published_at', 'accepted_at', 'paused_at', 'cancelled_at', 'approved_at', 'executed_at',
      'backup_deadline', 'sent_at', 'decided_at'];
    const scopedRows = snapshots.map((rows) => rows.map((row) => {
      for (const field of snapshotDates) if (row[field] != null) row[field] = new Date(row[field]);
      return row;
    }));
    const batchedOffset = coreSnapshotQueries.length + companionQueries.length;
    for (const [offset, { index }] of batched.entries()) results[index] = { rows: scopedRows[batchedOffset + offset] };
    const [accountRows, worldStateEventRows, messageRows, conversationSummaryRows, conversationSummaryJobRows, outboxEventRows, candidateRows, assetRows, mediaJobRows, mediaAssetRows, entitlementLedgerRows, subscriptionRows, subscriptionOrderRows, paymentEventRows, paymentQuarantineRows, deletionRows, deletionTargetRows, contactRows, complaintRows, proactiveEventRows, proactiveMessageRows, dailyUsageRows, operationMetricRows, idempotencyRows, messageFeedbackRows, ocImportRows, contentRightsReviewRows, contentRightsAppealRows, contentRightsDecisionRows, ageReviewDecisionRows, assetEmbeddingJobRows, assetEmbeddingDeadLetterRows, assetEmbeddingRows, trialFeedbackRows, callSessionRows, callTurnRows, messageMemoryRefRows, followupSuppressionCounterRows] = results.map((result) => result.rows);
    const [noticeRows, characterRows, personaVersionRows, worldStateRows, conversationRows, notificationRows, userPreferenceRows,
      lifeEventRows, lifeEventExtractionJobRows, followupGrantRows, followupJobRows, proactiveDailySlotRows, companionPlanRows, companionPlanStepRows, artifactCardRows, actionRequestRows] = scopedRows;
    const account = accountRows[0];
    if (account && account.account_id !== accountId) throw new Error('Mismatched PostgreSQL account scope');
    if (historyReadScope && (!account || !noticeRows[0])) throw Object.assign(new Error('RESOURCE_NOT_FOUND'), {code:'RESOURCE_NOT_FOUND',status:404});
    if (!account) throw new Error('Scoped development account was not available after seed');
    store.accounts.set(account.account_id, {
      account_id: account.account_id, account_status: account.account_status, age_status: account.age_status,
      raw_interaction_retention_days: account.retention_policy_id === 'RETENTION_90D' ? 90 : 30,
      automatic_memory_enabled: account.automatic_memory_enabled === true,
      automatic_memory_preference_source: account.automatic_memory_preference_source,
      automatic_memory_prompted: account.automatic_memory_prompted === true,
      automatic_memory_preference_version: Number(account.automatic_memory_preference_version),
      user_pause_state: account.user_pause_state, safety_mode: account.safety_mode, service_mode: account.service_mode,
      revocation_epoch: Number(account.revocation_epoch), realtime_context_version: account.realtime_context_version, required_notice: mapNotice(noticeRows[0]),
      emergency_contact: contactRows[0] ? { contact_name: contactRows[0].contact_name, relationship: contactRows[0].relationship, phone: contactRows[0].phone, consent_version: contactRows[0].consent_version, updated_at: contactRows[0].updated_at } : null,
      interaction_activity: { first_heartbeat_at: null, last_heartbeat_at: null, last_reminder_at: null },
      proactive_preferences: parseJson(account.proactive_preferences_json) ?? { enabled: true, quiet_start_hour: 23, quiet_end_hour: 8, timezone_offset_minutes: 0 }
    });
    for (const row of complaintRows) store.complaints.set(row.complaint_id, { complaint_id: row.complaint_id, account_id: row.account_id, kind: row.kind, target_resource_id: row.target_resource_id, description: row.description, state: row.state, resolution_note: row.resolution_note, created_at: row.created_at, updated_at: row.updated_at });
    for (const row of proactiveEventRows) store.proactiveEvents.set(row.event_id, { event_id: row.event_id, account_id: row.account_id, character_id: row.character_id, type: row.type, title: row.title, due_at: row.due_at ? row.due_at.toISOString() : null, time_of_day_local: row.time_of_day_local === null ? null : Number(row.time_of_day_local), state: row.state, created_at: row.created_at });
    for (const row of proactiveMessageRows) store.proactiveMessages.set(row.message_id, { message_id: row.message_id, account_id: row.account_id, character_id: row.character_id, event_id: row.event_id, kind: row.kind, template_slot: row.template_slot, text: row.text, sent_at: row.sent_at });
    for (const row of dailyUsageRows) {
      const day = databaseDate(row.usage_date);
      store.dailyChatUsage.set(usageKey(row.account_id, `${day}T00:00:00+08:00`), {
        account_id: row.account_id, usage_date: day, chat_rounds: Number(row.chat_rounds),
        billed_input_tokens: Number(row.billed_input_tokens), reserved_input_tokens: Number(row.reserved_input_tokens),
        updated_at: dateTimeValue(row.updated_at)
      });
    }
    for (const row of operationMetricRows) store.operationMetrics.set(row.metric_id, {
      metric_id: row.metric_id, account_id: row.account_id, capability: row.capability, provider: row.provider,
      model_version: row.model_version, input_tokens: Number(row.input_tokens), output_tokens: Number(row.output_tokens),
      latency_ms: Number(row.latency_ms), outcome: row.outcome, created_at: dateTimeValue(row.created_at)
    });
    for (const row of characterRows) store.characters.set(row.character_id, { character_id: row.character_id, account_id: row.account_id, name: row.display_name, status: row.status, active_slot: row.active_slot == null ? null : Number(row.active_slot), version: Number(row.version), active_persona_version: Number(row.active_persona_version ?? row.version), persona: parseJson(row.persona_json) ?? {}, persona_history: [] });
    for (const row of personaVersionRows) {
      const character = store.characters.get(row.character_id);
      if (character) character.persona_history.push({ version: Number(row.version), persona: parseJson(row.persona_json) ?? {}, changed_fields: row.changed_fields ?? [], note: row.note ?? '', state: row.state || 'STABLE', parent_version: row.parent_version === null || row.parent_version === undefined ? null : Number(row.parent_version), evaluation: parseJson(row.evaluation_json), canary: parseJson(row.canary_json), rollback: parseJson(row.rollback_json), ...(row.restored_from_version == null ? {} : { restored_from_version: Number(row.restored_from_version) }), created_at: dateTimeValue(row.created_at), updated_at: dateTimeValue(row.updated_at ?? row.created_at) });
    }
    for (const character of store.characters.values()) character.persona_history.sort((a, b) => a.version - b.version);
    for (const row of worldStateRows) store.worldStates.set(row.character_id, { world_state_id: row.world_state_id, account_id: row.account_id, character_id: row.character_id, mood_code: row.mood_code, location_code: row.location_code, wardrobe_asset_id: row.wardrobe_asset_id, active_event_refs: parseJson(row.active_event_refs) ?? [], source: row.source, state_version: Number(row.state_version), expires_at: row.expires_at ? dateTimeValue(row.expires_at) : null, reset_at: dateTimeValue(row.reset_at), updated_at: dateTimeValue(row.updated_at) });
    for (const row of worldStateEventRows) store.worldStateEvents.set(row.event_id, { event_id: row.event_id, world_state_id: row.world_state_id, account_id: row.account_id, character_id: row.character_id, patch: parseJson(row.patch_json) ?? {}, source_type: row.source_type, previous_version: Number(row.previous_version), new_version: Number(row.new_version), occurred_at: dateTimeValue(row.occurred_at) });
    for (const row of userPreferenceRows) store.userPreferences.set(`${row.account_id}:${row.character_id}`, { account_id: row.account_id, character_id: row.character_id, address_terms: parseJson(row.address_terms) ?? {}, taboos: parseJson(row.taboos) ?? [], schedule: parseJson(row.schedule) ?? {}, style: parseJson(row.style) ?? {}, version: Number(row.version), updated_at: dateTimeValue(row.updated_at) });
    for (const row of callSessionRows) store.callSessions.set(row.call_id, row.kind === 'ROOM' ? decodeRoomCall(row) : { call_id: row.call_id, account_id: row.account_id, conversation_id: row.conversation_id, character_id: row.character_id, state: row.state, end_reason: row.end_reason ?? null, started_at: dateTimeValue(row.started_at), ended_at: row.ended_at ? dateTimeValue(row.ended_at) : null, last_activity_at: dateTimeValue(row.last_activity_at), turn_count: Number(row.turn_count), interrupted_turn_count: Number(row.interrupted_turn_count), asr_seconds_used: Number(row.asr_seconds_used), tts_seconds_used: Number(row.tts_seconds_used) });
    for (const row of callTurnRows) store.callTurns.set(row.turn_id, { turn_id: row.turn_id, call_id: row.call_session_id, account_id: row.account_id, turn_index: Number(row.turn_index), state: row.state, user_message_id: row.user_message_id ?? null, assistant_message_id: row.assistant_message_id ?? null, asr_job_id: row.asr_job_id ?? null, tts_job_id: row.tts_job_id ?? null, audio_bytes: Number(row.audio_bytes), chunk_count: Number(row.chunk_count), transcript_text: row.transcript_text ?? null, interrupted: Boolean(row.interrupted), failure_code: row.failure_code ?? null, created_at: dateTimeValue(row.created_at), ended_at: row.ended_at ? dateTimeValue(row.ended_at) : null });
    for (const row of lifeEventRows) store.lifeEvents.set(row.event_id, { event_id: row.event_id, account_id: row.account_id, character_id: row.character_id, current_asset_id: row.current_asset_id, asset_version: Number(row.asset_version), version: Number(row.version), domain: row.domain, event_kind: row.event_kind, title: row.title, scheduled_at: row.scheduled_at ? dateTimeValue(row.scheduled_at) : null, timezone: row.timezone ?? null, time_precision: row.time_precision, status: row.status, clarification_required: Boolean(row.clarification_required), source_message_id: row.source_message_id ?? null, created_at: dateTimeValue(row.created_at), updated_at: dateTimeValue(row.updated_at), deleted_at: row.deleted_at ? dateTimeValue(row.deleted_at) : null });
    for (const row of lifeEventExtractionJobRows) store.lifeEventExtractionJobs.set(row.job_id, { job_id: row.job_id, account_id: row.account_id, character_id: row.character_id, conversation_id: row.conversation_id, message_id: row.message_id, captured_revocation_epoch: Number(row.captured_revocation_epoch), state: row.state, attempt_count: Number(row.attempt_count), next_attempt_at: dateTimeValue(row.next_attempt_at), exhausted_at: row.exhausted_at ? dateTimeValue(row.exhausted_at) : null, last_error: row.last_error ?? null, created_at: dateTimeValue(row.created_at), completed_at: row.completed_at ? dateTimeValue(row.completed_at) : null });
    for (const row of messageMemoryRefRows) store.messageMemoryRefs.set(row.ref_id, { ref_id: row.ref_id, message_id: row.message_id, account_id: row.account_id, character_id: row.character_id, conversation_id: row.conversation_id, refs_json: parseJson(row.refs_json) ?? { refs: [] }, context_bundle_version: row.context_bundle_version, created_at: dateTimeValue(row.created_at) });
    for (const row of followupGrantRows) store.followupGrants.set(row.grant_id, { grant_id: row.grant_id, account_id: row.account_id, character_id: row.character_id, event_id: row.event_id, event_version: Number(row.event_version), followup_kind: row.followup_kind, channel: row.channel, allowed_from: dateTimeValue(row.allowed_from), expires_at: dateTimeValue(row.expires_at), version: Number(row.version), state: row.state, consented_at: dateTimeValue(row.consented_at), revoked_at: row.revoked_at ? dateTimeValue(row.revoked_at) : null, created_at: dateTimeValue(row.created_at), updated_at: dateTimeValue(row.updated_at) });
    for (const row of followupJobRows) store.followupJobs.set(row.job_id, { job_id: row.job_id, account_id: row.account_id, character_id: row.character_id, event_id: row.event_id, event_version: Number(row.event_version), grant_id: row.grant_id, followup_kind: row.followup_kind, due_at: dateTimeValue(row.due_at), expires_at: dateTimeValue(row.expires_at), local_date: databaseDate(row.local_date), state: row.state, lease_owner: row.lease_owner ?? null, lease_expires_at: row.lease_expires_at ? dateTimeValue(row.lease_expires_at) : null, attempts: Number(row.attempts), next_attempt_at: dateTimeValue(row.next_attempt_at), last_error: row.last_error ?? null, created_at: dateTimeValue(row.created_at), published_at: row.published_at ? dateTimeValue(row.published_at) : null });
    for (const row of proactiveDailySlotRows) store.proactiveDailySlots.set(`${row.account_id}:${databaseDate(row.local_date)}`, { account_id: row.account_id, local_date: databaseDate(row.local_date), claimed_by: row.claimed_by, created_at: dateTimeValue(row.created_at) });
    for (const row of companionPlanRows) store.companionPlans.set(row.plan_id, { plan_id: row.plan_id, account_id: row.account_id, character_id: row.character_id, event_id: row.event_id ?? null, template_version: row.template_version, support_mode: row.support_mode, title: row.title, version: Number(row.version), state: row.state, linked_followup_grant_id: row.linked_followup_grant_id ?? null, state_reason: row.state_reason ?? null, expires_at: row.expires_at ? dateTimeValue(row.expires_at) : null, accepted_at: row.accepted_at ? dateTimeValue(row.accepted_at) : null, paused_at: row.paused_at ? dateTimeValue(row.paused_at) : null, completed_at: row.completed_at ? dateTimeValue(row.completed_at) : null, cancelled_at: row.cancelled_at ? dateTimeValue(row.cancelled_at) : null, created_at: dateTimeValue(row.created_at), updated_at: dateTimeValue(row.updated_at) });
    for (const row of companionPlanStepRows) store.companionPlanSteps.set(row.step_id, { step_id: row.step_id, plan_id: row.plan_id, account_id: row.account_id, step_order: Number(row.step_order), title: row.title, estimated_minutes: row.estimated_minutes === null || row.estimated_minutes === undefined ? null : Number(row.estimated_minutes), state: row.state, version: Number(row.version), created_at: dateTimeValue(row.created_at), updated_at: dateTimeValue(row.updated_at) });
    for (const row of artifactCardRows) store.artifactCards.set(row.artifact_id, { artifact_id: row.artifact_id, account_id: row.account_id, character_id: row.character_id, type: row.type, source_type: row.source_type, source_id: row.source_id, source_version: Number(row.source_version), schema_version: row.schema_version, created_at: dateTimeValue(row.created_at) });
    for (const row of actionRequestRows) store.actionRequests.set(row.action_id, { action_id: row.action_id, account_id: row.account_id, character_id: row.character_id, action_type: row.action_type, target_ref: row.target_ref, target_version: row.target_version === null || row.target_version === undefined ? null : Number(row.target_version), parameters_digest: row.parameters_digest, state: row.state, expires_at: dateTimeValue(row.expires_at), result_ref: row.result_ref ?? null, failure_code: row.failure_code ?? null, idempotency_key: row.idempotency_key, approved_at: row.approved_at ? dateTimeValue(row.approved_at) : null, executed_at: row.executed_at ? dateTimeValue(row.executed_at) : null, created_at: dateTimeValue(row.created_at), updated_at: dateTimeValue(row.updated_at) });
    for (const row of followupSuppressionCounterRows) store.followupSuppressionCounters.set(`${row.action}|${row.reason}`, Number(row.count));
    for (const row of conversationRows) store.conversations.set(row.conversation_id, { conversation_id: row.conversation_id, account_id: row.account_id, character_id: row.character_id, status: mapConversationState(row.status), created_at: row.created_at,
      ...(row.retention_expires_at ? { retention_expires_at: dateTimeValue(row.retention_expires_at) } : {}) });
    for (const row of messageRows) store.messages.set(row.message_id, { ...(row.memory_revoked_at ? { memory_revoked_at: dateTimeValue(row.memory_revoked_at) } : {}), memory_turn: parseJson(row.memory_turn) ?? null, memory_refused: Boolean(row.memory_refused), message_id: row.message_id, conversation_id: row.conversation_id, actor: row.actor, text: row.text, attachments: parseJson(row.attachments) ?? [], shared_dependencies: parseJson(row.shared_dependencies) ?? [], provider: row.provider, model_version: row.model_version, ai_generated: row.ai_generated, world_state_id: row.world_state_id, world_state_version: row.world_state_version === null ? null : Number(row.world_state_version), call_session_id: row.call_session_id ?? null, created_at: row.created_at, retention_expires_at: row.retention_expires_at ? dateTimeValue(row.retention_expires_at) : null, ...(row.version ? { source_version: String(row.version), safety_level: row.safety_level } : {}) });
    for (const row of conversationSummaryRows) store.conversationSummaries.set(row.summary_id, { summary_id: row.summary_id, account_id: row.account_id, conversation_id: row.conversation_id, source_from_id: row.source_from_id, source_to_id: row.source_to_id, text: row.text, model_route_id: row.model_route_id, prompt_version: row.prompt_version, source_checksum: row.source_checksum, revocation_epoch: Number(row.revocation_epoch), state: row.state, created_at: dateTimeValue(row.created_at), invalidated_at: row.invalidated_at ? dateTimeValue(row.invalidated_at) : null, retention_expires_at: dateTimeValue(row.retention_expires_at) });
    for (const row of conversationSummaryJobRows) store.conversationSummaryJobs.set(row.job_id, {
      captured_character_version: row.captured_character_version == null ? null : Number(row.captured_character_version),
      summary_scope: parseJson(row.summary_scope) ?? null, allow_previous_summary: row.allow_previous_summary === true,
      exhausted_at: row.exhausted_at ? dateTimeValue(row.exhausted_at) : null, job_id: row.job_id, account_id: row.account_id, conversation_id: row.conversation_id, source_to_id: row.source_to_id, captured_revocation_epoch: Number(row.captured_revocation_epoch), state: row.state, attempt_count: Number(row.attempt_count), next_attempt_at: dateTimeValue(row.next_attempt_at), last_error: row.last_error, created_at: dateTimeValue(row.created_at), completed_at: row.completed_at ? dateTimeValue(row.completed_at) : null });
    for (const row of outboxEventRows) store.outboxEvents.set(row.event_id, { event_id: row.event_id, account_id: row.account_id, character_id: row.character_id, aggregate_type: row.aggregate_type, aggregate_id: row.aggregate_id, event_type: row.event_type, payload: parseJson(row.payload_json) ?? {}, occurred_at: dateTimeValue(row.occurred_at) });
    for (const row of candidateRows) store.candidates.set(row.candidate_id, { candidate_id: row.candidate_id, account_id: row.account_id, character_id: row.character_id, state: row.state, version: Number(row.version), type: row.type, normalized_value: parseJson(row.normalized_value), display_text: row.display_text, provider: row.provider, expires_at: dateTimeValue(row.expires_at), source_message_id: row.source_message_id, rejected_at: row.rejected_at ? dateTimeValue(row.rejected_at) : null, rejection_undo_until: row.rejection_undo_until ? dateTimeValue(row.rejection_undo_until) : null,
      ...(row.v3_revision_asset_id ? { v3_revision: { asset_id: row.v3_revision_asset_id, asset_version: String(row.v3_revision_asset_version), message_version: String(row.v3_revision_message_version) } } : {}) });
    bindRetentionClock(store, clockOwner, account.retention_observed_at);
    for (const row of assetRows) {
      const asset = { valid_from: row.valid_from ? dateTimeValue(row.valid_from) : null, fact_conflict: row.fact_conflict ?? null, asset_id: row.asset_id, account_id: row.account_id, character_id: row.character_id, type: row.type, value: row.value_json, display_text: row.display_text, state: row.state, index_state: row.index_state || 'PENDING', version: Number(row.version), source_candidate_id: row.source_candidate_id, origin: row.activation_actor === 'SYSTEM' ? 'AUTOMATIC' : 'USER_CONFIRMED', automatic_source_message_id: row.automatic_source_message_id, automatic_policy_version: row.automatic_policy_version, valid_until: row.valid_until ? dateTimeValue(row.valid_until) : null, created_at: row.created_at, deleted_at: row.deleted_at };
      bindAssetClock(asset, row, clockOwner);
      if (row.superseded_by) asset.superseded_by = row.superseded_by;
      store.assets.set(row.asset_id, asset);
    }
    for (const previous of store.assets.values()) {
      const current = previous.superseded_by && store.assets.get(previous.superseded_by);
      if (current && previous.character_id === current.character_id && previous.account_id === current.account_id) {
        current.supersedes_asset_id = previous.asset_id;
      }
    }
    for (const row of mediaJobRows) store.mediaJobs.set(row.job_id, { character_version: row.character_version == null ? null : Number(row.character_version), job_id: row.job_id, account_id: row.account_id, character_id: row.character_id, conversation_id: row.conversation_id, source_message_id: row.source_message_id, input_asset_id: row.input_asset_id, reference_asset_id: row.reference_asset_id, entitlement_id: row.entitlement_id, type: row.type, state: row.state, attempts: Number(row.attempts), provider: row.provider, provider_request_id: row.provider_request_id, provider_job_id: row.provider_job_id, moderation_policy_version: row.moderation_policy_version, result_asset_id: row.result_asset_id, transcript_text: row.transcript_text, transcript_state: row.transcript_state, failure_code: row.failure_code, provider_error_code: row.provider_error_code, world_state_id: row.world_state_id, world_state_version: row.world_state_version === null ? null : Number(row.world_state_version), scene_contract: row.scene_contract, voice_id: row.voice_id, voice_version: row.voice_version, voice_gender: row.voice_gender ?? null, authorization_record_id: row.authorization_record_id, rights_review_id: row.rights_review_id, rights_review_state: row.rights_review_state, tts_text: row.tts_text, emotion_category: row.emotion_category, emotion_intensity: row.emotion_intensity === null || row.emotion_intensity === undefined ? null : Number(row.emotion_intensity), emotion_source: row.emotion_source, tts_speed: row.tts_speed === null || row.tts_speed === undefined ? null : Number(row.tts_speed), created_at: row.created_at });
    for (const row of mediaAssetRows) store.mediaAssets.set(row.asset_id, { asset_id: row.asset_id, account_id: row.account_id, character_id: row.character_id, conversation_id: row.conversation_id, message_id: row.message_id, job_id: row.job_id, type: row.type, state: row.state, media_type: row.media_type, mime_type: row.mime_type, byte_length: Number(row.byte_length), checksum: row.checksum, object_key: row.object_key, object_version: row.object_version, provider: row.provider, provider_request_id: row.provider_request_id, ai_generated: row.ai_generated, aigc_mark_version: row.aigc_mark_version, confirmation_state: row.confirmation_state, moderation_policy_version: row.moderation_policy_version, failure_code: row.failure_code, width: row.width === null ? null : Number(row.width), height: row.height === null ? null : Number(row.height), metadata_stripped: row.metadata_stripped, created_at: row.created_at, deleted_at: row.deleted_at, rights_review_id: row.rights_review_id });
    for (const row of entitlementLedgerRows) store.entitlementLedgers.set(row.entitlement_ledger_id, { entitlement_ledger_id: row.entitlement_ledger_id, account_id: row.account_id, entitlement_id: row.entitlement_id, capability: row.capability, action: row.action, job_id: row.job_id, quantity: Number(row.quantity), reserved_quantity: row.reserved_quantity === null ? null : Number(row.reserved_quantity), idempotency_key: row.idempotency_key, source: row.source, source_event_id: row.source_event_id, created_at: row.created_at });
    // node-postgres returns timestamptz columns as Date objects by default.
    // Domain entitlement checks intentionally use ISO strings, so normalize at
    // the persistence boundary; otherwise a valid trial is treated as expired
    // on the request immediately after it was granted.
    for (const row of subscriptionRows) store.subscriptions.set(row.subscription_id, {
      subscription_id: row.subscription_id, account_id: row.account_id, sku: row.sku, channel: row.channel, state: row.state,
      auto_renew: row.auto_renew, disclosure_version: row.disclosure_version,
      period_start: dateTimeValue(row.period_start), period_end: dateTimeValue(row.period_end),
      grace_period_end: row.grace_period_end ? dateTimeValue(row.grace_period_end) : null,
      refund_status: row.refund_status, transaction_ref_hash: row.transaction_ref_hash,
      created_at: dateTimeValue(row.created_at), updated_at: dateTimeValue(row.updated_at)
    });
    for (const row of subscriptionOrderRows) store.subscriptionOrders.set(row.order_id, { order_id: row.order_id, account_id: row.account_id, subscription_id: row.subscription_id, sku: row.sku, amount_fen: Number(row.amount_fen), currency: row.currency, state: row.state, channel: row.channel, auto_renew: row.auto_renew, disclosure_version: row.disclosure_version, created_at: row.created_at });
    for (const row of paymentEventRows) {
      const result = Object.freeze({ outcome: row.outcome, reason: row.quarantine_reason || undefined, subscription: row.outcome === 'APPLIED' ? store.subscriptions.get(row.subscription_id) || null : null, entitlement_grant: null });
      store.paymentEvents.set(row.provider_event_id, { provider_event_id: row.provider_event_id, account_id: row.account_id, subscription_id: row.subscription_id, event_type: row.event_type, transaction_ref_hash: row.transaction_ref_hash, event_hash: row.event_hash, outcome: row.outcome, quarantine_reason: row.quarantine_reason, effective_at: row.effective_at,
        refund_ref_hash: row.refund_ref_hash, refund_amount_fen: row.refund_amount_fen, refund_currency: row.refund_currency, result });
      if (row.outcome === 'APPLIED') store.paymentTransactionOwners.set(row.transaction_ref_hash, row.account_id);
    }
    for (const row of paymentQuarantineRows) store.paymentEventQuarantines.set(row.provider_event_id, { provider_event_id: row.provider_event_id, reason: row.reason, received_at: row.received_at, resolved_at: row.resolved_at, resolution_note: row.resolution_note });
    for (const row of deletionRows) store.deletionJobs.set(row.deletion_job_id, { deletion_job_id: row.deletion_job_id, account_id: row.account_id, asset_id: row.asset_id, character_id:row.character_id, scope: row.scope, state: row.state, revocation_epoch: Number(row.revocation_epoch), physical_cleanup_state: row.physical_cleanup_state, online_disabled_at: row.online_disabled_at ? dateTimeValue(row.online_disabled_at) : null, backup_deadline: row.backup_deadline ? dateTimeValue(row.backup_deadline) : null, receipt_version: row.receipt_version, created_at: row.created_at, note: row.note });
    for (const row of deletionTargetRows) store.deletionTargets.set(row.deletion_target_id, { deletion_target_id: row.deletion_target_id, deletion_job_id: row.deletion_job_id, account_id: row.account_id, target_type: row.target_type, target_ref: row.target_ref, state: row.state, attempts: Number(row.attempts), provider_receipt: row.provider_receipt, last_error_code: row.last_error_code, created_at: row.created_at, updated_at: row.updated_at });
    for (const target of store.deletionTargets.values()) {
      const job = store.deletionJobs.get(target.deletion_job_id);
      if (!job || job.account_id !== target.account_id) continue;
      if (job.scope === 'CONVERSATION' && target.target_type === 'MESSAGES') job.conversation_id = target.target_ref;
      if (job.scope === 'LIFE_EVENT' && target.target_type === 'LIFE_EVENT') job.event_id = target.target_ref;
    }
    for (const row of idempotencyRows) store.idempotency.set(store.idempotencyKey(accountId, row.request_method, row.request_path, row.idempotency_key), { bodyHash: row.body_hash, result: { status: row.response_status, body: row.response_body } });
    for (const row of messageFeedbackRows) store.messageFeedback.set(row.feedback_id, { feedback_id: row.feedback_id, account_id: row.account_id, message_id: row.message_id, conversation_id: row.conversation_id, type: row.type, severity: row.severity, note: row.note, provider: row.provider, model_version: row.model_version, world_state_id: row.world_state_id, world_state_version: row.world_state_version === null ? null : Number(row.world_state_version), created_at: dateTimeValue(row.created_at) });
    for (const row of trialFeedbackRows) store.trialFeedback.set(row.feedback_id, { feedback_id: row.feedback_id, account_id: row.account_id, category: row.category, rating: Number(row.rating), note: row.note, created_at: dateTimeValue(row.created_at) });
    for (const row of notificationRows) store.notifications.set(row.notification_id, { notification_id: row.notification_id, account_id: row.account_id, dedupe_key: row.dedupe_key, type: row.type, title: row.title, body: row.body, read: Boolean(row.read_at), read_at: row.read_at ? dateTimeValue(row.read_at) : null, created_at: dateTimeValue(row.created_at) });
    for (const row of ocImportRows) store.ocImports.set(row.import_id, { import_id: row.import_id, account_id: row.account_id, source_text: row.source_text, declaration_version: row.declaration_version, state: row.state, proposed_persona: parseJson(row.proposed_persona) ?? {}, created_at: dateTimeValue(row.created_at), retention_expires_at: dateTimeValue(row.retention_expires_at) });
    for (const row of contentRightsReviewRows) store.contentRightsReviews.set(row.review_id, { review_id: row.review_id, account_id: row.account_id, subject_type: row.subject_type, subject_ref: row.subject_ref, declaration_version: row.declaration_version, risk_codes: row.risk_codes ?? [], state: row.state, reviewer_id: row.reviewer_id, decision_reason: row.decision_reason, created_at: dateTimeValue(row.created_at), updated_at: dateTimeValue(row.updated_at) });
    for (const row of contentRightsAppealRows) store.contentRightsAppeals.set(row.appeal_id, { appeal_id: row.appeal_id, account_id: row.account_id, review_id: row.review_id, statement: row.statement, state: row.state, created_at: dateTimeValue(row.created_at) });
    for (const row of contentRightsDecisionRows) store.contentRightsDecisions.set(row.decision_id, { decision_id: row.decision_id, review_id: row.review_id, account_id: row.account_id, reviewer_id: row.reviewer_id, decision: row.decision, reason: row.reason, decided_at: dateTimeValue(row.decided_at) });
    for (const row of ageReviewDecisionRows) store.ageReviewDecisions.set(row.decision_id, { decision_id: row.decision_id, account_id: row.account_id, reviewer_id: row.reviewer_id, decision: row.decision, reason: row.reason, created_at: dateTimeValue(row.created_at) });
    for (const row of assetEmbeddingJobRows) store.assetEmbeddingJobs.set(row.job_id, { job_id: row.job_id, account_id: row.account_id, character_id: row.character_id, asset_id: row.asset_id, asset_version: Number(row.asset_version), state: row.state, attempt_count: Number(row.attempt_count), next_attempt_at: dateTimeValue(row.next_attempt_at), exhausted_at: row.exhausted_at ? dateTimeValue(row.exhausted_at) : null, last_error: row.last_error, created_at: dateTimeValue(row.created_at), completed_at: row.completed_at ? dateTimeValue(row.completed_at) : null });
    for (const row of assetEmbeddingDeadLetterRows) store.assetEmbeddingDeadLetters.set(row.dead_letter_id, { dead_letter_id: row.dead_letter_id, job_id: row.job_id, account_id: row.account_id, asset_id: row.asset_id, attempt_count: Number(row.attempt_count), error_code: row.error_code, state: row.state, replay_count: Number(row.replay_count), occurred_at: dateTimeValue(row.occurred_at), last_replayed_at: row.last_replayed_at ? dateTimeValue(row.last_replayed_at) : null, last_replayed_by: row.last_replayed_by, last_replay_reason_sha256: row.last_replay_reason_sha256 });
    for (const row of assetEmbeddingRows) {
      let embedding = null;
      try {
        // pgvector 的 text 形如 "[0.1,0.2,...]"，本身是合法 JSON 数组。
        embedding = row.embedding_text ? JSON.parse(String(row.embedding_text).replace(/\s+/g, '')).map(Number) : null;
      } catch { embedding = null; }
      if (Array.isArray(embedding)) store.assetEmbeddings.set(row.asset_id, { asset_id: row.asset_id, account_id: row.account_id, character_id: row.character_id, embedding, embedding_model_version: row.embedding_model_version, created_at: dateTimeValue(row.created_at), updated_at: dateTimeValue(row.updated_at), version: Number(row.version) });
    }
    if (interactionExportScope) {
      for (const [table, collection, id] of [
        ['companion_room_summaries', 'companionRoomSummaries', 'summary_id'],
        ['companion_rooms', 'companionRooms', 'room_id'],
        ['companion_activities', 'companionActivities', 'activity_id'],
        ['companion_journal_entries', 'companionJournalEntries', 'entry_id'],
        ['companion_jobs', 'companionJobs', 'job_id']
      ]) {
        const exists = await client.query('SELECT to_regclass($1) AS table_name', [`public.${table}`]);
        if (!exists.rows[0]?.table_name) continue;
        const rows = await client.query(`SELECT payload_json,version FROM ${table} WHERE account_id=$1`, [accountId]);
        for (const row of rows.rows) {
          const item = { ...row.payload_json, version: Number(row.version) };
          store[collection].set(item[id], item);
        }
      }
    }
    if (interactionExportScope) {
      const exists = await client.query("SELECT to_regclass('public.companion_room_messages') AS table_name");
      if (exists.rows[0]?.table_name) {
        const rows = await client.query(`SELECT payload_json FROM companion_room_messages WHERE account_id=$1 AND (payload_json->>'retention_expires_at')::timestamptz>now() AND COALESCE(payload_json->>'state','COMMITTED')='COMMITTED' ORDER BY room_id,seq`, [accountId]);
        for (const row of rows.rows) store.companionRoomMessages.set(row.payload_json.message_id,row.payload_json);
      }
    }
    if (roomCallScope?.callId) {
      const call=store.callSessions.get(roomCallScope.callId);
      if (call?.account_id===accountId && call.kind==='ROOM') await loadRoomState(client,store,accountId,{roomId:call.room_id});
    }
    if(historyReadScope){const conversation=store.conversations.get(historyReadScope.conversationId);if(conversation?.account_id===accountId)await loadShareGrants(client,store,accountId,{targetCharacterId:conversation.character_id});}
    if(shareGrantScope?.mediaAssetId){
      const asset=store.mediaAssets.get(shareGrantScope.mediaAssetId),job=asset?.job_id&&store.mediaJobs.get(asset.job_id),message=job?.source_message_id&&store.messages.get(job.source_message_id);
      if(asset?.account_id===accountId&&message?.shared_dependencies?.length)await loadShareGrants(client,store,accountId,{sourceRefs:message.shared_dependencies.map(ref=>({source_type:ref.source_type,source_id:ref.source_id}))});
    } else if (shareGrantScope?.conversationId) {
      const conversation=store.conversations.get(shareGrantScope.conversationId);
      if(conversation?.account_id===accountId)await loadShareGrants(client,store,accountId,{targetCharacterId:conversation.character_id});
    } else if (shareGrantScope) await loadShareGrants(client,store,accountId,shareGrantScope);
    if (interactionExportScope && (await client.query("SELECT to_regclass('public.companion_share_grants') AS table_name")).rows[0]?.table_name) await loadShareGrants(client,store,accountId,{exportOnly:true,exportSources:true});
    const sharedTargetRoom=roomScope?.roomId || (roomCallScope?.callId && store.callSessions.get(roomCallScope.callId)?.room_id);
    if (sharedTargetRoom && (await client.query("SELECT to_regclass('public.companion_share_grants') AS table_name")).rows[0]?.table_name) await loadShareGrants(client,store,accountId,{targetRoomId:sharedTargetRoom});
    if (roomListScope) store.roomListRows = await listRoomMetadata(client, accountId, roomListScope);
    if (roomEventScope) await loadRoomEvents(client,store,accountId,roomEventScope);
    if (roomSummaryScope || roomScope?.roomId || roomCallScope?.callId) { const summaryRoomId=roomSummaryScope?.roomId||roomScope?.roomId||store.callSessions.get(roomCallScope.callId)?.room_id; if(summaryRoomId)await require("./postgres-room-summaries").loadRoomSummaries(client,store,accountId,{roomId:summaryRoomId,sourceIds:roomSummaryScope?.sourceIds,requestId:roomSummaryScope?.requestId}); }
    if (roomScope?.roomId) await loadRoomState(client, store, accountId, roomScope);
    // Voice bindings are read only, and only for members of the scoped room.
    // Older schemas have no bindings and therefore cannot authorize a real voice.
    const voiceRoomId=roomScope?.roomId || (roomCallScope?.callId && store.callSessions.get(roomCallScope.callId)?.room_id);
    const voiceRoom=voiceRoomId && store.companionRooms.get(voiceRoomId);
    store.characterVoiceBindings=new Map();
    if(voiceRoom?.participant_ids?.length && (await client.query("SELECT to_regclass('public.character_voice_bindings') AS table_name")).rows[0]?.table_name){
      const rows=await client.query('SELECT account_id,character_id,voice_id,authorization_version,authorization_record_id,rights_review_id,state,revoked_at FROM character_voice_bindings WHERE account_id=$1 AND character_id=ANY($2::uuid[])',[accountId,voiceRoom.participant_ids]);
      for(const row of rows.rows)store.characterVoiceBindings.set(row.character_id,{...row,authorization_version:Number(row.authorization_version)});
    }
    if (activityScope?.storyV2) await require('./postgres-story-v2').loadStory(client,store,accountId);
    else if (activityScope) await loadActivityState(client, store, accountId, activityScope);
    // Character-scoped activity recovery also needs its current chain job so
    // the client can resume read-only polling after navigation or reload.
    if (activityScope && !activityScope.activityId && activityScope.characterId) {
      const activeChain = [...store.companionActivities.values()].find(item => item.type === 'CHAIN');
      if (activeChain) await loadCompanionJob(client,store,accountId,{activityId:activeChain.activity_id});
    }
    if (activityScope?.activityId && !activityScope.includeMessages && companionJobScope?.activityId !== activityScope.activityId
      && store.companionActivities.get(activityScope.activityId)?.type === 'CHAIN') {
      await loadCompanionJob(client,store,accountId,{activityId:activityScope.activityId});
    }
    if (companionJobScope?.jobId || companionJobScope?.activityId || companionJobScope?.recovery) await loadCompanionJob(client, store, accountId, companionJobScope);
    if (journalListScope) store.journalListRows = await listJournalEntries(client, accountId, journalListScope);
    if (journalScope?.entryId) await loadJournalState(client, store, accountId, journalScope);
    if (activitySourceScope) await loadActivityMessageSources(client, store, accountId, activitySourceScope);
    if (roomJournalSourceScope) await require('./postgres-room-journal-sources').loadRoomJournalSources(client, store, accountId, {room_id:roomJournalSourceScope.roomId,domain:'ROOM_REAL',sources:roomJournalSourceScope.sourceRefs});
    for (const item of [...store.companionJobs.values(), ...store.companionJournalEntries.values()]) {
      if (!activityScope?.storyV2 && item.sources?.some(ref => ref.source_type === 'ACTIVITY_MESSAGE')) await loadActivityMessageSources(client, store, accountId, { sourceRefs: item.sources });
    }
    if ((roomScope || companionJobScope || roomCallScope || priorReservation) && lockDailyUsage) {
      const receipts = [...store.companionRoomTurns.values(),...store.companionJobs.values()].flatMap(turn => Object.values(turn.usage_receipts || {}));
      if(roomCallScope) receipts.push(...[...store.callSessions.values()].filter(call=>call.kind==='ROOM').flatMap(call=>Object.values(call.media_usage_receipts||{})));
      // The model can span midnight in the billing timezone.
      if (priorReservation) receipts.push({state:'RESERVED',reservation:priorReservation});
      const dates = [...new Set(receipts
        .filter(receipt => receipt.state === 'RESERVED' && receipt.reservation?.account_id === accountId)
        .map(receipt => receipt.reservation.usage_date)
        .filter(day => typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) && !store.dailyChatUsage.has(`${accountId}:${day}`)))];
      if (dates.length) {
        const oldUsage = await client.query('SELECT account_id,usage_date,chat_rounds,billed_input_tokens,reserved_input_tokens,updated_at FROM daily_chat_usage WHERE account_id=$1 AND usage_date=ANY($2::date[]) ORDER BY usage_date FOR UPDATE', [accountId,dates]);
        for (const row of oldUsage.rows) {
          const day=databaseDate(row.usage_date);
          store.dailyChatUsage.set(usageKey(row.account_id, `${day}T00:00:00+08:00`), { account_id:row.account_id,usage_date:day,
            chat_rounds:Number(row.chat_rounds),billed_input_tokens:Number(row.billed_input_tokens),reserved_input_tokens:Number(row.reserved_input_tokens),updated_at:dateTimeValue(row.updated_at) });
        }
      }
    }
    if(characterDeletionScope)await require('./postgres-character-deletion').loadCharacterDeletionScope(client,store,accountId,characterDeletionScope);
    if(interactionRetentionScope)await loadShareGrants(client,store,accountId,{exportOnly:true,exportSources:true});
    if (memoryV41.enabled(accountId)) await memoryV41.load(store, lockDailyUsage ? shareGrantScope?.conversationId : historyReadScope?.conversationId);
    else if (account.has_scope_table && await require('./memory-scope-exists').hasPersistedScope(client,accountId)) {
      store.memoryV41GuardedId=accountId;
    }
    store.baseline = snapshot(store);
    if(interactionRetentionScope)require('../domain/shared-summary-cleanup').cleanupSharedSummaries(store,accountId);
    return store;
  }

  next() { return randomUUID(); }

  // Internal manual reconciliation uses a fresh, account-only store. Do not
  // load or sync conversations, profile data, caches or unrelated grants.
  async flushManualCycle(subscription, grant) {
    if (subscription.channel !== 'MANUAL_OFFLINE_PAYMENT' || subscription.account_id !== this.accountId) {
      throw Error('MANUAL_SUBSCRIPTION_SCOPE_INVALID');
    }
    await persistSubscription(this.client, subscription, !grant);
    if (!grant) return;
    for (const order of this.subscriptionOrders.values()) await persistSubscriptionOrder(this.client, order, false);
    for (const item of this.entitlementLedgers.values()) await persistEntitlementLedger(this.client, item, false);
    for (const notice of this.notifications.values()) await persistNotification(this.client, notice, false);
  }

  // A2 每日槽位原子竞争（请求侧，手动触发与 Worker 共享每日一条）：INSERT ON
  // CONFLICT 返回布尔，不查数量、不依赖进程内锁；同步写 Map 防 flush 重复。
  // 内存模式由域层 claimDailySlot 承担同语义。
  async claimProactiveDailySlot(localDate, claimedBy) {
    const key = `${this.accountId}:${localDate}`;
    if (this.proactiveDailySlots.has(key)) return false;
    const result = await this.client.query(`INSERT INTO proactive_daily_slots (account_id, local_date, claimed_by)
      VALUES ($1, $2::date, $3) ON CONFLICT (account_id, local_date) DO NOTHING RETURNING account_id`, [this.accountId, localDate, claimedBy]);
    if (result.rowCount === 1) {
      this.proactiveDailySlots.set(key, Object.freeze({ account_id: this.accountId, local_date: localDate, claimed_by: claimedBy, created_at: new Date().toISOString() }));
      return true;
    }
    return false;
  }

  // 语义向量召回（P1-4）：向量维度随 provider 声明（开发 256 / Qwen 1024 等），
  // 但查询向量与存储向量必须同 embedding_model_version——不同版本的向量空间
  // 不可比，版本不一致的资产由 WHERE 直接排除（回退词法召回由上层负责）。
  async rankActiveAssetsByVector({ accountId, characterId, queryVector, embeddingModelVersion, limit = 20 } = {}) {
    if (accountId !== this.accountId || !characterId || !Array.isArray(queryVector) || queryVector.length === 0 || queryVector.length > 2048 || queryVector.some((value) => !Number.isFinite(value))) return [];
    if (typeof embeddingModelVersion !== 'string' || !embeddingModelVersion.trim()) return [];
    const safeLimit = Number.isInteger(limit) && limit > 0 && limit <= 50 ? limit : 20;
    const literal = '[' + queryVector.join(',') + ']';
    const result = await this.client.query(`SELECT embedding.asset_id,
      (embedding.embedding::vector <=> $3::vector)::double precision AS distance
      FROM relationship_asset_embeddings AS embedding
      JOIN relationship_assets AS asset
        ON asset.asset_id = embedding.asset_id
       AND asset.account_id = embedding.account_id
       AND asset.character_id = embedding.character_id
      WHERE embedding.account_id = $1
        AND embedding.character_id = $2
        AND embedding.deleted_at IS NULL
        AND embedding.embedding_model_version = $4
        AND asset.account_id = $1
        AND asset.character_id = $2
        AND asset.state = 'ACTIVE'
        AND asset.deleted_at IS NULL
        AND asset.index_state = 'READY'
        AND asset.version = embedding.version
      ORDER BY embedding.embedding::vector <=> $3::vector, embedding.asset_id
      LIMIT $5`, [this.accountId, characterId, literal, embeddingModelVersion, safeLimit]);
    return result.rows
      .map((row) => ({ asset_id: row.asset_id, score: 1 - Number(row.distance) }))
      .filter((row) => row.asset_id && Number.isFinite(row.score));
  }

  async flush() {
    if (this.roleSessionControls) return flushRoleCreation(this);
    if(this.characterDeletionScopeComplete)require('./postgres-character-deletion').prepareCharacterDeletionFlush(this);
    const before = this.baseline;
    const account = this.account(this.accountId);
    if (changed(before.accounts.get(this.accountId), account)) {
      // A late request must not restore an earlier age decision or reopen a closed account.
      const previous = before.accounts.get(this.accountId);
      const update = await this.client.query(`UPDATE accounts SET age_status = $2, retention_policy_id = $3,
        revocation_epoch = GREATEST(revocation_epoch, $4), account_status = $5, proactive_preferences_json = $6::jsonb
        WHERE account_id = $1 AND age_status = $7 AND account_status = $8`, [
        this.accountId, account.age_status, account.raw_interaction_retention_days === 90 ? 'RETENTION_90D' : 'RETENTION_30D',
        account.revocation_epoch, account.account_status, JSON.stringify(account.proactive_preferences ?? {}),
        previous.age_status, previous.account_status
      ]);
      if (update.rowCount === 0) {
        throw Object.assign(new Error('账号状态已变化，请刷新后重试'), { status: 409, code: 'ACCOUNT_STATE_CHANGED' });
      }
      await this.client.query('UPDATE account_interaction_controls SET safety_mode = $2, user_pause_state = $3 WHERE account_id = $1', [this.accountId, account.safety_mode, account.user_pause_state]);
      await this.client.query('UPDATE required_notices SET state = $2, displayed_at = $3 WHERE notice_id = $1 AND account_id = $4', [account.required_notice.notice_id, mapNoticeState(account.required_notice.state), account.required_notice.displayed_at, this.accountId]);
      await syncEmergencyContact(this.client, this.accountId, account);
    }
    if (account.automatic_memory_prompted && !before.accounts.get(this.accountId).automatic_memory_prompted) {
      await this.client.query('UPDATE accounts SET automatic_memory_prompted = true WHERE account_id = $1', [this.accountId]);
    }
    if (account.automatic_memory_preference_version !== before.accounts.get(this.accountId).automatic_memory_preference_version) {
      await this.client.query('UPDATE accounts SET automatic_memory_enabled = $2, automatic_memory_preference_source = $3, automatic_memory_preference_version = $4 WHERE account_id = $1', [this.accountId, account.automatic_memory_enabled, account.automatic_memory_preference_source, account.automatic_memory_preference_version]);
      await this.client.query(`UPDATE automatic_memory_jobs SET state = 'CANCELLED', lease_id = NULL, result_code = 'PREFERENCE_CHANGED'
        WHERE account_id = $1 AND state IN ('PENDING','PROCESSING')`, [this.accountId]);
    }
    await syncRows(this.client, this.complaints, before.complaints, persistComplaint);
    await syncRows(this.client, this.proactiveEvents, before.proactiveEvents, persistProactiveEvent);
    await syncRows(this.client, this.proactiveMessages, before.proactiveMessages, persistProactiveMessage);
    await syncRows(this.client, this.dailyChatUsage, before.dailyChatUsage, persistDailyChatUsage);
    assertAppendOnly(before.operationMetrics, this.operationMetrics);
    await syncRows(this.client, this.operationMetrics, before.operationMetrics, persistOperationMetric);
    const retentionDays = account.raw_interaction_retention_days === 90 ? 90 : 30;
    await syncRows(this.client, this.characters, before.characters, (client, item, exists) => persistCharacter(client, item, exists, before.characters.get(item.character_id)));
    await syncRows(this.client, this.worldStates, before.worldStates, persistWorldState);
    await syncRows(this.client, this.userPreferences, before.userPreferences, persistUserPreferences);
    assertAppendOnly(before.worldStateEvents, this.worldStateEvents);
    await syncRows(this.client, this.worldStateEvents, before.worldStateEvents, persistWorldStateEvent);
    // Migration 070 clears the source FK on physical message removal. Move
    // the current assertion first, while the previous source still exists.
    // The deferred proof trigger checks the completed transaction.
    const moved = new Set();
    if (this.memoryV41Loaded && this.messages.size < before.messages.size) {
      for (const [id,asset] of this.assets) {
        const previous=before.assets.get(id);
        if (previous?.automatic_source_message_id && !this.messages.has(previous.automatic_source_message_id) &&
            await memoryV41.persistRotation(this,previous,asset)) moved.add(id);
      }
    }
    await syncRows(this.client, this.conversations, before.conversations, (client, item, exists) => persistConversation(client, item, exists, retentionDays));
    // call_sessions 必须先于 messages：messages.call_session_id 外键依赖本表行。
    await syncRows(this.client, this.callSessions, before.callSessions, (client, item, exists) =>
      item.kind === 'ROOM' ? persistRoomCall(client, item, before.callSessions.get(item.call_id)) : persistCallSession(client, item, exists));
    await syncRows(this.client, this.conversationSummaries, before.conversationSummaries, persistConversationSummary, deleteConversationSummary);
    await syncRows(this.client, this.conversationSummaryJobs, before.conversationSummaryJobs, persistConversationSummaryJob);
    assertAppendOnly(before.outboxEvents, this.outboxEvents);
    await syncRows(this.client, this.outboxEvents, before.outboxEvents, persistOutboxEvent);
    const newMessageJobs = new Map();
    for (const job of this.automaticMemoryJobs) {
      if (!newMessageJobs.has(job.messageId)) newMessageJobs.set(job.messageId, job);
    }
    const newMessageRefs = new Map([...this.messageMemoryRefs.values()]
      .filter((ref) => !before.messageMemoryRefs.has(ref.ref_id))
      .map((ref) => [ref.message_id, ref]));
    const inlineRefIds = new Set();
    // Message content remains available in history. Raising the source version
    // invalidates topic dependencies and prevents late consolidation writes.
    const revoked = [...this.messages.values()].filter(message => message.memory_revoked_at &&
      before.messages.has(message.message_id) && !before.messages.get(message.message_id).memory_revoked_at);
    if (revoked.length) {
      const ids = revoked.map(message => message.message_id);
      const result = await this.client.query(`UPDATE messages m SET memory_revoked_at = $3::timestamptz, version = m.version + 1
        FROM conversations c WHERE c.conversation_id = m.conversation_id AND c.account_id = $1
          AND m.message_id = ANY($2::uuid[]) AND m.memory_revoked_at IS NULL AND m.deleted_at IS NULL`,
      [this.accountId, ids, revoked[0].memory_revoked_at]);
      if (result.rowCount !== ids.length) throw new Error('MEMORY_SOURCE_REVOCATION_CONFLICT');
      await this.client.query(`UPDATE automatic_memory_jobs SET state = 'CANCELLED', lease_id = NULL, result_code = 'SOURCE_REVOKED'
        WHERE account_id = $1 AND message_id = ANY($2::uuid[]) AND state IN ('PENDING','PROCESSING')`, [this.accountId, ids]);
    }
    await syncRows(this.client, this.messages, before.messages, (client, item, exists) => {
      const job = exists ? undefined : newMessageJobs.get(item.message_id);
      if (job) newMessageJobs.delete(item.message_id);
      const ref = !exists && !job ? newMessageRefs.get(item.message_id) : undefined;
      if (ref) inlineRefIds.add(ref.ref_id);
      if (exists && item.memory_revoked_at) return;
      if (exists && this.memoryV41Loaded) return memoryV41.finishMessage(this,item,before.messages.get(item.message_id));
      return persistMessage(client, item, exists, retentionDays, job, this.accountId, ref);
    }, deleteMessage);
    // A job for an already persisted source still uses the idempotent insert.
    for (const job of newMessageJobs.values()) {
      await this.client.query(
        `INSERT INTO automatic_memory_jobs (message_id, account_id, preference_version, revocation_epoch, mode, source_utc_offset_minutes)
          VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (message_id) DO NOTHING`,
        [job.messageId, this.accountId, job.preferenceVersion, job.revocationEpoch, job.mode, job.sourceUtcOffsetMinutes]
      );
    }
    await syncRows(this.client, this.candidates, before.candidates, persistCandidate);
    // The legacy writer needs a new id before linking the superseded row.
    // The isolated writer releases a conflicting active key first and validates
    // the forward link at commit. Both writes remain atomic.
    const replacing = this.memoryV41Loaded && [...this.assets.values()].some(a =>
      before.assets.get(a.asset_id)?.state === 'ACTIVE' && a.state !== 'ACTIVE');
    const updateAssets=async()=>{
      for (const [id,asset] of this.assets) {
        const previous=before.assets.get(id);
        if (!previous || moved.has(id) || !changed(previous,asset)) continue;
        if (this.memoryV41Loaded && await memoryV41.persistRotation(this,previous,asset)) continue;
        await persistAsset(this.client,asset,true);
      }
    };
    if (replacing) {
      await this.client.query('SET CONSTRAINTS relationship_assets_superseded_by_fkey DEFERRED');
      await updateAssets();
    }
    for (const [id, asset] of this.assets) if (!before.assets.has(id)) await persistAsset(this.client, asset, false);
    if (!replacing) await updateAssets();
    if (this.memoryV41Loaded) await memoryV41.flush(this);
    // OC reviews can reference an import or a reference-image id. Insert the
    // import first, then its review, so reference media can safely carry the
    // rights_review_id foreign key in the same transaction.
    await syncRows(this.client, this.ocImports, before.ocImports, persistOcImport, deleteOcImport);
    await syncRows(this.client, this.contentRightsReviews, before.contentRightsReviews, persistContentRightsReview);
    await syncRows(this.client, this.contentRightsAppeals, before.contentRightsAppeals, persistContentRightsAppeal);
    assertAppendOnly(before.contentRightsDecisions, this.contentRightsDecisions);
    await syncRows(this.client, this.contentRightsDecisions, before.contentRightsDecisions, persistContentRightsDecision);
    assertAppendOnly(before.ageReviewDecisions, this.ageReviewDecisions);
    await syncRows(this.client, this.ageReviewDecisions, before.ageReviewDecisions, persistAgeReviewDecision);
    await syncRows(this.client, this.assetEmbeddingJobs, before.assetEmbeddingJobs, persistAssetEmbeddingJob);
    await syncRows(this.client, this.assetEmbeddingDeadLetters, before.assetEmbeddingDeadLetters, persistAssetEmbeddingDeadLetter);
    for (const assetId of before.assetEmbeddings.keys()) if (!this.assetEmbeddings.has(assetId)) await this.client.query('DELETE FROM relationship_asset_embeddings WHERE asset_id = $1 AND account_id = $2', [assetId, this.accountId]);
    await syncRows(this.client, this.assetEmbeddings, before.assetEmbeddings, persistAssetEmbedding);
    await syncRows(this.client, this.mediaJobs, before.mediaJobs, persistMediaJob);
    // call_turns 的消息/job 引用是弱引用（无外键），但仍放在 mediaJobs 之后，
    // 便于审计行与其锚点 job 在同一事务内先后落库。
    await syncRows(this.client, this.callTurns, before.callTurns, persistCallTurn);
    // 六项能力 A1：事件投影 / 提取任务 / 引用快照。任务行只载在途，终态由
    // 本请求写入（ON CONFLICT 兜底跨请求重复入队）；引用快照按 message_id
    // 覆盖（域层已先删后插，这里防御同事务多次落库）。
    await syncRows(this.client, this.lifeEvents, before.lifeEvents, persistLifeEvent);
    await syncRows(this.client, this.lifeEventExtractionJobs, before.lifeEventExtractionJobs, persistLifeEventExtractionJob);
    await syncRows(this.client, this.messageMemoryRefs, before.messageMemoryRefs,
      (client, ref, exists) => inlineRefIds.has(ref.ref_id) ? undefined : persistMessageMemoryRef(client, ref, exists), deleteMessageMemoryRef);
    // 六项能力 A2：许可/任务/槽位。任务 UPDATE 守卫在途三态——0 行说明独立
    // Worker 已终结该任务（PUBLISHED 等），取消落空是合法竞态结果，跳过不回写
    //（方案：消息先提交则不声称能撤回已被看到的内容）。
    await syncRows(this.client, this.followupGrants, before.followupGrants, persistFollowupGrant);
    await syncRows(this.client, this.followupJobs, before.followupJobs, persistFollowupJob);
    await syncRows(this.client, this.proactiveDailySlots, before.proactiveDailySlots, persistProactiveDailySlot);
    for (const [id,item] of this.companionRooms) if (changed(before.companionRooms.get(id),item)) await persistRoom(this.client,item,before.companionRooms.get(id));
    for (const [id,item] of this.companionRoomSummaries) if(changed(before.companionRoomSummaries.get(id),item)) await require("./postgres-room-summaries").persistRoomSummary(this.client,item,before.companionRoomSummaries.get(id));
    for (const [id,item] of this.companionShareGrants) if (changed(before.companionShareGrants.get(id),item)) await persistShareGrant(this.client,item,before.companionShareGrants.get(id));
    // Release old generators before inserting a replacement for an interrupting input.
    const changedTurns = [...this.companionRoomTurns].filter(([id,item]) => changed(before.companionRoomTurns.get(id),item));
    changedTurns.sort((a,b) => Number(['PENDING','LEASED'].includes(a[1].state)) - Number(['PENDING','LEASED'].includes(b[1].state)));
    for (const [,item] of changedTurns) await persistRoomTurn(this.client,item);
    for (const [id,item] of this.companionRoomMessages) if (!before.companionRoomMessages.has(id)) await persistRoomMessage(this.client,item);
    for (const [id,item] of this.companionRoomActions) if (!before.companionRoomActions.has(id)) await persistRoomAction(this.client,item);
    for (const [id,item] of this.companionRoomEvents) if (!before.companionRoomEvents.has(id)) await persistRoomEvent(this.client,item);
    // Cancel even jobs absent from a partial request snapshot, atomically with archive.
    for (const character of this.characters.values()) {
      if (character.status !== 'ARCHIVED' || before.characters.get(character.character_id)?.status === 'ARCHIVED') continue;
      const scope = [this.accountId, character.character_id];
      await cancelCharacterRooms(this.client, this.accountId, character.character_id);
      await this.client.query(`UPDATE automatic_memory_jobs j SET state='CANCELLED', lease_id=NULL, result_code='CHARACTER_ARCHIVED'
        FROM messages m JOIN conversations c ON c.conversation_id=m.conversation_id
        WHERE j.message_id=m.message_id AND j.account_id=$1 AND c.account_id=$1 AND c.character_id=$2 AND j.state IN ('PENDING','PROCESSING')`, scope);
      await this.client.query(`UPDATE conversation_summary_jobs j SET state='CANCELLED', completed_at=now(), last_error='CHARACTER_ARCHIVED'
        FROM conversations c WHERE j.conversation_id=c.conversation_id AND j.account_id=$1 AND c.account_id=$1 AND c.character_id=$2 AND j.state IN ('PENDING','PROCESSING')`, scope);
      await this.client.query(`UPDATE followup_jobs SET state='CANCELLED', lease_owner=NULL, lease_expires_at=NULL
        WHERE account_id=$1 AND character_id=$2 AND state IN ('PENDING','LEASED','READY')`, scope);
      // Rolling upgrade compatibility: DB-A installations have no activity tables yet.
      const activityTable = await this.client.query("SELECT to_regclass('public.companion_activities') AS table_name");
      if (activityTable.rows[0]?.table_name) await this.client.query(`UPDATE companion_activities
        SET state='CANCELLED', version=version+1, updated_at=now(),
          payload_json=payload_json || jsonb_build_object('state','CANCELLED','version',version+1,'updated_at',now())
        WHERE account_id=$1 AND character_id=$2 AND state IN ('READY','ACTIVE','PAUSED')`, scope);
      const jobsTable = await this.client.query("SELECT to_regclass('public.companion_jobs') AS table_name");
      if (jobsTable.rows[0]?.table_name) await this.client.query(`UPDATE companion_jobs
        SET state='CANCELLED', version=version+1, epoch=epoch+1, lease_token=NULL, lease_until=NULL, updated_at=now(),
          payload_json=payload_json || jsonb_build_object('state','CANCELLED','version',version+1,'epoch',epoch+1,
            'lease_token',NULL,'lease_until',NULL,'error_code','CHARACTER_ARCHIVED','updated_at',now())
        WHERE account_id=$1 AND character_id=$2 AND state IN ('PENDING','RUNNING')`, scope);
    }
    // 六项能力 A3：计划→步骤（复合 FK 依赖）→卡片→审批。无后台 Worker，
    // 全部写入来自用户操作驱动的请求事务；plan UPDATE 不带版本守卫（同 A1
    // 事件投影：并发裁决在请求事务+域层状态机）。
    for (const [id,item] of this.companionJobs) if (changed(before.companionJobs.get(id),item)) await persistCompanionJob(this.client,item,before.companionJobs.get(id));
    for (const [id,item] of this.companionActivities) if (changed(before.companionActivities.get(id),item)) await persistActivity(this.client,item,before.companionActivities.get(id));
    for (const [id,item] of this.companionActivityActions) if (!before.companionActivityActions.has(id)) await persistActivityAction(this.client,item);
    for (const [id,item] of this.companionActivityMessages) if (changed(before.companionActivityMessages.get(id),item)) await persistActivityMessage(this.client,item,before.companionActivityMessages.get(id));
    for (const [id,item] of this.companionJournalEntries) if (changed(before.companionJournalEntries.get(id),item)) await persistJournal(this.client,item,before.companionJournalEntries.get(id));
    if (this.storyBaseline) await require('./postgres-story-v2').saveStory(this.client,this,this.accountId);
    await syncRows(this.client, this.companionPlans, before.companionPlans, persistCompanionPlan);
    await syncRows(this.client, this.companionPlanSteps, before.companionPlanSteps, persistCompanionPlanStep);
    await syncRows(this.client, this.artifactCards, before.artifactCards, persistArtifactCard);
    await syncRows(this.client, this.actionRequests, before.actionRequests, persistActionRequest);
    // A4 注销清理硬删除落地（演练抓到的缺口：只删内存 Map 时 DB 行残留而
    // 账本已标 COMPLETED）：按 hardDelete 登记的 id 精确发 DELETE。
    await invalidateJournalSources(this.client, this.accountId, changedJournalSources(before, this));
    await drainPendingHardDeletes(this);
    await syncRows(this.client, this.mediaAssets, before.mediaAssets, persistMediaAsset);
    assertAppendOnly(before.entitlementLedgers, this.entitlementLedgers);
    await syncRows(this.client, this.entitlementLedgers, before.entitlementLedgers, persistEntitlementLedger);
    await syncRows(this.client, this.subscriptions, before.subscriptions, persistSubscription);
    await syncRows(this.client, this.subscriptionOrders, before.subscriptionOrders, persistSubscriptionOrder);
    assertAppendOnly(before.paymentEvents, this.paymentEvents);
    await syncRows(this.client, this.paymentEvents, before.paymentEvents, persistPaymentEvent);
    assertAppendOnly(before.paymentEventQuarantines, this.paymentEventQuarantines);
    await syncRows(this.client, this.paymentEventQuarantines, before.paymentEventQuarantines, persistPaymentQuarantine);
    await syncRows(this.client, this.deletionJobs, before.deletionJobs, persistDeletionJob);
    await syncRows(this.client, this.deletionTargets, before.deletionTargets, persistDeletionTarget);
    await syncRows(this.client, this.messageFeedback, before.messageFeedback, persistMessageFeedback);
    await syncRows(this.client, this.trialFeedback, before.trialFeedback, persistTrialFeedback);
    await syncRows(this.client, this.notifications, before.notifications, persistNotification);
    await syncIdempotency(this.client, this, before.idempotency);
    if(this.characterDeletionScopeComplete)await require('./postgres-character-deletion').finishCharacterDeletionFlush(this);
    if (this.roleCreationBaseline) await flushRoleCreation(this);
    if (this.roleCreationMode === 'chat' && this.roleFormalEvents) {
      await require('../role-creation/events').flushFormalEvents(this);
    }
  }
}

async function syncRows(client, current, previous, persist, remove) {
  for (const [id, item] of current) if (changed(previous.get(id), item)) await persist(client, item, previous.has(id));
  if (remove) for (const [id, item] of previous) if (!current.has(id)) await remove(client, item);
}

// A4：注销清理登记的硬删除按 id 精确落地（表名→[主键列, account 过滤列]）。
// 槽位表键是 `${account}:${date}` 复合字符串，单独拆列处理。
async function drainPendingHardDeletes(store) {
  if (store.pendingInteractionAccountDeletion === store.accountId) {
    for (const table of ['companion_room_summaries', 'companion_share_grants', 'companion_room_actions', 'companion_room_messages', 'companion_room_turns', 'companion_room_members', 'companion_rooms', 'companion_journal_sources', 'companion_journal_entries', 'companion_jobs',
      'companion_activity_actions', 'companion_activity_messages', 'companion_activities']) {
      const exists = await store.client.query('SELECT to_regclass($1) AS table_name', [`public.${table}`]);
      if (exists.rows[0]?.table_name) await store.client.query(`DELETE FROM ${table} WHERE account_id=$1`, [store.accountId]);
    }
    store.pendingInteractionAccountDeletion = null;
  }
  const pending = store.pendingHardDeletes;
  if (!pending) return;
  const plan = [
    ['lifeEvents', 'life_events', 'event_id'],
    ['lifeEventExtractionJobs', 'life_event_extraction_jobs', 'job_id'],
    ['messageMemoryRefs', 'message_memory_refs', 'ref_id'],
    ['followupGrants', 'followup_grants', 'grant_id'],
    ['followupJobs', 'followup_jobs', 'job_id'],
    // 步骤先于计划（复合 FK 依赖 companion_plans 行）。
    ['companionPlanSteps', 'companion_plan_steps', 'step_id'],
    ['companionPlans', 'companion_plans', 'plan_id'],
    ['artifactCards', 'artifact_cards', 'artifact_id'],
    ['actionRequests', 'action_requests', 'action_id']
  ];
  for (const [collection, table, column] of plan) {
    const ids = [...pending[collection]];
    if (ids.length === 0) continue;
    await store.client.query(`DELETE FROM ${table} WHERE ${column}::text = ANY($1::text[]) AND account_id = $2`, [ids, store.accountId]);
    pending[collection].clear();
  }
  const slots = [...pending.proactiveDailySlots];
  if (slots.length > 0) {
    for (const key of slots) {
      const separator = key.indexOf(':');
      const accountId = key.slice(0, separator);
      const localDate = key.slice(separator + 1);
      await store.client.query('DELETE FROM proactive_daily_slots WHERE account_id = $1 AND local_date = $2::date', [accountId, localDate]);
    }
    pending.proactiveDailySlots.clear();
  }
}
function assertAppendOnly(previous, current) {
  for (const [id, oldEntry] of previous) {
    const entry = current.get(id);
    if (!entry || changed(oldEntry, entry)) throw new Error('Entitlement ledger entries are append-only');
  }
}
async function persistCharacter(client, item, exists, previous) {
  const personaJson = JSON.stringify(item.persona ?? {});
  const coreChanged = !exists || ['name', 'status', 'persona', 'active_persona_version'].some(key => changed(previous?.[key], item[key]));
  let result = { rowCount: 0 };
  if (!exists) result = await client.query("INSERT INTO characters (character_id, account_id, display_name, status, persona_json, active_persona_version) VALUES ($1, $2, $3, 'ACTIVE', $4::jsonb, $5)", [item.character_id, item.account_id, item.name, personaJson, item.active_persona_version ?? item.version]);
  else if (coreChanged) {
    result = await client.query('UPDATE characters SET display_name = $3, status = $4, persona_json = $5::jsonb, active_persona_version = $6 WHERE character_id = $1 AND account_id = $2 AND version = $7', [item.character_id, item.account_id, item.name, item.status, personaJson, item.active_persona_version ?? item.version, previous.version]);
    if (result.rowCount === 0) throw Object.assign(new Error('角色版本已变化，请刷新后重试'), { status: 409, code: 'VERSION_CONFLICT' });
  }
  for (const entry of item.persona_history ?? []) {
    await client.query(`INSERT INTO persona_versions (character_id, account_id, version, persona_json, changed_fields, note, state, parent_version, evaluation_json, canary_json, rollback_json, created_at, updated_at, restored_from_version)
      VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11::jsonb, COALESCE($12::timestamptz, CURRENT_TIMESTAMP), COALESCE($13::timestamptz, CURRENT_TIMESTAMP), $14)
      ON CONFLICT (character_id, version) DO UPDATE SET state = EXCLUDED.state,
        evaluation_json = EXCLUDED.evaluation_json, canary_json = EXCLUDED.canary_json,
        rollback_json = EXCLUDED.rollback_json, updated_at = EXCLUDED.updated_at
      WHERE persona_versions.account_id = EXCLUDED.account_id
        AND (persona_versions.state, persona_versions.evaluation_json, persona_versions.canary_json, persona_versions.rollback_json)
          IS DISTINCT FROM (EXCLUDED.state, EXCLUDED.evaluation_json, EXCLUDED.canary_json, EXCLUDED.rollback_json)`,
      [item.character_id, item.account_id, entry.version, JSON.stringify(entry.persona ?? {}), entry.changed_fields ?? [], entry.note ?? '', entry.state || 'STABLE', entry.parent_version ?? null, entry.evaluation ? JSON.stringify(entry.evaluation) : null, entry.canary ? JSON.stringify(entry.canary) : null, entry.rollback ? JSON.stringify(entry.rollback) : null, entry.created_at || null, entry.updated_at || null, entry.restored_from_version ?? null]);
  }
  return result;
}
async function persistUserPreferences(client, item, exists) {
  const values = [item.account_id, item.character_id, JSON.stringify(item.address_terms ?? {}), JSON.stringify(item.taboos ?? []), JSON.stringify(item.schedule ?? {}), JSON.stringify(item.style ?? {}), item.version, item.updated_at];
  if (exists) return client.query(`UPDATE user_preferences SET address_terms = $3::jsonb, taboos = $4::jsonb, schedule = $5::jsonb, style = $6::jsonb, version = $7, updated_at = $8::timestamptz
    WHERE account_id = $1 AND character_id = $2`, values);
  return client.query(`INSERT INTO user_preferences (account_id, character_id, address_terms, taboos, schedule, style, version, updated_at)
    VALUES ($1, $2, $3::jsonb, $4::jsonb, $5::jsonb, $6::jsonb, $7, $8::timestamptz)`, values);
}
async function persistWorldState(client, item, exists) {
  const values = [item.world_state_id, item.account_id, item.character_id, item.mood_code, item.location_code, item.wardrobe_asset_id || null, JSON.stringify(item.active_event_refs ?? []), item.source, item.state_version, item.expires_at || null, item.reset_at, item.updated_at];
  if (exists) return client.query(`UPDATE character_world_states SET mood_code = $4, location_code = $5, wardrobe_asset_id = $6, active_event_refs = $7::jsonb,
    source = $8, state_version = $9, expires_at = $10::timestamptz, reset_at = $11::timestamptz, updated_at = $12::timestamptz
    WHERE world_state_id = $1 AND account_id = $2 AND character_id = $3`, values);
  return client.query(`INSERT INTO character_world_states (world_state_id, account_id, character_id, mood_code, location_code, wardrobe_asset_id, active_event_refs, source, state_version, expires_at, reset_at, updated_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10::timestamptz, $11::timestamptz, $12::timestamptz)`, values);
}
async function persistWorldStateEvent(client, item, exists) {
  if (exists) return;
  return client.query(`INSERT INTO world_state_events (event_id, world_state_id, account_id, character_id, patch_json, source_type, previous_version, new_version, occurred_at)
    VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9::timestamptz)`,
  [item.event_id, item.world_state_id, item.account_id, item.character_id, JSON.stringify(item.patch ?? {}), item.source_type, item.previous_version, item.new_version, item.occurred_at]);
}
async function persistConversation(client, item, exists, retentionDays) {
  if (exists) return client.query('UPDATE conversations SET status = $2, deleted_at = $3 WHERE conversation_id = $1 AND account_id = $4', [item.conversation_id, mapConversationStatus(item.status), item.deleted_at || null, item.account_id]);
  return client.query("INSERT INTO conversations (conversation_id, account_id, character_id, status, created_at, retention_expires_at) VALUES ($1, $2, $3, $4, COALESCE($5::timestamptz, CURRENT_TIMESTAMP), COALESCE($5::timestamptz, CURRENT_TIMESTAMP) + make_interval(days => $6))", [item.conversation_id, item.account_id, item.character_id, mapConversationStatus(item.status), item.created_at || null, retentionDays]);
}
async function persistMessage(client, item, exists, retentionDays, job, accountId, ref) {
  if (exists) return client.query(`UPDATE messages SET memory_turn = $3::jsonb, memory_refused = memory_refused OR $4
    WHERE message_id = $1 AND conversation_id = $2 AND deleted_at IS NULL AND memory_revoked_at IS NULL`,
  [item.message_id,item.conversation_id,JSON.stringify(item.memory_turn ?? null),Boolean(item.memory_refused)]);
  const { effectiveChatSource, effectiveChatStartedAt, effectiveChatSessionKey } = require('../domain/effective-chat-turn');
  const metadata = [
    ['memory_turn', item.memory_turn ? JSON.stringify(item.memory_turn) : null, 'jsonb'],
    ['memory_refused', item.memory_refused || null, 'boolean'],
    ['effective_chat_source_id', item[effectiveChatSource], 'uuid'],
    ['effective_chat_started_at', item[effectiveChatStartedAt], 'timestamptz'],
    ['effective_chat_session_key', item[effectiveChatSessionKey], 'uuid']
  ].filter(([, value]) => value != null);
  const sourceColumn = metadata.map(([column]) => ', ' + column).join('');
  const sourceValue = metadata.map(([, , type], index) => `, $${15 + index}::${type}`).join('');
  const offset = metadata.length;
  const insert = `INSERT INTO messages (
    message_id, conversation_id, actor, content_ciphertext, created_at, retention_expires_at, provider, model_version,
    ai_generated, world_state_id, world_state_version, attachments, call_session_id, shared_dependencies${sourceColumn}
  ) VALUES ($1, $2, $3, convert_to($4, 'UTF8'), COALESCE($5::timestamptz, CURRENT_TIMESTAMP),
    LEAST($5::timestamptz, statement_timestamp()) + make_interval(days => $6), $7, $8, $9, $10, $11, $12::jsonb, $13, $14::jsonb${sourceValue})`;
  const values = [item.message_id, item.conversation_id, item.actor, item.text, item.created_at || null, retentionDays,
    item.provider || null, item.model_version || null, Boolean(item.ai_generated), item.world_state_id || null,
    item.world_state_version || null, JSON.stringify(item.attachments ?? []), item.call_session_id || null, JSON.stringify(item.shared_dependencies ?? [])];
  values.push(...metadata.map(([, value]) => value));
  if (ref) return client.query(`WITH source AS (${insert} RETURNING message_id, conversation_id)
    INSERT INTO message_memory_refs (ref_id, message_id, account_id, character_id, conversation_id, refs_json, context_bundle_version, created_at)
    SELECT $${15 + offset}, message_id, $${16 + offset}, $${17 + offset}, conversation_id, $${18 + offset}::jsonb, $${19 + offset}, $${20 + offset}::timestamptz FROM source
    ON CONFLICT (message_id) DO UPDATE SET refs_json = EXCLUDED.refs_json, context_bundle_version = EXCLUDED.context_bundle_version`,
  [...values, ref.ref_id, ref.account_id, ref.character_id, JSON.stringify(ref.refs_json ?? { refs: [] }), ref.context_bundle_version, ref.created_at]);
  if (!job) return client.query(insert, values);
  return client.query(`WITH source AS (${insert} RETURNING message_id)
    INSERT INTO automatic_memory_jobs (message_id, account_id, preference_version, revocation_epoch, mode, source_utc_offset_minutes)
    SELECT message_id, $${15 + offset}, $${16 + offset}, $${17 + offset}, $${18 + offset}, $${19 + offset} FROM source ON CONFLICT (message_id) DO NOTHING`,
  [...values, accountId, job.preferenceVersion, job.revocationEpoch, job.mode, job.sourceUtcOffsetMinutes]);
}
async function persistCallSession(client, item, exists) {
  if (exists) {
    const updateValues = [item.call_id, item.account_id, item.state, item.end_reason ?? null, item.ended_at || null, item.last_activity_at || null, item.turn_count, item.interrupted_turn_count, item.asr_seconds_used, item.tts_seconds_used];
    return client.query('UPDATE call_sessions SET state = $3, end_reason = $4, ended_at = $5::timestamptz, last_activity_at = $6::timestamptz, turn_count = $7, interrupted_turn_count = $8, asr_seconds_used = $9, tts_seconds_used = $10 WHERE call_id = $1 AND account_id = $2', updateValues);
  }
  const values = [item.call_id, item.account_id, item.conversation_id, item.character_id, item.state, item.end_reason ?? null, item.started_at || null, item.ended_at || null, item.last_activity_at || null, item.turn_count, item.interrupted_turn_count, item.asr_seconds_used, item.tts_seconds_used];
  return client.query('INSERT INTO call_sessions (call_id, account_id, conversation_id, character_id, state, end_reason, started_at, ended_at, last_activity_at, turn_count, interrupted_turn_count, asr_seconds_used, tts_seconds_used) VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7::timestamptz, CURRENT_TIMESTAMP), $8::timestamptz, COALESCE($9::timestamptz, CURRENT_TIMESTAMP), $10, $11, $12, $13)', values);
}
async function persistCallTurn(client, item, exists) {
  if (exists) {
    const updateValues = [item.turn_id, item.account_id, item.state, item.user_message_id || null, item.assistant_message_id || null, item.asr_job_id || null, item.tts_job_id || null, item.audio_bytes ?? 0, item.chunk_count ?? 0, item.transcript_text || null, Boolean(item.interrupted), item.failure_code || null, item.ended_at || null];
    return client.query('UPDATE call_turns SET state = $3, user_message_id = $4, assistant_message_id = $5, asr_job_id = $6, tts_job_id = $7, audio_bytes = $8, chunk_count = $9, transcript_text = $10, interrupted = $11, failure_code = $12, ended_at = $13::timestamptz WHERE turn_id = $1 AND account_id = $2', updateValues);
  }
  const values = [item.turn_id, item.call_id, item.account_id, item.turn_index, item.state, item.user_message_id || null, item.assistant_message_id || null, item.asr_job_id || null, item.tts_job_id || null, item.audio_bytes ?? 0, item.chunk_count ?? 0, item.transcript_text || null, Boolean(item.interrupted), item.failure_code || null, item.created_at || null, item.ended_at || null];
  return client.query('INSERT INTO call_turns (turn_id, call_session_id, account_id, turn_index, state, user_message_id, assistant_message_id, asr_job_id, tts_job_id, audio_bytes, chunk_count, transcript_text, interrupted, failure_code, created_at, ended_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, COALESCE($15::timestamptz, CURRENT_TIMESTAMP), $16::timestamptz)', values);
}
async function persistMessageFeedback(client, item, exists) {
  if (exists) throw new Error('Message feedback is append-only');
  return client.query('INSERT INTO message_feedback (feedback_id, account_id, message_id, conversation_id, type, severity, note, provider, model_version, world_state_id, world_state_version, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, COALESCE($12::timestamptz, CURRENT_TIMESTAMP))', [item.feedback_id, item.account_id, item.message_id, item.conversation_id, item.type, item.severity, item.note || null, item.provider || null, item.model_version || null, item.world_state_id || null, item.world_state_version || null, item.created_at || null]);
}
async function persistTrialFeedback(client, item, exists) {
  if (exists) throw new Error('Trial feedback is append-only');
  return client.query(`INSERT INTO trial_feedback (feedback_id, account_id, category, rating, note, created_at)
    VALUES ($1, $2, $3, $4, $5, COALESCE($6::timestamptz, CURRENT_TIMESTAMP))`,
  [item.feedback_id, item.account_id, item.category, item.rating, item.note, item.created_at || null]);
}
async function persistNotification(client, item, exists) {
  if (exists) return client.query('UPDATE notifications SET read_at = $3::timestamptz WHERE notification_id = $1 AND account_id = $2', [item.notification_id, item.account_id, item.read ? (item.read_at || new Date().toISOString()) : null]);
  return client.query(`INSERT INTO notifications (notification_id, account_id, dedupe_key, type, title, body, read_at, created_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, COALESCE($8::timestamptz, CURRENT_TIMESTAMP))`,
  [item.notification_id, item.account_id, item.dedupe_key, item.type, item.title, item.body, item.read ? (item.read_at || new Date().toISOString()) : null, item.created_at || null]);
}
async function persistOcImport(client, item, exists) {
  if (exists) throw new Error('OC imports are immutable');
  // `source_bytes` is deliberately not called ciphertext: local development
  // uses bytea for isolation and must not be mistaken for encryption at rest.
  return client.query("INSERT INTO oc_imports (import_id, account_id, source_bytes, declaration_version, state, proposed_persona, created_at, retention_expires_at) VALUES ($1, $2, convert_to($3, 'UTF8'), $4, $5, $6::jsonb, COALESCE($7::timestamptz, CURRENT_TIMESTAMP), $8::timestamptz)", [item.import_id, item.account_id, item.source_text, item.declaration_version, item.state, JSON.stringify(item.proposed_persona), item.created_at || null, item.retention_expires_at]);
}
async function persistContentRightsReview(client, item, exists) {
  if (exists) throw new Error('Content-rights reviews are immutable from the application role');
  return client.query('INSERT INTO content_rights_reviews (review_id, account_id, subject_type, subject_ref, declaration_version, risk_codes, state, decision_reason, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6::text[], $7, $8, COALESCE($9::timestamptz, CURRENT_TIMESTAMP), COALESCE($10::timestamptz, CURRENT_TIMESTAMP))', [item.review_id, item.account_id, item.subject_type, item.subject_ref, item.declaration_version, item.risk_codes, item.state, item.decision_reason, item.created_at || null, item.updated_at || null]);
}
async function persistContentRightsAppeal(client, item, exists) {
  if (exists) throw new Error('Content-rights appeals are append-only');
  return client.query('INSERT INTO content_rights_appeals (appeal_id, account_id, review_id, statement, state, created_at) VALUES ($1, $2, $3, $4, $5, COALESCE($6::timestamptz, CURRENT_TIMESTAMP))', [item.appeal_id, item.account_id, item.review_id, item.statement, item.state, item.created_at || null]);
}
async function persistContentRightsDecision(client, item, exists) {
  if (exists) throw new Error('Content-rights decisions are append-only');
  return client.query('INSERT INTO content_rights_review_decisions (decision_id, review_id, account_id, reviewer_id, decision, reason, decided_at) VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7::timestamptz, CURRENT_TIMESTAMP))', [item.decision_id, item.review_id, item.account_id, item.reviewer_id, item.decision, item.reason, item.decided_at || null]);
}
async function persistAgeReviewDecision(client, item, exists) {
  if (exists) throw new Error('Age-review decisions are append-only');
  return client.query('INSERT INTO age_review_decisions (decision_id, account_id, reviewer_id, decision, reason, created_at) VALUES ($1, $2, $3, $4, $5, COALESCE($6::timestamptz, CURRENT_TIMESTAMP))', [item.decision_id, item.account_id, item.reviewer_id, item.decision, item.reason, item.created_at || null]);
}
async function persistAssetEmbeddingJob(client, item, exists) {
  const values = [item.job_id, item.account_id, item.character_id || null, item.asset_id, item.asset_version, item.state, item.attempt_count, item.next_attempt_at, item.exhausted_at || null, item.last_error || null, item.created_at || null, item.completed_at || null];
  // UPDATE 分支必须只传被引用的参数：未引用的 null 参数（character_id 等）会让
  // PostgreSQL 报 42P18（could not determine data type）。
  if (exists) return client.query('UPDATE asset_embedding_jobs SET state = $3, attempt_count = $4, next_attempt_at = $5::timestamptz, exhausted_at = $6::timestamptz, last_error = $7, completed_at = $8::timestamptz WHERE job_id = $1 AND account_id = $2', [item.job_id, item.account_id, item.state, item.attempt_count, item.next_attempt_at, item.exhausted_at || null, item.last_error || null, item.completed_at || null]);
  return client.query('INSERT INTO asset_embedding_jobs (job_id, account_id, character_id, asset_id, asset_version, state, attempt_count, next_attempt_at, exhausted_at, last_error, created_at, completed_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz, $9::timestamptz, $10, COALESCE($11::timestamptz, CURRENT_TIMESTAMP), $12::timestamptz)', values);
}
async function persistAssetEmbeddingDeadLetter(client, item, exists) {
  if (exists) return client.query('UPDATE asset_embedding_dead_letters SET state = $2, replay_count = $3, last_replayed_at = $4::timestamptz, last_replayed_by = $5, last_replay_reason_sha256 = $6 WHERE dead_letter_id = $1', [item.dead_letter_id, item.state, item.replay_count, item.last_replayed_at || null, item.last_replayed_by || null, item.last_replay_reason_sha256 || null]);
  return client.query('INSERT INTO asset_embedding_dead_letters (dead_letter_id, job_id, account_id, asset_id, attempt_count, error_code, state, replay_count, occurred_at, last_replayed_at, last_replayed_by, last_replay_reason_sha256) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, COALESCE($9::timestamptz, CURRENT_TIMESTAMP), $10::timestamptz, $11, $12)', [item.dead_letter_id, item.job_id, item.account_id, item.asset_id, item.attempt_count, item.error_code, item.state, item.replay_count, item.occurred_at || null, item.last_replayed_at || null, item.last_replayed_by || null, item.last_replay_reason_sha256 || null]);
}
async function persistAssetEmbedding(client, item, exists) {
  const vectorLiteral = '[' + (item.embedding ?? []).join(',') + ']';
  if (exists) return client.query('UPDATE relationship_asset_embeddings SET embedding = $3::vector, embedding_model_version = $4, updated_at = $5::timestamptz, version = $6 WHERE asset_id = $1 AND account_id = $2', [item.asset_id, item.account_id, vectorLiteral, item.embedding_model_version, item.updated_at || null, item.version]);
  return client.query('INSERT INTO relationship_asset_embeddings (asset_id, account_id, character_id, embedding, embedding_model_version, created_at, updated_at, version) VALUES ($1, $2, $3, $4::vector, $5, COALESCE($6::timestamptz, CURRENT_TIMESTAMP), $7::timestamptz, $8)', [item.asset_id, item.account_id, item.character_id || null, vectorLiteral, item.embedding_model_version, item.created_at || null, item.updated_at || null, item.version]);
}
async function deleteMessage(client, item) { return client.query('DELETE FROM messages WHERE message_id = $1 AND conversation_id = $2', [item.message_id, item.conversation_id]); }
async function deleteConversationSummary(client, item) { return client.query('DELETE FROM conversation_summaries WHERE summary_id = $1 AND account_id = $2', [item.summary_id, item.account_id]); }
async function deleteOcImport(client, item) { return client.query('DELETE FROM oc_imports WHERE import_id = $1 AND account_id = $2', [item.import_id, item.account_id]); }
async function persistCandidate(client, item, exists) {
  if (exists) return client.query(`UPDATE memory_candidates SET state = $2, normalized_value = $3, display_text = $4,
    last_transition_actor = $5, version = $6, rejected_at = $7::timestamptz, rejection_undo_until = $8::timestamptz,
    v3_revision_asset_id = $10, v3_revision_asset_version = $11, v3_revision_message_version = $12,
    rejection_clock = $13::jsonb, updated_at = CURRENT_TIMESTAMP WHERE candidate_id = $1 AND account_id = $9`,
    [item.candidate_id, item.state, JSON.stringify(item.normalized_value), item.display_text, 'USER', item.version,
      item.rejected_at || null, item.rejection_undo_until || null, item.account_id, item.v3_revision?.asset_id ?? null,
      item.v3_revision?.asset_version ?? null, item.v3_revision?.message_version ?? null, rejectionStamp(item)]);
  return client.query(`INSERT INTO memory_candidates (candidate_id, account_id, character_id, state, type, normalized_value, display_text, provider, expires_at, source_message_id, rejected_at, rejection_undo_until) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::timestamptz, $12::timestamptz)`, [item.candidate_id, item.account_id, item.character_id, item.state, item.type, JSON.stringify(item.normalized_value), item.display_text, item.provider, item.expires_at, item.source_message_id, item.rejected_at || null, item.rejection_undo_until || null]);
}
async function persistAsset(client, item, exists) { if (exists) return client.query('UPDATE relationship_assets SET state = $2, deleted_at = $3, superseded_by = $5, index_state = $6, fact_conflict = $7 WHERE asset_id = $1 AND account_id = $4', [item.asset_id, item.state, item.deleted_at || null, item.account_id, item.superseded_by || null, item.index_state || 'PENDING', item.fact_conflict ?? null]); return client.query(`INSERT INTO relationship_assets (asset_id, account_id, character_id, type, value_json, display_text, state, index_state, source_candidate_id, activation_actor, automatic_source_message_id, automatic_policy_version, valid_until, fact_conflict) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10, $11, $12, $13::timestamptz, $14)`, [item.asset_id, item.account_id, item.character_id, item.type, JSON.stringify(item.value), item.display_text, item.state, item.index_state || 'PENDING', item.source_candidate_id || null, item.origin === 'AUTOMATIC' ? 'SYSTEM' : 'USER', item.automatic_source_message_id || null, item.automatic_policy_version || null, item.valid_until || null, item.fact_conflict ?? null]); }
async function persistMediaJob(client, item, exists) {
  const values = [item.job_id, item.account_id, item.character_id, item.conversation_id || null, item.source_message_id || null, item.input_asset_id || null, item.reference_asset_id || null, item.entitlement_id || null, item.type, item.state, item.attempts, item.provider || null, item.provider_request_id || null, item.provider_job_id || null, item.moderation_policy_version || null, item.result_asset_id || null, item.transcript_text || null, item.transcript_state || null, item.failure_code || null, item.provider_error_code || null, item.world_state_id || null, item.world_state_version || null, item.scene_contract ? JSON.stringify(item.scene_contract) : null, item.voice_id || null, item.voice_version || null, item.voice_gender || null, item.authorization_record_id || null, item.rights_review_id || null, item.rights_review_state || null, item.tts_text || null, item.emotion_category || null, item.emotion_intensity ?? null, item.emotion_source || null, item.tts_speed ?? null, item.created_at || null, item.character_version ?? null];
  if (exists) {
    // UPDATE must bind only referenced, consecutively numbered parameters.
    // PostgreSQL otherwise raises 42P18 for unused null parameters such as the
    // insert-only character_id/type/created_at values.
    const updateValues = [
      item.job_id, item.account_id, item.conversation_id || null, item.source_message_id || null,
      item.input_asset_id || null, item.reference_asset_id || null, item.entitlement_id || null,
      item.state, item.attempts, item.provider || null, item.provider_request_id || null,
      item.provider_job_id || null, item.moderation_policy_version || null, item.result_asset_id || null,
      item.transcript_text || null, item.transcript_state || null, item.failure_code || null,
      item.provider_error_code || null, item.world_state_id || null, item.world_state_version || null,
      item.scene_contract ? JSON.stringify(item.scene_contract) : null, item.voice_id || null,
      item.voice_version || null, item.voice_gender || null, item.authorization_record_id || null,
      item.rights_review_id || null, item.rights_review_state || null, item.tts_text || null,
      item.emotion_category || null, item.emotion_intensity ?? null, item.emotion_source || null,
      item.tts_speed ?? null, item.character_version ?? null
    ];
    return client.query('UPDATE media_jobs SET conversation_id = $3, source_message_id = $4, input_asset_id = $5, reference_asset_id = $6, entitlement_id = $7, state = $8, attempts = $9, provider = $10, provider_request_id = $11, provider_job_id = $12, moderation_policy_version = $13, result_asset_id = $14, transcript_text = $15, transcript_state = $16, failure_code = $17, provider_error_code = $18, world_state_id = $19, world_state_version = $20, scene_contract = $21::jsonb, voice_id = $22, voice_version = $23, voice_gender = $24, authorization_record_id = $25, rights_review_id = $26, rights_review_state = $27, tts_text = $28, emotion_category = $29, emotion_intensity = $30, emotion_source = $31, tts_speed = $32::numeric, character_version = $33 WHERE job_id = $1 AND account_id = $2', updateValues);
  }
  return client.query('INSERT INTO media_jobs (job_id, account_id, character_id, conversation_id, source_message_id, input_asset_id, reference_asset_id, entitlement_id, type, state, attempts, provider, provider_request_id, provider_job_id, moderation_policy_version, result_asset_id, transcript_text, transcript_state, failure_code, provider_error_code, world_state_id, world_state_version, scene_contract, voice_id, voice_version, voice_gender, authorization_record_id, rights_review_id, rights_review_state, tts_text, emotion_category, emotion_intensity, emotion_source, tts_speed, created_at, character_version) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23::jsonb, $24, $25, $26, $27, $28, $29, $30, $31, $32, $33, $34::numeric, COALESCE($35::timestamptz, CURRENT_TIMESTAMP), $36)', values);
}
async function persistMediaAsset(client, item, exists) {
  if (exists) {
    const updateValues = [
      item.asset_id, item.account_id, item.state, item.byte_length, item.checksum, item.object_key,
      item.provider_request_id || null, item.confirmation_state || null, item.moderation_policy_version || null,
      item.failure_code || null, item.deleted_at || null, item.rights_review_id || null, item.message_id || null, item.object_version ?? null
    ];
    return client.query('UPDATE media_assets SET state = $3, byte_length = $4, checksum = $5, object_key = $6, provider_request_id = $7, confirmation_state = $8, moderation_policy_version = $9, failure_code = $10, deleted_at = $11::timestamptz, rights_review_id = $12, message_id = $13, object_version = $14 WHERE asset_id = $1 AND account_id = $2', updateValues);
  }
  const insertValues = [
    item.asset_id, item.account_id, item.character_id, item.job_id || null, item.type, item.state,
    item.media_type, item.mime_type, item.byte_length, item.checksum, item.object_key, item.provider,
    item.provider_request_id || null, Boolean(item.ai_generated), item.aigc_mark_version,
    item.confirmation_state || null, item.moderation_policy_version || null, item.failure_code || null,
    item.created_at || null, item.rights_review_id || null, item.conversation_id || null, item.message_id || null, item.width || null, item.height || null, item.metadata_stripped ?? null, item.object_version ?? null
  ];
  return client.query('INSERT INTO media_assets (asset_id, account_id, character_id, job_id, type, state, media_type, mime_type, byte_length, checksum, object_key, provider, provider_request_id, ai_generated, aigc_mark_version, confirmation_state, moderation_policy_version, failure_code, created_at, rights_review_id, conversation_id, message_id, width, height, metadata_stripped, object_version) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, COALESCE($19::timestamptz, CURRENT_TIMESTAMP), $20, $21, $22, $23, $24, $25, $26)', insertValues);
}
async function persistEntitlementLedger(client, item, exists) {
  if (exists) return;
  return client.query('INSERT INTO entitlement_ledgers (entitlement_ledger_id, account_id, entitlement_id, capability, action, job_id, quantity, reserved_quantity, idempotency_key, source, source_event_id, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, COALESCE($12::timestamptz, CURRENT_TIMESTAMP))', [item.entitlement_ledger_id, item.account_id, item.entitlement_id, item.capability, item.action, item.job_id || null, item.quantity, item.reserved_quantity ?? null, item.idempotency_key, item.source || null, item.source_event_id || null, item.created_at || null]);
}
async function persistSubscription(client, item, exists) {
  const values = [item.subscription_id, item.account_id, item.sku, item.channel, item.state, Boolean(item.auto_renew), item.disclosure_version, item.period_start || null, item.period_end || null, item.grace_period_end || null, item.refund_status, item.transaction_ref_hash || null, item.created_at || null, item.updated_at || null];
  // Updates bind only the mutable fields. Reusing INSERT's sparse parameter
  // list leaves unused parameters untyped and PostgreSQL rejects it (42P18).
  if (exists) return client.query('UPDATE subscriptions SET state = $3, auto_renew = $4, period_start = $5::timestamptz, period_end = $6::timestamptz, grace_period_end = $7::timestamptz, refund_status = $8, transaction_ref_hash = $9, updated_at = COALESCE($10::timestamptz, CURRENT_TIMESTAMP) WHERE subscription_id = $1 AND account_id = $2',
    [item.subscription_id, item.account_id, item.state, Boolean(item.auto_renew), item.period_start || null, item.period_end || null, item.grace_period_end || null, item.refund_status, item.transaction_ref_hash || null, item.updated_at || null]);
  return client.query('INSERT INTO subscriptions (subscription_id, account_id, sku, channel, state, auto_renew, disclosure_version, period_start, period_end, grace_period_end, refund_status, transaction_ref_hash, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz, $9::timestamptz, $10::timestamptz, $11, $12, COALESCE($13::timestamptz, CURRENT_TIMESTAMP), COALESCE($14::timestamptz, CURRENT_TIMESTAMP))', values);
}
async function persistSubscriptionOrder(client, item, exists) {
  const values = [item.order_id, item.account_id, item.subscription_id, item.sku, item.amount_fen, item.currency, item.state, item.channel, Boolean(item.auto_renew), item.disclosure_version, item.created_at || null];
  if (exists) return client.query('UPDATE subscription_orders SET state = $3 WHERE order_id = $1 AND account_id = $2', [item.order_id, item.account_id, item.state]);
  if (item.channel === 'DEVELOPMENT_SIMULATED') return client.query(`INSERT INTO subscription_orders
    (order_id, account_id, subscription_id, sku, amount_fen, currency, state, channel, auto_renew, disclosure_version, created_at, development_exposure_id)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,statement_timestamp(),
      (SELECT exposure_id FROM development_offer_exposures
       WHERE account_id = $2 AND exposure_id = $11 AND sku = $4 AND amount_fen = $5 AND currency = $6
         AND viewed_at <= statement_timestamp()
         AND viewed_at > statement_timestamp() - INTERVAL '7 days'))`, [...values.slice(0, -1), item.development_exposure_id || null]);
  return client.query('INSERT INTO subscription_orders (order_id, account_id, subscription_id, sku, amount_fen, currency, state, channel, auto_renew, disclosure_version, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, COALESCE($11::timestamptz, CURRENT_TIMESTAMP))', values);
}
async function persistPaymentEvent(client, item, exists) {
  if (exists) return;
  return client.query(`INSERT INTO payment_events (provider_event_id, account_id, subscription_id, event_type, transaction_ref_hash,
    event_hash, outcome, quarantine_reason, effective_at, refund_ref_hash, refund_amount_fen, refund_currency)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::timestamptz, $10, $11, $12)`,
  [item.provider_event_id, item.account_id || null, item.subscription_id || null, item.event_type, item.transaction_ref_hash,
    item.event_hash, item.outcome, item.quarantine_reason || null, item.effective_at,
    item.refund_ref_hash ?? null, item.refund_amount_fen ?? null, item.refund_currency ?? null]);
}
async function persistPaymentQuarantine(client, item, exists) {
  if (exists) return;
  return client.query('INSERT INTO payment_event_quarantines (provider_event_id, reason, received_at) VALUES ($1, $2, $3::timestamptz)', [item.provider_event_id, item.reason, item.received_at]);
}
async function persistDeletionJob(client, item, exists) {
  if (!exists && item.scope !== 'CHARACTER') return client.query(`INSERT INTO deletion_jobs
    (deletion_job_id, account_id, asset_id, scope, state, online_disabled_at, revocation_epoch, physical_cleanup_state, note, backup_deadline, receipt_version)
    VALUES($1,$2,$3,$4,$5,COALESCE($9::timestamptz,CURRENT_TIMESTAMP),$6,$7,$8,$10::timestamptz,$11)`,
  [item.deletion_job_id, item.account_id, item.asset_id, item.scope, item.state, item.revocation_epoch, item.physical_cleanup_state,
    item.note, item.online_disabled_at || null, item.backup_deadline || null, item.receipt_version || null]);
  if (!exists) return client.query(`INSERT INTO deletion_jobs (deletion_job_id, account_id, asset_id, scope, state, online_disabled_at, revocation_epoch, physical_cleanup_state, note, character_id) VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP, $6, $7, $8, $9)`, [item.deletion_job_id, item.account_id, item.asset_id, item.scope, item.state, item.revocation_epoch, item.physical_cleanup_state, item.note, item.character_id||null]);
  // 清理 Worker 的状态流转（ONLINE_DISABLED → COMPLETED）与回执字段。
  return client.query(`UPDATE deletion_jobs SET state = $2, physical_cleanup_state = $3, note = $4, backup_deadline = COALESCE($5::timestamptz, backup_deadline), receipt_version = COALESCE($6, receipt_version), updated_at = CURRENT_TIMESTAMP WHERE deletion_job_id = $1`, [item.deletion_job_id, item.state, item.physical_cleanup_state, item.note, item.backup_deadline || null, item.receipt_version || null]);
}
async function persistDeletionTarget(client, item, exists) {
  if (!exists) return client.query(`INSERT INTO deletion_targets (deletion_target_id, deletion_job_id, account_id, target_type, target_ref, state, attempts, provider_receipt, last_error_code) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`, [item.deletion_target_id, item.deletion_job_id, item.account_id, item.target_type, item.target_ref, item.state, item.attempts, item.provider_receipt, item.last_error_code]);
  return client.query(`UPDATE deletion_targets SET state = $2, attempts = $3, provider_receipt = $4, last_error_code = $5, updated_at = CURRENT_TIMESTAMP WHERE deletion_target_id = $1`, [item.deletion_target_id, item.state, item.attempts, item.provider_receipt, item.last_error_code]);
}
async function syncEmergencyContact(client, accountId, account) {
  const contact = account.emergency_contact;
  if (!contact) return client.query('DELETE FROM emergency_contacts WHERE account_id = $1', [accountId]);
  return client.query(`INSERT INTO emergency_contacts (account_id, contact_name, relationship, phone, consent_version, updated_at)
    VALUES ($1, $2, $3, $4, $5, COALESCE($6::timestamptz, CURRENT_TIMESTAMP))
    ON CONFLICT (account_id) DO UPDATE SET contact_name = $2, relationship = $3, phone = $4, consent_version = $5, updated_at = CURRENT_TIMESTAMP`,
    [accountId, contact.contact_name, contact.relationship, contact.phone, contact.consent_version, contact.updated_at || null]);
}
async function persistComplaint(client, item, exists) {
  if (exists) return client.query('UPDATE complaints SET state = $2, resolution_note = $3, updated_at = CURRENT_TIMESTAMP WHERE complaint_id = $1', [item.complaint_id, item.state, item.resolution_note]);
  return client.query(`INSERT INTO complaints (complaint_id, account_id, kind, target_resource_id, description, state, resolution_note, created_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE($8::timestamptz, CURRENT_TIMESTAMP))`,
    [item.complaint_id, item.account_id, item.kind, item.target_resource_id, item.description, item.state, item.resolution_note, item.created_at || null]);
}
async function persistProactiveEvent(client, item, exists) {
  if (exists) return client.query('UPDATE proactive_events SET state = $2 WHERE event_id = $1', [item.event_id, item.state]);
  return client.query(`INSERT INTO proactive_events (event_id, account_id, character_id, type, title, due_at, time_of_day_local, state, created_at)
    VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7, $8, COALESCE($9::timestamptz, CURRENT_TIMESTAMP))`,
    [item.event_id, item.account_id, item.character_id, item.type, item.title, item.due_at || null, item.time_of_day_local, item.state, item.created_at || null]);
}
async function persistProactiveMessage(client, item) {
  return client.query(`INSERT INTO proactive_messages (message_id, account_id, character_id, event_id, kind, template_slot, text, sent_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE($8::timestamptz, CURRENT_TIMESTAMP))
    ON CONFLICT (message_id) DO NOTHING`,
    [item.message_id, item.account_id, item.character_id, item.event_id, item.kind, item.template_slot, item.text, item.sent_at || null]);
}
async function persistDailyChatUsage(client, item, exists) {
  if (!exists) {
    return client.query(`INSERT INTO daily_chat_usage (account_id, usage_date, chat_rounds, billed_input_tokens, reserved_input_tokens, updated_at)
      VALUES ($1, $2::date, $3, $4, $5, $6::timestamptz)`,
    [item.account_id, item.usage_date, item.chat_rounds, item.billed_input_tokens, item.reserved_input_tokens, item.updated_at]);
  }
  return client.query(`UPDATE daily_chat_usage
    SET chat_rounds = $3, billed_input_tokens = $4, reserved_input_tokens = $5, updated_at = $6::timestamptz
    WHERE account_id = $1 AND usage_date = $2::date`,
  [item.account_id, item.usage_date, item.chat_rounds, item.billed_input_tokens, item.reserved_input_tokens, item.updated_at]);
}
async function persistConversationSummary(client, item, exists) {
  if (exists) return client.query("UPDATE conversation_summaries SET state = $2, invalidated_at = $3::timestamptz, summary_ciphertext=convert_to($5, 'UTF8') WHERE summary_id = $1 AND account_id = $4", [item.summary_id, item.state, item.invalidated_at || null, item.account_id, item.text]);
  return client.query(`INSERT INTO conversation_summaries (summary_id, account_id, conversation_id, source_from_id, source_to_id, summary_ciphertext, model_route_id, prompt_version, source_checksum, revocation_epoch, state, created_at, invalidated_at, retention_expires_at)
    VALUES ($1, $2, $3, $4, $5, convert_to($6, 'UTF8'), $7, $8, $9, $10, $11, $12::timestamptz, $13::timestamptz, $14::timestamptz)`,
  [item.summary_id, item.account_id, item.conversation_id, item.source_from_id, item.source_to_id, item.text, item.model_route_id, item.prompt_version, item.source_checksum, item.revocation_epoch, item.state, item.created_at, item.invalidated_at, item.retention_expires_at]);
}
async function persistConversationSummaryJob(client, item, exists) {
  // API scopes can revoke a job, never overwrite a worker's lease or retry counters.
  if (exists) {
    if (item.state !== 'CANCELLED') throw new Error('SUMMARY_WORKER_SCOPE_REQUIRED');
    return client.query(`UPDATE conversation_summary_jobs SET state='CANCELLED', completed_at=$2::timestamptz, last_error=$3
      WHERE job_id=$1 AND account_id=$4 AND state IN ('PENDING','PROCESSING')`, [item.job_id,item.completed_at,item.last_error || null,item.account_id]);
  }
  return client.query(`INSERT INTO conversation_summary_jobs (job_id, account_id, conversation_id, source_to_id, captured_revocation_epoch, state, attempt_count, next_attempt_at, last_error, created_at, completed_at, captured_character_version, allow_previous_summary, summary_scope)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz, $9, $10::timestamptz, $11::timestamptz, $12, $13, $14::jsonb)`,
  [item.job_id, item.account_id, item.conversation_id, item.source_to_id, item.captured_revocation_epoch, item.state, item.attempt_count, item.next_attempt_at, item.last_error, item.created_at, item.completed_at, item.captured_character_version, item.allow_previous_summary === true, item.summary_scope || null]);
}
async function persistOutboxEvent(client, item, exists) {
  if (exists) throw new Error('Outbox events are append-only in application scope');
  return client.query(`INSERT INTO outbox_events (event_id, account_id, character_id, aggregate_type, aggregate_id, event_type, payload_json, occurred_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::timestamptz)`, [item.event_id, item.account_id, item.character_id, item.aggregate_type, item.aggregate_id, item.event_type, JSON.stringify(item.payload), item.occurred_at]);
}
async function persistLifeEvent(client, item, exists) {
  if (exists) return client.query(`UPDATE life_events SET current_asset_id = $2, asset_version = $3, version = $4, domain = $5, event_kind = $6,
    title = $7, scheduled_at = $8::timestamptz, timezone = $9, time_precision = $10, status = $11, clarification_required = $12,
    source_message_id = $13, updated_at = $14::timestamptz, deleted_at = $15::timestamptz
    WHERE event_id = $1 AND account_id = $16`,
  [item.event_id, item.current_asset_id, item.asset_version, item.version, item.domain, item.event_kind, item.title, item.scheduled_at || null, item.timezone || null, item.time_precision, item.status, item.clarification_required === true, item.source_message_id || null, item.updated_at, item.deleted_at || null, item.account_id]);
  return client.query(`INSERT INTO life_events (event_id, account_id, character_id, current_asset_id, asset_version, version, domain, event_kind,
    title, scheduled_at, timezone, time_precision, status, clarification_required, source_message_id, created_at, updated_at, deleted_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::timestamptz, $11, $12, $13, $14, $15, $16::timestamptz, $17::timestamptz, $18::timestamptz)`,
  [item.event_id, item.account_id, item.character_id, item.current_asset_id, item.asset_version, item.version, item.domain, item.event_kind, item.title, item.scheduled_at || null, item.timezone || null, item.time_precision, item.status, item.clarification_required === true, item.source_message_id || null, item.created_at, item.updated_at, item.deleted_at || null]);
}
async function persistLifeEventExtractionJob(client, item, exists) {
  if (exists) return client.query(`UPDATE life_event_extraction_jobs SET state = $2, attempt_count = $3, next_attempt_at = $4::timestamptz,
    exhausted_at = $5::timestamptz, last_error = $6, completed_at = $7::timestamptz
    WHERE job_id = $1 AND account_id = $8`,
  [item.job_id, item.state, item.attempt_count, item.next_attempt_at, item.exhausted_at || null, item.last_error || null, item.completed_at || null, item.account_id]);
  // ON CONFLICT (message_id)：域层按消息去重，这里兜底跨请求/重放的重复入队
  //（每条用户消息最多一个提取任务，迁移 063 UNIQUE 约束的合同语义）。
  return client.query(`INSERT INTO life_event_extraction_jobs (job_id, account_id, character_id, conversation_id, message_id,
    captured_revocation_epoch, state, attempt_count, next_attempt_at, exhausted_at, last_error, created_at, completed_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::timestamptz, $10::timestamptz, $11, $12::timestamptz, $13::timestamptz)
    ON CONFLICT (message_id) DO NOTHING`,
  [item.job_id, item.account_id, item.character_id, item.conversation_id, item.message_id, item.captured_revocation_epoch, item.state, item.attempt_count, item.next_attempt_at, item.exhausted_at || null, item.last_error || null, item.created_at, item.completed_at || null]);
}
async function persistMessageMemoryRef(client, item, exists) {
  if (exists) return client.query(`UPDATE message_memory_refs SET refs_json = $2::jsonb, context_bundle_version = $3
    WHERE ref_id = $1 AND account_id = $4`,
  [item.ref_id, JSON.stringify(item.refs_json ?? { refs: [] }), item.context_bundle_version, item.account_id]);
  return client.query(`INSERT INTO message_memory_refs (ref_id, message_id, account_id, character_id, conversation_id, refs_json, context_bundle_version, created_at)
    VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8::timestamptz)
    ON CONFLICT (message_id) DO UPDATE SET refs_json = EXCLUDED.refs_json, context_bundle_version = EXCLUDED.context_bundle_version`,
  [item.ref_id, item.message_id, item.account_id, item.character_id, item.conversation_id, JSON.stringify(item.refs_json ?? { refs: [] }), item.context_bundle_version, item.created_at]);
}
async function deleteMessageMemoryRef(client, item) {
  return client.query('DELETE FROM message_memory_refs WHERE ref_id = $1 AND account_id = $2', [item.ref_id, item.account_id]);
}
async function persistFollowupGrant(client, item, exists) {
  if (exists) return client.query(`UPDATE followup_grants SET event_version = $2, allowed_from = $3::timestamptz, expires_at = $4::timestamptz,
    version = $5, state = $6, revoked_at = $7::timestamptz, updated_at = CURRENT_TIMESTAMP
    WHERE grant_id = $1 AND account_id = $8`,
  [item.grant_id, item.event_version, item.allowed_from, item.expires_at, item.version, item.state, item.revoked_at || null, item.account_id]);
  return client.query(`INSERT INTO followup_grants (grant_id, account_id, character_id, event_id, event_version, followup_kind, channel,
    allowed_from, expires_at, version, state, consented_at, revoked_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz, $9::timestamptz, $10, $11, $12::timestamptz, $13::timestamptz)`,
  [item.grant_id, item.account_id, item.character_id, item.event_id, item.event_version, item.followup_kind, item.channel || 'IN_APP', item.allowed_from, item.expires_at, item.version, item.state, item.consented_at, item.revoked_at || null]);
}
async function persistFollowupJob(client, item, exists) {
  if (exists) return client.query(`UPDATE followup_jobs SET state = $2, lease_owner = $3, lease_expires_at = $4::timestamptz,
    attempts = $5, next_attempt_at = $6::timestamptz, last_error = $7, published_at = $8::timestamptz
    WHERE job_id = $1 AND account_id = $9 AND state IN ('PENDING', 'LEASED', 'READY')`,
  [item.job_id, item.state, item.lease_owner || null, item.lease_expires_at, item.attempts, item.next_attempt_at, item.last_error || null, item.published_at || null, item.account_id]);
  // ON CONFLICT (唯一键)：跨请求/重启重放同 (event,version,kind,due_at) 幂等。
  return client.query(`INSERT INTO followup_jobs (job_id, account_id, character_id, event_id, event_version, grant_id, followup_kind,
    due_at, expires_at, local_date, state, lease_owner, lease_expires_at, attempts, next_attempt_at, last_error, published_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz, $9::timestamptz, $10::date, $11, $12, $13::timestamptz, $14, $15::timestamptz, $16, $17::timestamptz)
    ON CONFLICT (event_id, event_version, followup_kind, due_at) DO NOTHING`,
  [item.job_id, item.account_id, item.character_id, item.event_id, item.event_version, item.grant_id, item.followup_kind, item.due_at, item.expires_at, item.local_date, item.state, item.lease_owner || null, item.lease_expires_at, item.attempts, item.next_attempt_at, item.last_error || null, item.published_at || null]);
}
async function persistProactiveDailySlot(client, item) {
  return client.query(`INSERT INTO proactive_daily_slots (account_id, local_date, claimed_by)
    VALUES ($1, $2::date, $3) ON CONFLICT (account_id, local_date) DO NOTHING`,
  [item.account_id, item.local_date, item.claimed_by]);
}
async function persistCompanionPlan(client, item, exists) {
  if (exists) return client.query(`UPDATE companion_plans SET title = $2, version = $3, state = $4,
    linked_followup_grant_id = $5, state_reason = $6, expires_at = $7::timestamptz, accepted_at = $8::timestamptz,
    paused_at = $9::timestamptz, completed_at = $10::timestamptz, cancelled_at = $11::timestamptz, updated_at = CURRENT_TIMESTAMP
    WHERE plan_id = $1 AND account_id = $12`,
  [item.plan_id, item.title, item.version, item.state, item.linked_followup_grant_id || null, item.state_reason || null, item.expires_at || null, item.accepted_at || null, item.paused_at || null, item.completed_at || null, item.cancelled_at || null, item.account_id]);
  return client.query(`INSERT INTO companion_plans (plan_id, account_id, character_id, event_id, template_version, support_mode, title,
    version, state, linked_followup_grant_id, state_reason, expires_at, accepted_at, paused_at, completed_at, cancelled_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::timestamptz, $13::timestamptz, $14::timestamptz, $15::timestamptz, $16::timestamptz)`,
  [item.plan_id, item.account_id, item.character_id, item.event_id || null, item.template_version, item.support_mode, item.title, item.version, item.state, item.linked_followup_grant_id || null, item.state_reason || null, item.expires_at || null, item.accepted_at || null, item.paused_at || null, item.completed_at || null, item.cancelled_at || null]);
}
async function persistCompanionPlanStep(client, item, exists) {
  if (exists) return client.query(`UPDATE companion_plan_steps SET title = $2, estimated_minutes = $3, state = $4, version = $5, updated_at = CURRENT_TIMESTAMP
    WHERE step_id = $1 AND account_id = $6`,
  [item.step_id, item.title, item.estimated_minutes ?? null, item.state, item.version, item.account_id]);
  return client.query(`INSERT INTO companion_plan_steps (step_id, plan_id, account_id, step_order, title, estimated_minutes, state, version)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
  [item.step_id, item.plan_id, item.account_id, item.step_order, item.title, item.estimated_minutes ?? null, item.state, item.version]);
}
async function persistArtifactCard(client, item) {
  // ON CONFLICT：一源一卡，事件确认路径与草案路径跨请求重放幂等。
  return client.query(`INSERT INTO artifact_cards (artifact_id, account_id, character_id, type, source_type, source_id, source_version, schema_version, created_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, COALESCE($9::timestamptz, CURRENT_TIMESTAMP))
    ON CONFLICT (account_id, source_type, source_id) DO NOTHING`,
  [item.artifact_id, item.account_id, item.character_id, item.type, item.source_type, item.source_id, item.source_version, item.schema_version, item.created_at || null]);
}
async function persistActionRequest(client, item, exists) {
  if (exists) return client.query(`UPDATE action_requests SET target_version = $2, parameters_digest = $3, state = $4,
    expires_at = $5::timestamptz, result_ref = $6, failure_code = $7, approved_at = $8::timestamptz, executed_at = $9::timestamptz, updated_at = CURRENT_TIMESTAMP
    WHERE action_id = $1 AND account_id = $10`,
  [item.action_id, item.target_version ?? null, item.parameters_digest, item.state, item.expires_at, item.result_ref || null, item.failure_code || null, item.approved_at || null, item.executed_at || null, item.account_id]);
  return client.query(`INSERT INTO action_requests (action_id, account_id, character_id, action_type, target_ref, target_version, parameters_digest,
    state, expires_at, result_ref, failure_code, idempotency_key, approved_at, executed_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::timestamptz, $10, $11, $12, $13::timestamptz, $14::timestamptz)
    ON CONFLICT (account_id, idempotency_key) DO NOTHING`,
  [item.action_id, item.account_id, item.character_id, item.action_type, item.target_ref, item.target_version ?? null, item.parameters_digest, item.state, item.expires_at, item.result_ref || null, item.failure_code || null, item.idempotency_key, item.approved_at || null, item.executed_at || null]);
}
async function persistOperationMetric(client, item, exists) {
  if (exists) throw new Error('Operation metrics are append-only');
  return client.query(`INSERT INTO operation_metrics (metric_id, account_id, capability, provider, model_version, input_tokens, output_tokens, latency_ms, outcome, created_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, COALESCE($10::timestamptz, CURRENT_TIMESTAMP))`,
  [item.metric_id, item.account_id, item.capability, item.provider, item.model_version || null, item.input_tokens, item.output_tokens, item.latency_ms, item.outcome, item.created_at || null]);
}
async function syncIdempotency(client, store, previous) {
 for (const [storageKey,item] of store.idempotency) {
  const segments=storageKey.split(':'),method=segments[1],requestPath=segments[2],key=segments.slice(3).join(':');
  const old=previous.get(storageKey);
  if(old){
   if(!changed(old,item))continue;
   if(item.bodyHash!==old.bodyHash||item.result?.status!==410||item.result?.body?.error?.code!=='CONTENT_REVOKED')throw Error('IDEMPOTENCY_CACHE_MUTATION_INVALID');
   // A cache entry may only become a content-free tombstone. Retain the hash
   // and identity so deleting content never enables the paid action to rerun.
   const body={error:{code:'CONTENT_REVOKED',message:'原响应的消息来源已失效',retryable:false,details:{}}};
   const result=await client.query(`UPDATE idempotency_keys SET response_status=410,response_body=$6::jsonb,updated_at=now() WHERE account_id=$1 AND request_method=$2 AND request_path=$3 AND idempotency_key=$4 AND request_hash=decode($5,'hex') RETURNING idempotency_key`,[store.accountId,method,requestPath,key,old.bodyHash,JSON.stringify(body)]);
   if(result.rowCount!==1)throw Error('IDEMPOTENCY_CACHE_CONFLICT');
   continue;
  }
  await client.query(`INSERT INTO idempotency_keys (account_id, request_method, request_path, idempotency_key, request_hash, response_status, response_body) VALUES ($1, $2, $3, $4, decode($5, 'hex'), $6, $7::jsonb)`,[store.accountId,method,requestPath,key,item.bodyHash,item.result.status,JSON.stringify(item.result.body)]);
 }
}

function snapshot(store) { return Object.freeze({ companionRoomSummaries: cloneMap(store.companionRoomSummaries), companionShareGrants: cloneMap(store.companionShareGrants), companionRoomEvents: cloneMap(store.companionRoomEvents), companionRooms: cloneMap(store.companionRooms), companionRoomTurns: cloneMap(store.companionRoomTurns), companionRoomMessages: cloneMap(store.companionRoomMessages), companionRoomActions: cloneMap(store.companionRoomActions), companionJobs: cloneMap(store.companionJobs), companionJournalEntries: cloneMap(store.companionJournalEntries), companionActivities: cloneMap(store.companionActivities), companionActivityActions: cloneMap(store.companionActivityActions), companionActivityMessages: cloneMap(store.companionActivityMessages), accounts: cloneMap(store.accounts), characters: cloneMap(store.characters), worldStates: cloneMap(store.worldStates), worldStateEvents: cloneMap(store.worldStateEvents), userPreferences: cloneMap(store.userPreferences), conversations: cloneMap(store.conversations), messages: cloneMap(store.messages), conversationSummaries: cloneMap(store.conversationSummaries), conversationSummaryJobs: cloneMap(store.conversationSummaryJobs), outboxEvents: cloneMap(store.outboxEvents), candidates: cloneMap(store.candidates), assets: cloneMap(store.assets), mediaJobs: cloneMap(store.mediaJobs), mediaAssets: cloneMap(store.mediaAssets), callSessions: cloneMap(store.callSessions), callTurns: cloneMap(store.callTurns), entitlementLedgers: cloneMap(store.entitlementLedgers), subscriptions: cloneMap(store.subscriptions), subscriptionOrders: cloneMap(store.subscriptionOrders), paymentEvents: cloneMap(store.paymentEvents), paymentEventQuarantines: cloneMap(store.paymentEventQuarantines), deletionJobs: cloneMap(store.deletionJobs), deletionTargets: cloneMap(store.deletionTargets), complaints: cloneMap(store.complaints), proactiveEvents: cloneMap(store.proactiveEvents), proactiveMessages: cloneMap(store.proactiveMessages), dailyChatUsage: cloneMap(store.dailyChatUsage), operationMetrics: cloneMap(store.operationMetrics), messageFeedback: cloneMap(store.messageFeedback), trialFeedback: cloneMap(store.trialFeedback), notifications: cloneMap(store.notifications), ocImports: cloneMap(store.ocImports), contentRightsReviews: cloneMap(store.contentRightsReviews), contentRightsAppeals: cloneMap(store.contentRightsAppeals), contentRightsDecisions: cloneMap(store.contentRightsDecisions), ageReviewDecisions: cloneMap(store.ageReviewDecisions), assetEmbeddingJobs: cloneMap(store.assetEmbeddingJobs), assetEmbeddings: cloneMap(store.assetEmbeddings), assetEmbeddingDeadLetters: cloneMap(store.assetEmbeddingDeadLetters), lifeEvents: cloneMap(store.lifeEvents), lifeEventExtractionJobs: cloneMap(store.lifeEventExtractionJobs), messageMemoryRefs: cloneMap(store.messageMemoryRefs), followupGrants: cloneMap(store.followupGrants), followupJobs: cloneMap(store.followupJobs), proactiveDailySlots: cloneMap(store.proactiveDailySlots), companionPlans: cloneMap(store.companionPlans), companionPlanSteps: cloneMap(store.companionPlanSteps), artifactCards: cloneMap(store.artifactCards), actionRequests: cloneMap(store.actionRequests), idempotency: cloneMap(store.idempotency) }); }
function cloneMap(map) { return new Map([...map].map(([key, value]) => [key, JSON.parse(JSON.stringify(value))])); }
function changed(previous, current) { return JSON.stringify(previous) !== JSON.stringify(current); }
function noticeIdFor(accountId) { return accountId === DEVELOPMENT_DATABASE_ACCOUNT_IDS.acct_dev_alice ? '00000000-0000-7000-8000-0000000000a3' : '00000000-0000-7000-8000-0000000000b3'; }
function mapNotice(row) { return { notice_id: row.notice_id, type: 'AI_IDENTITY_FIRST_SESSION', notice_version: row.notice_version, state: row.state === 'PENDING' ? 'DUE' : row.state, displayed_at: row.displayed_at }; }
function mapNoticeState(state) { return state === 'DUE' ? 'PENDING' : state; }
function mapConversationState(state) { return state === 'ACTIVE' ? 'OPEN' : state; }
function mapConversationStatus(state) { return state === 'OPEN' ? 'ACTIVE' : state; }
function parseJson(value) { if (typeof value !== 'string') return value; try { return JSON.parse(value); } catch { return { text: value }; } }
// pg 将 DATE 构造为会话时区的本地午夜 Date；取本地分量还原日期字符串，
// 用 UTC 切片会在东八区机器上把日期倒退一天（曾导致 daily_chat_usage 主键错位）。
function databaseDate(value) {
  if (value instanceof Date) return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
  return String(value).slice(0, 10);
}
function dateTimeValue(value) { return value instanceof Date ? value.toISOString() : String(value); }

module.exports = { DEVELOPMENT_DATABASE_ACCOUNT_IDS, PostgresStore, PostgresRequestStore };
