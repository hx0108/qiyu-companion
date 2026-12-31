'use strict';

// Names are fixed in code. User-supplied paths, keys and ids never enter SQL.
const tables = Object.freeze({
  drafts: 'role_drafts', proposals: 'role_proposals', matches: 'role_match_results',
  rehearsals: 'role_rehearsals', turns: 'role_rehearsal_turns', operations: 'role_operations',
  commits: 'role_commits', presentations: 'character_presentation', intro: 'conversation_intro_items',
  adjustments: 'role_adjustments', usage: 'role_creation_usage', consent: 'role_creation_consent',
  events: 'role_creation_events'
});
const buckets = Object.keys(tables);
const selected = {
  home: ['presentations'], chat: ['presentations', 'intro', 'commits'], full: buckets.filter(k => k!=='events'),
  session: buckets.filter(k => !['presentations', 'intro', 'commits', 'events'].includes(k))
};
const sessionReads = {
  'role-catalog': ['usage','consent'],
  'role-operations': ['operations','consent']
};
const DAY = 86400_000;

function createRoleCreationState() {
  return Object.fromEntries(buckets.map(key => [key, new Map()]));
}

function roleMode(scope) {
  if (!scope) return null;
  if (scope === true) return 'full';
  if (typeof scope !== 'object' || !Object.hasOwn(selected, scope.mode)) throw new TypeError('INVALID_ROLE_CREATION_SCOPE');
  return scope.mode;
}

function guardOwner(row, id, accountId) {
  if (typeof id !== 'string' || row.id !== id || row.account_id !== accountId) {
    throw Object.assign(new Error('角色资料归属不匹配'), { code: 'ROLE_SCOPE_MISMATCH', status: 403 });
  }
}

// Deliberately avoid the conventional snapshot (private messages, world,
// memory, contact details, etc.) for short operations on temporary subjects.
const accountControlsSQL = `
    SELECT a.account_id,a.account_status,a.age_status,a.retention_policy_id,a.revocation_epoch,
           c.safety_mode,c.user_pause_state,c.service_mode,
           (SELECT to_jsonb(n) FROM (
             SELECT notice_id,type,notice_version,state,displayed_at FROM required_notices
             WHERE account_id=a.account_id AND deleted_at IS NULL AND type='AI_IDENTITY'
             ORDER BY due_at DESC,created_at DESC,notice_id DESC LIMIT 1
           ) n) AS required_notice`;
const accountScopeSQL = `
      FROM accounts a JOIN account_interaction_controls c USING(account_id)
      WHERE a.account_id=$1 AND a.deleted_at IS NULL AND c.deleted_at IS NULL`;
const sessionControlsSQL = `${accountControlsSQL},
           CASE WHEN $2 THEN (SELECT jsonb_agg(jsonb_build_object('character_id',ch.character_id,
             'account_id',ch.account_id,'status',ch.status,'active_slot',to_jsonb(ch)->'active_slot'))
             FROM characters ch WHERE ch.account_id=a.account_id AND ch.status='ACTIVE' AND ch.deleted_at IS NULL) END AS slots,
           CASE WHEN $4 THEN (SELECT jsonb_agg(jsonb_build_object('account_id',i.account_id,'import_id',i.import_id,
             'state',i.state,'retention_expires_at',i.retention_expires_at,'review_id',r.review_id,
             'source_text',CASE WHEN $3 THEN convert_from(i.source_bytes,'UTF8') END,
             'review_state',r.state,'proposed_persona',CASE WHEN r.state='APPROVED' THEN i.proposed_persona END))
             FROM oc_imports i LEFT JOIN content_rights_reviews r ON r.account_id=i.account_id
               AND r.subject_ref=i.import_id AND r.subject_type='OC_TEXT'
             WHERE i.account_id=a.account_id AND i.retention_expires_at>statement_timestamp()) END AS imports
      ${accountScopeSQL}`;

// Email-only. Read the grant on every transaction, including provider
// rechecks. Its timestamp is part of the revocation fence, so keep it as text.
// The catalog needs no slots or imports. Rule matching only needs live OC
// sources for guardImport, never a persona snapshot or a rights review.
const matchImportsSQL = `,
           (SELECT jsonb_agg(jsonb_build_object('account_id',i.account_id,'import_id',i.import_id,
             'retention_expires_at',i.retention_expires_at,'source_text',convert_from(i.source_bytes,'UTF8')))
             FROM oc_imports i WHERE i.account_id=a.account_id AND i.retention_expires_at>statement_timestamp()) AS imports`;
const emailControlsSQL = imports => `SELECT 'controls' AS bucket,NULL::text AS id,
    to_jsonb(s) AS payload,NULL::timestamptz AS expires_at
  FROM (${accountControlsSQL}${imports},(
      SELECT jsonb_build_object('enabled',f.enabled,'notice_version',f.notice_version,'stamp',f.updated_at::text)
      FROM companion_feature_access f WHERE f.account_id=a.account_id AND f.feature='text'
        AND f.notice_version IN ('bailian-tencent-v1','bailian-kimi-tencent-v2')
    ) AS text_access ${accountScopeSQL}) s`;
const catalogControls = emailControlsSQL('');
const matchControls = emailControlsSQL(matchImportsSQL);

function applySessionControls(store, accountId, account) {
  if (!account || account.account_id!==accountId || !account.required_notice) {
    throw Object.assign(new Error('账号或告知状态不可用'), { status:403, code:'ACCOUNT_STATE_CHANGED' });
  }
  const { slots, imports, retention_policy_id, text_access, ...controls } = account;
  if (text_access!==undefined) store.roleSessionTextAccess = text_access;
  controls.raw_interaction_retention_days = retention_policy_id === 'RETENTION_90D' ? 90 : 30;
  controls.revocation_epoch = Number(controls.revocation_epoch);
  for (const slot of slots || []) store.characters.set(slot.character_id, slot);
  for (const { review_id, review_state, ...item } of imports || []) {
    store.ocImports.set(item.import_id, item);
    if (review_id) store.contentRightsReviews.set(review_id, {
      review_id, account_id: accountId, subject_type:'OC_TEXT', subject_ref:item.import_id, state:review_state
    });
  }
  store.accounts.set(accountId, controls);
  store.roleSessionControls = structuredClone(controls);
}

// Safety interventions may restrict, never lift, a gate in a creation session.
// No normal account flush: it could overwrite settings omitted by this scope.
async function flushSessionControls(store) {
  const { accountId, client, roleSessionControls: old } = store;
  const now = store.account(accountId);
  if (old.age_status !== now.age_status) {
    if (now.age_status !== 'AGE_REVIEW') throw new TypeError('INVALID_ROLE_AGE_TRANSITION');
    assertUpdated(await client.query(`UPDATE accounts SET age_status='AGE_REVIEW'
      WHERE account_id=$1 AND age_status=$2 AND deleted_at IS NULL`, [accountId,old.age_status]));
  }
  if (old.safety_mode !== now.safety_mode || old.user_pause_state !== now.user_pause_state) {
    const modes = ['R0_NORMAL','R1_SUPPORT','R2_CRISIS'];
    if (modes.indexOf(now.safety_mode) < modes.indexOf(old.safety_mode) ||
        (old.user_pause_state !== now.user_pause_state && now.user_pause_state !== 'USER_PAUSED')) {
      throw new TypeError('INVALID_ROLE_SAFETY_TRANSITION');
    }
    assertUpdated(await client.query(`UPDATE account_interaction_controls SET safety_mode=$2,user_pause_state=$3
      WHERE account_id=$1 AND safety_mode=$4 AND user_pause_state=$5 AND deleted_at IS NULL`,
      [accountId,now.safety_mode,now.user_pause_state,old.safety_mode,old.user_pause_state]));
  }
}

// One round trip for the requested projection. The home page never fetches
// rehearsal data. A chat reload (including post-provider recheck) additionally
// reads only this conversation's permitted prefix, never a draft or proposal.
async function loadRoleCreation(client, store, accountId, scope) {
  const mode = roleMode(scope);
  if (!mode) return;
  if (mode === 'chat' && !scope.characterId && !scope.conversationId) {
    // The outer SSE request only verifies a token. A new, scoped transaction
    // loads that conversation after validation, never all conversations here.
    store.roleCreationMode = mode;
    store.roleCreation = createRoleCreationState();
    return;
  }
  const compact = mode === 'session' && Object.hasOwn(sessionReads, scope.read);
  const matching = mode==='session' && !scope.read && scope.matchKey;
  const combined = mode==='session' && scope.textAccess===true && (scope.read==='role-catalog' || matching);
  if (mode==='session' && !combined) {
    const {rows} = await client.query(sessionControlsSQL,[accountId,!compact,!scope.read,!compact]);
    applySessionControls(store,accountId,rows[0]);
  }
  const values = [accountId];
  const param = value => '$' + values.push(value);
  const scopedDraft = mode !== 'session' || compact || matching ? null : scope.rehearsalId
    ? '(SELECT draft_id FROM role_rehearsals WHERE account_id=$1 AND id=' + param(scope.rehearsalId) + ')'
    : scope.draftId ? param(scope.draftId) : null;
  // Do not materialize every prior match for an unrelated brief. Keep
  // unsettled receipts so the held-day accounting still sees all live slots.
  const queries = (matching ? ['usage','consent','operations','matches'] :
    compact ? sessionReads[scope.read] : selected[mode]).map(key => {
    const where = ['r.account_id=$1'];
    let payload = 'r.payload';
    if (mode === 'home' || mode === 'chat') {
      where.push('r.payload->>\'deleted_at\' IS NULL', 'r.payload->>\'revoked_at\' IS NULL',
        '(r.expires_at IS NULL OR r.expires_at>statement_timestamp())');
      if (scope.characterId) where.push('r.character_id::text=' + param(scope.characterId));
      if (scope.conversationId) {
        const ref = param(scope.conversationId);
        where.push(key === 'presentations'
          ? `EXISTS (SELECT 1 FROM conversations c WHERE c.account_id=r.account_id AND c.character_id=r.character_id AND c.conversation_id::text=` + ref + ' AND c.deleted_at IS NULL)'
          : 'r.conversation_id::text=' + ref);
      }
    } else if (key === 'turns') {
      where.push(`EXISTS (SELECT 1 FROM role_rehearsals h JOIN role_drafts d ON d.account_id=h.account_id AND d.id=h.draft_id
        WHERE h.account_id=r.account_id AND h.id=r.rehearsal_id AND h.state='OPEN'
          AND LEAST(h.expires_at,d.expires_at)>statement_timestamp())`);
    } else if (['drafts','proposals','matches','rehearsals','adjustments'].includes(key)) {
      // A caller can distinguish "expired" from "not yours" without the
      // database sending a single byte of expired private content.
      payload = `CASE WHEN r.expires_at<=statement_timestamp() THEN
        jsonb_build_object('id',r.id,'account_id',r.account_id,'deleted_at',r.expires_at) ELSE r.payload END`;
    } else {
      where.push('(r.expires_at IS NULL OR r.expires_at>statement_timestamp())');
    }
    if(matching && key==='operations'){
      where.push(`(r.id=${param(matching)} OR r.phase IN ('RESERVED','RUNNING','UNKNOWN'))`);
    }
    if(matching && key==='matches'){
      // Resolve the single id first, then use the result table's primary key.
      // A prefix expression on r.id prevents direct lookup by id.
      where.push(`r.id=(SELECT substr(op.payload->>'result_ref',length('/role-matches/')+1)
        FROM role_operations op WHERE op.account_id=$1 AND op.id=${param(matching)}
        AND starts_with(op.payload->>'result_ref','/role-matches/'))`);
    }
    if (compact && key === 'operations' && scope.operationId && scope.operationId !== 'lookup') {
      where.push('r.op_id=' + param(scope.operationId));
    }
    if (mode === 'session' && scopedDraft) {
      if (key === 'drafts') where.push('r.id=' + scopedDraft);
      if (key === 'rehearsals') where.push('r.draft_id=' + scopedDraft);
      if (key === 'turns') where.push('r.rehearsal_id IN (SELECT id FROM role_rehearsals WHERE account_id=$1 AND draft_id=' + scopedDraft + ')');
      if (key === 'adjustments' || key === 'proposals') where.push("r.payload->>'target_ref'=" + scopedDraft);
    }
    return `SELECT '${key}' AS bucket,r.id,${payload} AS payload,r.expires_at
      FROM ${tables[key]} r WHERE ${where.join(' AND ')}`;
  });
  if (combined) queries.push(matching ? matchControls : catalogControls);
  const text = queries.join(' UNION ALL ');
  // Reuse only the two fixed statement shapes per connection. Rebind every
  // argument in the current RLS transaction, after the match account lock.
  const result = combined ? await client.query({
    name:matching?'qiyu-role-match-read-v1':'qiyu-role-catalog-read-v1', text, values
  }) : await client.query(text, values);
  if (combined) {
    applySessionControls(store,accountId,result.rows.find(r=>r.bucket==='controls')?.payload);
    if (matching) store.roleMatchKey = matching;
  }
  const state = createRoleCreationState();
  for (const { bucket, id, payload, expires_at: expiry } of result.rows) {
    if (bucket==='controls') continue;
    guardOwner(payload, id, accountId);
    if (expiry) payload.expires_at = new Date(expiry).toISOString();
    state[bucket].set(id, payload);
  }
  store.roleCreation = state;
  store.roleCreationMode = mode;
  if (mode === 'full') {
    const { rows } = await client.query(`SELECT character_id FROM memory_turn_dispatches
      WHERE account_id=$1 AND state='DISPATCHED'`, [accountId]);
    // Older API instances have no character association. Their result may
    // target any of the account's characters, so block edits until settled.
    store.roleInFlightCharacters = new Set(rows.some(row => !row.character_id)
      ? store.characters.keys() : rows.map(row => row.character_id));
  }
  if (mode === 'full' || mode === 'session') store.roleCreationBaseline = structuredClone(state);
}

function assertUpdated(result) {
  if (result.rowCount !== 1) {
    throw Object.assign(new Error('角色资料已变化，请重新加载'), { code: 'VERSION_CONFLICT', status: 409 });
  }
}

// A previous Shanghai day's totals must outlive all unresolved receipts.
// Store their original deadline while held. A late final settlement restores
// that deadline, so the next bounded sweep can remove an already expired day.
function preserveUnsettledUsage(state, before) {
  const pending = new Set();
  const touched = new Set();
  const heldDay = op => ['RESERVED','RUNNING','UNKNOWN'].includes(op?.phase) ? op.usage_date : undefined;
  for (const op of state.operations.values()) {
    if (heldDay(op)) pending.add(op.usage_date);
  }
  for (const op of before.operations.values()) {
    if (heldDay(op)) touched.add(op.usage_date);
  }
  for (const row of state.usage.values()) {
    if (pending.has(row.id) && row.expires_at) {
      row.held_expires_at = row.expires_at;
      delete row.expires_at;
    } else if (touched.has(row.id) && !pending.has(row.id) && row.held_expires_at) {
      row.expires_at = row.held_expires_at;
      delete row.held_expires_at;
    }
  }
}

// A new rules-only match and its idempotency receipt are always created
// together. Never upsert or fold updates to pending provider jobs into this.
async function insertMatchPair(store, id, payload, expiry) {
  const {roleMatchKey:key,roleCreation:state,roleCreationBaseline:before,accountId,client} = store;
  if (!key || before.operations.has(key)) return false;
  const op = state.operations.get(key);
  if (op?.phase!=='SUCCEEDED' || op.method!=='POST' || op.route_ref!=='/role-matches' ||
      op.result_ref!=='/role-matches/'+id) return false;
  guardOwner(op,key,accountId);
  const {expires_at:deadline,...receipt} = op;
  assertUpdated(await client.query({name:'qiyu-role-match-pair-v1',text:`WITH added AS (
      INSERT INTO role_match_results(account_id,id,payload,expires_at)
      VALUES ($1,$2,$3::jsonb,$4) RETURNING account_id
    )
    INSERT INTO role_operations(account_id,id,payload,expires_at)
    SELECT account_id,$5,$6::jsonb,$7 FROM added`,values:[accountId,id,payload,expiry,key,receipt,deadline]}));
  return true;
}

// Called after characters, preferences, world state and conversations are
// flushed and before COMMIT, on the same client. Never recreate a missing
// row with UPSERT: concurrent physical deletion must win over stale updates.
async function flushRoleCreation(store) {
  const { roleCreation: state, roleCreationBaseline: before, accountId, client } = store;
  if (!before) return;
  if (store.roleSessionControls) {
    if (state.intro.size || state.presentations.size || state.commits.size) throw new TypeError('FORMAL_ROLE_IN_SESSION');
    await flushSessionControls(store);
  }
  if (['CLOSING','CLOSED'].includes(store.account(accountId)?.account_status)) return;
  preserveUnsettledUsage(state,before);
  for (const key of [...buckets].reverse()) {
    const ids = [...before[key].keys()].filter(id => !state[key].has(id));
    if (ids.length) await client.query(`DELETE FROM ${tables[key]} WHERE account_id=$1 AND id=ANY($2::text[])`, [accountId, ids]);
  }
  let insertedReceipt;
  for (const key of buckets) {
    for (const [id,row] of state[key]) {
      if (key==='operations' && insertedReceipt!==undefined && id===insertedReceipt) continue;
      guardOwner(row, id, accountId);
      const old = before[key].get(id);
      if (old && JSON.stringify(row) === JSON.stringify(old)) continue;
      const { expires_at: expiry = null, ...payload } = row;
      const values = [accountId, id, payload, expiry];
      if (old) {
        assertUpdated(await client.query(`UPDATE ${tables[key]} SET payload=$3::jsonb,expires_at=$4,updated_at=statement_timestamp()
          WHERE account_id=$1 AND id=$2 AND (expires_at IS NULL OR expires_at>statement_timestamp())`, values));
      } else {
        if (key==='matches' && store.roleMatchKey && await insertMatchPair(store,id,payload,expiry)) {
          insertedReceipt = store.roleMatchKey;
          continue;
        }
        if (key==='rehearsals') {
          await client.query(`DELETE FROM role_rehearsals WHERE account_id=$1 AND draft_id=$2
            AND state='OPEN' AND expires_at<=statement_timestamp()`,[accountId,row.draft_id]);
        }
        assertUpdated(await client.query(`INSERT INTO ${tables[key]}(account_id,id,payload,expires_at)
          VALUES ($1,$2,$3::jsonb,$4)`, values));
      }
    }
  }
  store.roleCreationBaseline = structuredClone(state);
}

async function replayIntroRemoval(client, ref) {
  const {account_id,character_id,conversation_id,id,pair_id} = ref;
  const {rows:[item]} = await client.query(`SELECT character_id,conversation_id,payload->>'pair_id' AS pair_id
    FROM conversation_intro_items WHERE account_id=$1 AND id=$2 FOR UPDATE`,[account_id,id]);
  if (item && (item.character_id!==character_id || item.conversation_id!==conversation_id || item.pair_id!==pair_id)) {
    throw Error('INVALID_INTRO_DELETION');
  }
  if (item) assertUpdated(await client.query(`DELETE FROM conversation_intro_items
    WHERE account_id=$1 AND character_id=$2 AND conversation_id=$3 AND id=$4`,[account_id,character_id,conversation_id,id]));
  if (pair_id) await client.query(`UPDATE conversation_intro_items SET
    payload=jsonb_set(payload,'{context_disabled}','true'::jsonb),updated_at=statement_timestamp()
    WHERE account_id=$1 AND character_id=$2 AND conversation_id=$3 AND payload->>'pair_id'=$4
    AND payload->>'context_disabled' IS DISTINCT FROM 'true'`,[account_id,character_id,conversation_id,pair_id]);
}

async function sweepRoleCreation(pool, limit = 100) {
  const { rows: [result] } = await pool.query('SELECT app.sweep_role_creation($1) AS removed', [limit]);
  return result.removed;
}

const positive = n => Number.isSafeInteger(n) && n > 0;
const positiveInt = n => positive(n) && n <= 2147483647;
const validChannel = lane => lane &&
  [lane.hourlyLimit,lane.dailyLimit,lane.maxConcurrent].every(positiveInt) &&
  [lane.hourlyBudgetMicros,lane.dailyBudgetMicros,lane.costMicros].every(positive);

async function reserveRoleCall(client, { hourlyLimit, dailyLimit, kind, callLimits, production }) {
  const valid = [hourlyLimit,dailyLimit].every(positiveInt);
  if (valid && validChannel(callLimits?.moderation) &&
      (kind === 'moderation' || (kind === 'model' && validChannel(callLimits.model)))) {
    const lane = callLimits[kind];
    const { rows } = await client.query('SELECT app.reserve_role_budget($1,$2,$3,$4,$5,$6,$7,$8,$9) AS token',[
      kind,hourlyLimit,dailyLimit,lane.hourlyLimit,lane.dailyLimit,lane.maxConcurrent,
      lane.hourlyBudgetMicros,lane.dailyBudgetMicros,lane.costMicros
    ]);
    if (rows[0]?.token) return rows[0].token;
  } else if (valid && !production && process.env.NODE_ENV !== 'production' && callLimits === undefined) {
    // Development fixtures that predate production provider accounting.
    const { rows } = await client.query('SELECT app.reserve_role_call($1,$2) AS accepted', [hourlyLimit,dailyLimit]);
    if (rows[0]?.accepted === true) return null;
  }
  throw Object.assign(new Error('外部调用额度不足，请稍后再试。'), { status:429, code:'CREATION_BUDGET_REACHED' });
}

async function releaseRoleCall(client, token) {
  if (!token) return false;
  const { rows } = await client.query('SELECT app.release_role_call($1) AS released', [token]);
  return rows[0]?.released === true;
}

const active = (row, accountId, now) => row.account_id === accountId && !row.deleted_at && !row.revoked_at &&
  (row.expires_at == null || Date.parse(row.expires_at)>now);

// Shared with in-memory account requests. Only established profile and chat
// records enter the existing relationship export, never the creation scratch
// space, provider receipts or undo payloads.
function exportRoleCreation(state, accountId, now = Date.now()) {
  const visible = key => [...(state?.[key]?.values() || [])].filter(row => active(row, accountId, now));
  return {
    intro: visible('intro').sort((a,b) => a.conversation_id.localeCompare(b.conversation_id) || a.position-b.position)
      .map(({id,character_id,conversation_id,position,source_kind,speaker,text,occurred_at}) =>
        ({id,character_id,conversation_id,position,source_kind,speaker,text,occurred_at,ai_generated:speaker==='assistant'})),
    presentations: visible('presentations').map(({character_id,art_id,voice_id,occupation,style_options}) =>
      ({character_id,art_id,voice_id,occupation,style_options}))
  };
}

function purgeRoleCreation(state, { accountId, now = Date.now(), characterId, conversationId, retentionDays, closeAccount=false }) {
  const removed = {};
  if (!state || !accountId) return removed;
  for (const key of buckets) {
    for (const [id,row] of state[key]) {
      if (row.account_id !== accountId) continue;
      const inRole = characterId && (row.character_id ?? row.target?.character_id ?? row.target_id ?? row.target_ref) === characterId;
      const inChat = conversationId && (row.conversation_id ?? row.target?.conversation_id ?? row.sample_ref?.conversation_id) === conversationId;
      if (key==='intro' && [30,90].includes(retentionDays)) {
        const deadline = Date.parse(row.occurred_at) + retentionDays * DAY;
        if (deadline < Date.parse(row.expires_at)) row.expires_at = new Date(deadline).toISOString();
      }
      if (!closeAccount && key==='commits') {
        if (inRole || inChat) state.commits.set(id, { id, account_id: accountId, deleted_at: new Date(now).toISOString() });
        continue;
      }
      const orphan = (key==='rehearsals' && !state.drafts.has(row.draft_id)) ||
        (key==='turns' && !state.rehearsals.has(row.rehearsal_id));
      const targetDraft = row.draft_id ?? row.target?.draft_id;
      const lostDraft = ['proposals','adjustments'].includes(key) && targetDraft && !state.drafts.has(targetDraft);
      const scoped = (inRole && ['presentations','intro','adjustments','proposals'].includes(key)) ||
        (inChat && ['intro','proposals'].includes(key));
      const expired = (!active(row, accountId, now) && !(key==='operations' && row.phase==='UNKNOWN'));
      if (closeAccount || orphan || lostDraft || scoped || expired) {
        state[key].delete(id);
        removed[key] = (removed[key] || 0) + 1;
      }
    }
  }
  return removed;
}

async function archiveBusy(store,accountId,characterId) {
  if (store.client) {
    const {rows:[result]}=await store.client.query(`SELECT EXISTS (
      SELECT 1 FROM memory_turn_dispatches WHERE account_id=$1 AND state='DISPATCHED'
        AND (character_id IS NULL OR character_id=$2::uuid)
      UNION ALL
      SELECT 1 FROM role_operations WHERE account_id=$1 AND phase IN ('RESERVED','RUNNING','UNKNOWN')
        AND payload->>'target_ref'=$2::uuid::text
    ) AS busy`,[accountId,characterId]);
    return result.busy;
  }
  const operations=store.roleCreationAccounts?.get(accountId)?.operations;
  return store.roleInFlightCharacters?.has(characterId) ||
    [...(operations?.values()||[])].some(op=>op.target_ref===characterId && ['RESERVED','RUNNING','UNKNOWN'].includes(op.phase));
}
module.exports = { archiveBusy, createRoleCreationState, roleMode, loadRoleCreation, flushRoleCreation, replayIntroRemoval,
  sweepRoleCreation, exportRoleCreation, purgeRoleCreation, reserveRoleCall, releaseRoleCall };
