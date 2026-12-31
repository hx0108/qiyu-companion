'use strict';

async function readRevisionPairs(client, accountId, characterId) {
  const { rows } = await client.query(`SELECT n.candidate_id, n.version AS candidate_version, n.display_text AS proposed_text,
    m.message_id, m.version AS message_version, a.asset_id, a.version AS asset_version, a.display_text AS previous_text
    FROM memory_candidates n
    CROSS JOIN LATERAL (SELECT CASE WHEN n.normalized_value IS JSON OBJECT THEN n.normalized_value::jsonb ELSE '{}'::jsonb END AS value) data
    JOIN messages m ON m.message_id = n.source_message_id
    JOIN accounts owner ON owner.account_id = n.account_id AND owner.automatic_memory_enabled
      AND owner.automatic_memory_preference_source = 'USER'
      AND m.memory_turn->>'automatic_version' = owner.automatic_memory_preference_version::text
      AND m.memory_turn->>'revocation_epoch' = owner.revocation_epoch::text
      AND m.memory_turn->>'source_id' = m.message_id::text AND m.memory_turn->'completed' = 'true'::jsonb
    JOIN conversations c ON c.conversation_id = m.conversation_id AND c.account_id = n.account_id AND c.character_id = n.character_id
    JOIN relationship_assets a ON a.account_id = n.account_id AND a.character_id = n.character_id
      AND a.value_json->>'fact_key' = data.value->>'fact_key'
    WHERE n.account_id = $1 AND n.character_id = $2 AND n.state = 'CANDIDATE' AND n.deleted_at IS NULL
      AND n.expires_at > statement_timestamp() AND n.provider = 'qwen' AND n.type = 'development_note'
      AND data.value ? 'extraction_model' AND n.v3_revision_asset_id IS NULL
      AND ((data.value->>'fact_key' = 'communication.response_style'
          AND data.value->>'fact_value' IN ('direct', 'concise', 'detailed')
          AND a.value_json->>'fact_value' IN ('direct', 'concise', 'detailed'))
        OR (data.value->>'fact_key' IN ('user.preference.drink:coffee', 'user.preference.drink:tea', 'user.preference.drink:hot_americano')
          AND data.value->>'fact_value' IN ('like', 'dislike') AND a.value_json->>'fact_value' IN ('like', 'dislike')))
      AND a.value_json->>'fact_value' <> data.value->>'fact_value' AND a.type IN ('PREFERENCE', 'development_note')
      AND a.state = 'ACTIVE' AND a.deleted_at IS NULL AND a.valid_from <= statement_timestamp()
      AND (a.valid_until IS NULL OR a.valid_until > statement_timestamp())
      AND NOT EXISTS (SELECT 1 FROM relationship_assets other WHERE other.account_id = a.account_id
        AND other.character_id = a.character_id AND other.asset_id <> a.asset_id
        AND other.value_json->>'fact_key' = a.value_json->>'fact_key' AND other.state = 'ACTIVE' AND other.deleted_at IS NULL
        AND other.valid_from <= statement_timestamp() AND (other.valid_until IS NULL OR other.valid_until > statement_timestamp()))
      AND NOT m.memory_refused AND m.memory_revoked_at IS NULL AND m.actor = 'USER' AND m.safety_level = 'R0'
      AND m.deleted_at IS NULL AND m.retention_expires_at > statement_timestamp()
      AND COALESCE(a.fact_conflict, '') NOT IN ('OPEN', 'RESOLVED_NEW')
      AND c.status <> 'DELETED' AND c.deleted_at IS NULL AND c.retention_expires_at > statement_timestamp()
      AND regexp_replace(btrim(convert_from(m.content_ciphertext, 'UTF8')), '[。！!]+$', '') = n.display_text
      AND char_length(n.display_text) <= 120 AND char_length(a.display_text) <= 120
    ORDER BY n.created_at DESC, n.candidate_id LIMIT 5 FOR SHARE OF n, m, c, a`, [accountId, characterId]);
  return rows;
}

function validateRevisionOperations(operations, pairs) {
  const seen = new Set();
  const selected = [];
  for (const item of operations) {
    if (Object.keys(item).some((key) => !['operation', 'candidate_id', 'asset_id'].includes(key)) ||
        seen.has(item.candidate_id) || seen.has(item.asset_id)) return null;
    const pair = pairs.find((pair) => pair.candidate_id === item.candidate_id && pair.asset_id === item.asset_id);
    if (!pair) return null;
    seen.add(item.candidate_id);
    seen.add(item.asset_id);
    selected.push(pair);
  }
  return selected;
}

async function attachRevision(client, job, pair) {
  await client.query(`UPDATE memory_candidates SET v3_revision_asset_id = $4, v3_revision_asset_version = $5,
    v3_revision_message_version = $7
    WHERE account_id = $1 AND character_id = $2 AND candidate_id = $3 AND version = $6 AND state = 'CANDIDATE'`,
  [job.account_id, job.character_id, pair.candidate_id, pair.asset_id, pair.asset_version, pair.candidate_version, pair.message_version]);
}

module.exports = { readRevisionPairs, validateRevisionOperations, attachRevision };
