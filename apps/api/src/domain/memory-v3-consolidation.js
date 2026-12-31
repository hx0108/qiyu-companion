'use strict';

const { randomUUID } = require('node:crypto');
const { memoryV3Mode } = require('./memory-v3-rollout');
const { automaticAllowed } = require('./memory-turn');
const { validateEventOperations, publishEventEntries } = require('./memory-v3-events');
const { readRevisionPairs, validateRevisionOperations, attachRevision } = require('./memory-v3-revisions');
const { MAX_CONSOLIDATION_INPUT, packConsolidation } = require('./memory-v3-input');

const topics = new Set(['communication', 'interests', 'goals', 'recent']);

function validateTopics(output, sources) {
  if (!Array.isArray(output) || output.length > 5) return null;
  const available = new Map(sources.map((source) => [source.asset_id, source]));
  const seen = new Set();
  const result = [];
  for (const item of output) {
    if (!item || Object.keys(item).some((key) => !['operation', 'topic_key', 'asset_ids'].includes(key)) ||
        item.operation !== 'BUILD_TOPIC_VIEW' || !topics.has(item.topic_key) || seen.has(item.topic_key) ||
        !Array.isArray(item.asset_ids) || item.asset_ids.length < 1 || item.asset_ids.length > 5 ||
        new Set(item.asset_ids).size !== item.asset_ids.length) return null;
    const selected = item.asset_ids.map((id) => available.get(id));
    if (selected.some((source) => !source || source.topic_key !== item.topic_key || source.confirmed_candidate_id)) return null;
    seen.add(item.topic_key);
    result.push({ topic: item.topic_key, sources: selected });
  }
  return result;
}

function transact(store, accountId, fn) {
  return store.withAutomaticMemoryTransaction(accountId, ({ client }) => fn(client), { write: true });
}

async function readEligibleSources(client, accountId, characterId, ids = null) {
  const { rows } = await client.query(`SELECT asset_id, version, display_text,
    verified.confirmed_candidate_id, verified.confirmed_candidate_version,
    evidence.source_id, CASE WHEN evidence.verbatim THEN evidence.source_id END AS message_id,
    evidence.message_version, evidence.expressed_at, evidence.source_utc_offset_minutes,
    CASE WHEN value_json->>'fact_key' LIKE 'communication.%' OR value_json->>'fact_key' LIKE 'v2:communication:%' THEN 'communication'
      WHEN value_json->>'fact_key' LIKE 'v2:goal:%' THEN 'goals'
      WHEN value_json->>'fact_key' LIKE 'v2:recent:%' THEN 'recent' ELSE 'interests' END AS topic_key
    FROM relationship_assets s
    LEFT JOIN LATERAL (
      SELECT v.message_id AS confirmed_message_id, v.candidate_id AS confirmed_candidate_id,
        v.candidate_version AS confirmed_candidate_version
      FROM confirmed_v2_event_sources v
      WHERE s.activation_actor = 'USER' AND v.asset_id = s.asset_id AND v.asset_version = s.version
        AND v.account_id = s.account_id AND v.character_id = s.character_id
    ) verified ON true
    JOIN LATERAL (
      SELECT m.message_id AS source_id, m.version AS message_version, m.created_at AS expressed_at, j.source_utc_offset_minutes,
        regexp_replace(btrim(convert_from(m.content_ciphertext, 'UTF8')), '[。！!]+$', '') = s.display_text AS verbatim
      FROM messages m JOIN conversations c USING (conversation_id) JOIN accounts a ON a.account_id = c.account_id
      LEFT JOIN automatic_memory_jobs j ON j.message_id = m.message_id AND j.account_id = c.account_id
      WHERE m.message_id = COALESCE(s.automatic_source_message_id, verified.confirmed_message_id)
        AND c.account_id = s.account_id AND c.character_id = s.character_id
        AND m.actor = 'USER' AND m.safety_level = 'R0' AND m.deleted_at IS NULL AND m.retention_expires_at > statement_timestamp()
        AND c.status <> 'DELETED' AND c.deleted_at IS NULL AND c.retention_expires_at > statement_timestamp()
        AND NOT m.memory_refused AND m.memory_revoked_at IS NULL
        AND a.automatic_memory_enabled AND a.automatic_memory_preference_source = 'USER'
        AND m.memory_turn @> jsonb_build_object('completed', true, 'source_id', m.message_id,
          'automatic_version', a.automatic_memory_preference_version, 'revocation_epoch', a.revocation_epoch)
        AND (s.value_json->>'context_message_id' IS NULL OR EXISTS (
          SELECT 1 FROM messages ctx WHERE ctx.message_id::text = s.value_json->>'context_message_id'
            AND ctx.conversation_id = m.conversation_id AND ctx.deleted_at IS NULL AND ctx.memory_revoked_at IS NULL
            AND NOT ctx.memory_refused AND ctx.retention_expires_at > statement_timestamp()
            AND ctx.memory_turn @> jsonb_build_object('completed', true,
              'automatic_version', a.automatic_memory_preference_version, 'revocation_epoch', a.revocation_epoch)))
      FOR SHARE OF m, c
    ) evidence ON true
    WHERE account_id = $1 AND character_id = $2 AND state = 'ACTIVE'
      AND deleted_at IS NULL AND valid_from <= statement_timestamp()
      AND (valid_until IS NULL OR valid_until > statement_timestamp())
      AND ((automatic_policy_version = 'v2' AND activation_actor = 'SYSTEM') OR verified.confirmed_candidate_id IS NOT NULL)
      AND COALESCE(s.fact_conflict, '') NOT IN ('OPEN', 'RESOLVED_NEW')
      AND char_length(display_text) BETWEEN 1 AND 250
      AND ($3::uuid[] IS NULL OR asset_id = ANY($3))
    ORDER BY updated_at DESC, asset_id LIMIT 20 FOR SHARE OF s`, [accountId, characterId, ids]);
  return rows;
}

async function finish(client, job, state, reason, usage = {}, batch = null) {
  const count = (value) => Number.isInteger(value) && value >= 0 && value <= 2147483647 ? value : null;
  await client.query(`UPDATE memory_consolidation_jobs SET state = $4, result_code = $5, lease_id = NULL, lease_expires_at = NULL,
    input_tokens = $6, output_tokens = $7,
    coverage_generation = CASE WHEN $8::uuid[] IS NOT NULL THEN input_generation ELSE coverage_generation END,
    covered_asset_ids = COALESCE($8, covered_asset_ids), covered_candidate_ids = COALESCE($9::uuid[], covered_candidate_ids),
    completed_batches = COALESCE($10::smallint, completed_batches), last_input_byte_bound = COALESCE($11::integer, last_input_byte_bound),
    attempts = CASE WHEN $10 IS NOT NULL AND $4 = 'PENDING' THEN 0 ELSE attempts END,
    due_at = CASE WHEN $5 = 'UPSTREAM_RATE_LIMIT' THEN statement_timestamp() + interval '1 minute'
      WHEN $10 IS NOT NULL AND $4 = 'PENDING' THEN statement_timestamp() ELSE due_at END
    WHERE account_id = $1 AND character_id = $2 AND lease_id = $3`,
  [job.account_id, job.character_id, job.lease_id, state, reason, count(usage.prompt_tokens), count(usage.completion_tokens),
    batch?.assets ?? null, batch?.candidates ?? null, batch?.number ?? null, batch?.inputBound ?? null]);
}

async function claimJob(store, accountId) {
  return transact(store, accountId, async (client) => {
    const { rows: [job] } = await client.query(`SELECT j.*, a.automatic_memory_enabled, a.automatic_memory_preference_source, a.automatic_memory_preference_version,
      a.revocation_epoch, a.account_status, a.deleted_at AS account_deleted_at, c.status AS character_status,
      c.deleted_at AS character_deleted_at FROM memory_consolidation_jobs j
    JOIN accounts a USING (account_id) JOIN characters c USING (account_id, character_id)
    WHERE j.account_id = $1 AND ((j.state = 'PENDING' AND j.due_at <= statement_timestamp())
      OR (j.state = 'PROCESSING' AND j.lease_expires_at <= statement_timestamp()))
    ORDER BY j.due_at, j.character_id LIMIT 1 FOR UPDATE OF j`, [accountId]);
    if (!job) return null;
    const eligible = automaticAllowed(job) && job.account_status === 'OPEN' && !job.account_deleted_at &&
      job.character_status === 'ACTIVE' && !job.character_deleted_at && job.mode === memoryV3Mode(accountId);
    if (!eligible || (job.state === 'PROCESSING' && job.attempts > 0)) {
      // An expired claim may have already reached the provider. Do not replay it.
      await client.query(`UPDATE memory_consolidation_jobs SET state = $3, result_code = $4, lease_id = NULL, lease_expires_at = NULL
        WHERE account_id = $1 AND character_id = $2`, [accountId, job.character_id,
        eligible ? 'FAILED' : 'CANCELLED', eligible ? 'PROVIDER_OUTCOME_UNKNOWN' : 'SCOPE_REVOKED']);
      return null;
    }
    const continuing = job.coverage_generation === job.input_generation;
    const assets = continuing ? job.covered_asset_ids : [];
    const candidates = continuing ? job.covered_candidate_ids : [];
    const sources = (await readEligibleSources(client, accountId, job.character_id))
      .filter((source) => !assets.includes(source.asset_id)).slice(0, 20 - assets.length);
    const pairs = (await readRevisionPairs(client, accountId, job.character_id))
      .filter((pair) => !candidates.includes(pair.candidate_id)).slice(0, 5 - candidates.length);
    const input = packConsolidation(sources, pairs);
    const hasInput = input.sources.length > 0 || input.revisionPairs.length > 0;
    const { rowCount } = hasInput ? await client.query(`INSERT INTO memory_consolidation_budget AS b (account_id, utc_day, reserved)
      VALUES ($1, (statement_timestamp() AT TIME ZONE 'UTC')::date, 1)
      ON CONFLICT (account_id) DO UPDATE SET utc_day = EXCLUDED.utc_day,
        reserved = CASE WHEN b.utc_day < EXCLUDED.utc_day THEN 1 ELSE b.reserved + 1 END
      WHERE b.utc_day < EXCLUDED.utc_day OR b.reserved < 20`, [accountId]) : { rowCount: 0 };
    if (!rowCount) {
      await client.query(`UPDATE memory_consolidation_jobs SET state = $3, result_code = $4, lease_id = NULL, lease_expires_at = NULL,
        due_at = CASE WHEN $3 = 'PENDING' THEN (date_trunc('day', statement_timestamp() AT TIME ZONE 'UTC') + interval '1 day') AT TIME ZONE 'UTC' ELSE due_at END
        WHERE account_id = $1 AND character_id = $2`, [accountId, job.character_id,
        hasInput ? 'PENDING' : input.more ? 'FAILED' : 'COMPLETED',
        hasInput ? 'DAILY_BUDGET' : input.more ? 'INPUT_UNIT_TOO_LARGE' : 'NO_SOURCES']);
      return null;
    }
    job.lease_id = randomUUID();
    job.attempts++;
    await client.query(`UPDATE memory_consolidation_jobs SET state = 'PROCESSING', lease_id = $3,
      lease_expires_at = statement_timestamp() + interval '60 seconds', attempts = $4
      WHERE account_id = $1 AND character_id = $2`, [accountId, job.character_id, job.lease_id, job.attempts]);
    const batch = { assets: [...assets, ...input.sources.map((source) => source.asset_id)],
      candidates: [...candidates, ...input.revisionPairs.map((pair) => pair.candidate_id)],
      number: (continuing ? job.completed_batches : 0) + 1, inputBound: input.inputBound };
    return { job, ...input, batch };
  });
}

async function publishTopic(client, job, proposal) {
  // Render validated evidence verbatim. The model selects evidence but cannot
  // introduce unsupported statements through a freeform summary field.
  let sources = proposal.sources;
  if (job.coverage_generation === job.input_generation) {
    const { rows: previous } = await client.query(`SELECT d.source_id, d.source_version
      FROM memory_topic_views t JOIN memory_derivations d USING (topic_id, account_id, character_id)
      WHERE t.account_id = $1 AND t.character_id = $2 AND t.topic_key = $3 AND t.input_generation = $4
        AND d.source_kind = 'ASSET'`, [job.account_id, job.character_id, proposal.topic, job.input_generation]);
    if (previous.length) {
      const versions = new Map(previous.map(({ source_id, source_version }) => [source_id, source_version]));
      const valid = (await readEligibleSources(client, job.account_id, job.character_id, [...versions.keys()]))
        .filter((source) => versions.get(source.asset_id) === source.version);
      const combined = new Map([...valid, ...sources].map((source) => [source.asset_id, source]));
      sources = [...combined.values()].slice(0, 5);
    }
  }
  const summary = sources.map(({ display_text }) => display_text).join('\n');
  const { rows: [{ topic_id: topicId }] } = await client.query(`INSERT INTO memory_topic_views AS t
    (account_id, character_id, topic_key, summary, policy_version, input_generation) VALUES ($1, $2, $3, $4, $5, $6)
    ON CONFLICT (account_id, character_id, topic_key) DO UPDATE SET summary = EXCLUDED.summary,
      policy_version = EXCLUDED.policy_version, input_generation = EXCLUDED.input_generation,
      version = t.version + 1, updated_at = statement_timestamp()
    RETURNING topic_id`, [job.account_id, job.character_id, proposal.topic, summary, job.policy_version, job.input_generation]);
  await client.query('DELETE FROM memory_derivations WHERE topic_id = $1', [topicId]);
  await client.query(`INSERT INTO memory_derivations (topic_id, account_id, character_id, source_kind, source_id, source_version)
    SELECT $1, $2, $3, 'ASSET', s.asset_id, s.version FROM unnest($4::uuid[], $5::bigint[]) AS s(asset_id, version)`,
  [topicId, job.account_id, job.character_id, sources.map((s) => s.asset_id), sources.map((s) => s.version)]);
}

async function runMemoryConsolidation({ store, accountId, consolidate }) {
  const claim = await claimJob(store, accountId);
  if (!claim) return false;
  const { job, sources, revisionPairs, batch, more } = claim;
  let response;
  let failure;
  try { response = await consolidate(sources, revisionPairs); } catch (error) { failure = error; }
  await transact(store, accountId, async (client) => {
    const { rows: [current] } = await client.query(`SELECT j.*, a.automatic_memory_enabled, a.automatic_memory_preference_source, a.automatic_memory_preference_version,
      a.revocation_epoch, a.account_status, a.deleted_at AS account_deleted_at, c.status AS character_status,
      c.deleted_at AS character_deleted_at FROM memory_consolidation_jobs j JOIN accounts a USING (account_id)
      JOIN characters c USING (account_id, character_id)
      WHERE j.account_id = $1 AND j.character_id = $2 AND j.lease_id = $3 AND j.state = 'PROCESSING'
        AND j.lease_expires_at > statement_timestamp() FOR UPDATE OF j`, [accountId, job.character_id, job.lease_id]);
    if (!current) return;
    if (!automaticAllowed(current) || current.account_status !== 'OPEN' || current.account_deleted_at ||
        current.character_status !== 'ACTIVE' || current.character_deleted_at || current.mode !== memoryV3Mode(accountId)) {
      return finish(client, job, 'CANCELLED', 'SCOPE_REVOKED', response?.usage);
    }
    if (current.input_generation !== job.input_generation) return finish(client, job, 'PENDING', 'NEW_GENERATION', response?.usage);
    if (current.automatic_memory_preference_version !== job.automatic_memory_preference_version ||
        current.revocation_epoch !== job.revocation_epoch || current.mode !== job.mode || current.policy_version !== job.policy_version) {
      return finish(client, job, 'CANCELLED', 'SCOPE_CHANGED', response?.usage);
    }
    if (failure) {
      const retry = failure.code === 'QWEN_UPSTREAM_REJECTED' && failure.details?.upstream_status === 429 && job.attempts < 2;
      const unknown = ['QWEN_TIMEOUT', 'QWEN_NETWORK_ERROR'].includes(failure.code);
      const reason = retry ? 'UPSTREAM_RATE_LIMIT' : unknown ? 'PROVIDER_OUTCOME_UNKNOWN' :
        failure.code === 'MEMORY_INPUT_BUDGET_EXCEEDED' ? 'INPUT_BUDGET_EXCEEDED' : 'MODEL_CALL_FAILED';
      return finish(client, job, retry ? 'PENDING' : 'FAILED', reason);
    }
    if (response?.usage?.prompt_tokens > MAX_CONSOLIDATION_INPUT) {
      return finish(client, job, 'FAILED', 'INPUT_BUDGET_EXCEEDED', response.usage);
    }
    const operations = response?.operations;
    if (!Array.isArray(operations) || operations.length > 5) return finish(client, job, 'FAILED', 'INVALID_OUTPUT', response?.usage);
    const proposals = validateTopics(operations.filter((item) => item?.operation === 'BUILD_TOPIC_VIEW'), sources);
    const eventProposals = validateEventOperations(operations.filter((item) => !['BUILD_TOPIC_VIEW', 'PROPOSE_REVISION'].includes(item?.operation)), sources);
    const revisions = validateRevisionOperations(operations.filter((item) => item?.operation === 'PROPOSE_REVISION'), revisionPairs);
    if (!proposals || !eventProposals || !revisions) return finish(client, job, 'FAILED', 'INVALID_OUTPUT', response?.usage);
    const latest = await readEligibleSources(client, accountId, job.character_id, sources.map((s) => s.asset_id));
    const currentSources = new Map(latest.map((s) => [s.asset_id, s]));
    if (sources.some((s) => currentSources.get(s.asset_id)?.version !== s.version || currentSources.get(s.asset_id)?.source_id !== s.source_id ||
      currentSources.get(s.asset_id)?.confirmed_candidate_id !== s.confirmed_candidate_id ||
      currentSources.get(s.asset_id)?.confirmed_candidate_version !== s.confirmed_candidate_version ||
      currentSources.get(s.asset_id)?.message_id !== s.message_id || currentSources.get(s.asset_id)?.message_version !== s.message_version)) {
      return finish(client, job, 'CANCELLED', 'SOURCE_CHANGED', response?.usage);
    }
    if (revisions.length) {
      const latestPairs = await readRevisionPairs(client, accountId, job.character_id);
      if (revisions.some((pair) => !latestPairs.some((item) => item.candidate_id === pair.candidate_id &&
        item.candidate_version === pair.candidate_version && item.asset_id === pair.asset_id && item.asset_version === pair.asset_version &&
        item.message_id === pair.message_id && item.message_version === pair.message_version))) {
        return finish(client, job, 'CANCELLED', 'REVISION_SOURCE_CHANGED', response?.usage);
      }
    }
    if (job.mode === 'active') {
      for (const proposal of proposals) await publishTopic(client, job, proposal);
      for (const proposal of eventProposals) await publishEventEntries(client, job, proposal);
      for (const revision of revisions) await attachRevision(client, job, revision);
    }
    const result = `${job.mode.toUpperCase()}_TOPICS_${proposals.length}` + (eventProposals.length ? `_EVENTS_${eventProposals.length}` : '') +
      (revisions.length ? `_REVISIONS_${revisions.length}` : '');
    return finish(client, job, more ? 'PENDING' : 'COMPLETED', result, response?.usage, batch);
  });
  return true;
}

async function runNextMemoryConsolidation({ pool, store, consolidate }) {
  const client = await pool.connect();
  let locked = false;
  let discard = false;
  try {
    try {
      const { rows: [lock] } = await client.query('SELECT pg_try_advisory_lock(7343, 3) AS locked');
      locked = lock.locked;
    } catch (error) {
      // A lost response can leave a session advisory lock held.
      discard = true;
      throw error;
    }
    if (!locked) return false;
    const { rows: [job] } = await client.query(`SELECT account_id FROM memory_consolidation_jobs
      WHERE (state = 'PENDING' AND due_at <= statement_timestamp())
         OR (state = 'PROCESSING' AND lease_expires_at <= statement_timestamp())
      ORDER BY due_at, account_id, character_id LIMIT 1`);
    return job ? await runMemoryConsolidation({ store, accountId: job.account_id, consolidate }) : false;
  } finally {
    if (locked) {
      try { await client.query('SELECT pg_advisory_unlock(7343, 3)'); } catch { discard = true; }
    }
    client.release(discard);
  }
}

module.exports = { runMemoryConsolidation, runNextMemoryConsolidation, validateTopics };
