BEGIN;

-- Keep the user as the activation actor. A manually composed note, edited
-- confirmation or historical record lacking a job stamp cannot become a V2
-- event just because its display text happens to match.
CREATE VIEW confirmed_v2_event_sources WITH (security_invoker = true) AS
SELECT s.asset_id, s.account_id, s.character_id, s.version AS asset_version,
  n.candidate_id, n.version AS candidate_version, m.message_id, m.version AS message_version
FROM relationship_assets s
JOIN memory_candidates n ON n.candidate_id = s.source_candidate_id
  AND n.account_id = s.account_id AND n.character_id = s.character_id
JOIN messages m ON m.message_id = n.source_message_id
JOIN conversations cv ON cv.conversation_id = m.conversation_id
  AND cv.account_id = s.account_id AND cv.character_id = s.character_id
JOIN automatic_memory_jobs j ON j.account_id = s.account_id AND j.message_id = m.message_id
WHERE s.activation_actor = 'USER' AND s.type = 'development_note'
  AND s.automatic_source_message_id IS NULL AND s.automatic_policy_version IS NULL
  AND s.state = 'ACTIVE' AND s.deleted_at IS NULL AND s.valid_from <= statement_timestamp()
  AND s.valid_until > statement_timestamp() AND COALESCE(s.fact_conflict, '') NOT IN ('OPEN', 'RESOLVED_NEW')
  AND n.type = 'development_note' AND n.state = 'CONFIRMED' AND n.last_transition_actor = 'USER'
  AND n.deleted_at IS NULL AND n.provider = 'qwen' AND n.display_text = s.display_text
  AND s.value_json = CASE WHEN n.normalized_value IS JSON OBJECT THEN n.normalized_value::jsonb END
  AND s.value_json->>'extraction_policy' = 'v2' AND s.value_json->>'source_id' = m.message_id::text
  AND s.value_json->>'source_version' = m.version::text
  AND s.value_json->>'fact_key' ~ '^v2:recent:event:[0-9a-f]{64}$'
  AND s.value_json->>'fact_value' IN ('PLANNED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED')
  AND s.value_json->>'context_message_id' IS NULL
  AND s.valid_until = CASE WHEN pg_input_is_valid(s.value_json->>'valid_until', 'timestamptz')
    THEN (s.value_json->>'valid_until')::timestamptz END
  AND j.mode = 'active' AND j.state = 'COMPLETED' AND j.result_code = 'ACTIVE_CANDIDATES_1'
  AND j.preference_version > 0
  AND m.memory_turn @> jsonb_build_object('completed', true, 'source_id', m.message_id,
    'automatic_version', j.preference_version, 'revocation_epoch', j.revocation_epoch)
  AND m.actor = 'USER' AND m.safety_level = 'R0' AND m.deleted_at IS NULL AND m.retention_expires_at > statement_timestamp()
  AND NOT m.memory_refused AND m.memory_revoked_at IS NULL AND m.attachments = '[]'::jsonb
  AND regexp_replace(btrim(convert_from(m.content_ciphertext, 'UTF8')), '[。！!]+$', '') = s.display_text
  AND cv.status <> 'DELETED' AND cv.deleted_at IS NULL AND cv.retention_expires_at > statement_timestamp();
GRANT SELECT ON confirmed_v2_event_sources TO qiyu_app;

-- Preserve 077's column order and historical automatic-source support. The
-- admission check above uses the job's original consent. Reusing a fact in a
-- new consolidation additionally requires current consent in the worker.
CREATE OR REPLACE VIEW recallable_memory_thread_entries WITH (security_invoker = true) AS
SELECT e.thread_id, e.account_id, e.character_id, e.asset_id, e.asset_version, e.message_id, e.message_version,
  e.stage, e.recorded_at, s.display_text, m.created_at AS expressed_at, e.effective_date,
  LEAST(e.effective_date, (m.created_at AT TIME ZONE 'UTC' + make_interval(mins => COALESCE(e.source_utc_offset_minutes, 0)))::date) AS chronology_date
FROM memory_thread_entries e JOIN memory_threads t USING (thread_id, account_id, character_id)
JOIN accounts a USING (account_id)
JOIN characters c USING (account_id, character_id)
JOIN relationship_assets s ON s.asset_id = e.asset_id AND s.account_id = e.account_id
  AND s.character_id = e.character_id AND s.version = e.asset_version
JOIN messages m ON m.message_id = e.message_id AND m.version = e.message_version
JOIN conversations cv ON cv.conversation_id = m.conversation_id AND cv.account_id = e.account_id AND cv.character_id = e.character_id
WHERE a.account_status = 'OPEN' AND a.deleted_at IS NULL AND c.status = 'ACTIVE' AND c.deleted_at IS NULL
  AND s.state = 'ACTIVE' AND s.deleted_at IS NULL AND s.valid_from <= statement_timestamp()
  AND (s.valid_until IS NULL OR s.valid_until > statement_timestamp())
  AND COALESCE(s.fact_conflict, '') NOT IN ('OPEN', 'RESOLVED_NEW')
  AND m.actor = 'USER' AND m.safety_level = 'R0' AND m.deleted_at IS NULL AND m.retention_expires_at > statement_timestamp()
  AND NOT m.memory_refused AND m.memory_revoked_at IS NULL
  AND cv.status <> 'DELETED' AND cv.deleted_at IS NULL AND cv.retention_expires_at > statement_timestamp()
  AND ((s.activation_actor = 'SYSTEM' AND s.automatic_source_message_id = m.message_id)
    OR EXISTS (SELECT 1 FROM confirmed_v2_event_sources verified
      WHERE verified.asset_id = e.asset_id AND verified.asset_version = e.asset_version
        AND verified.message_id = e.message_id AND verified.message_version = e.message_version
        AND verified.account_id = e.account_id AND verified.character_id = e.character_id));

INSERT INTO schema_migrations (migration_id) VALUES ('142_confirmed_v2_event_sources.sql');
COMMIT;
