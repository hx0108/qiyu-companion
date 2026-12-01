BEGIN;

ALTER TABLE automatic_memory_jobs ADD COLUMN source_utc_offset_minutes smallint
  CHECK (source_utc_offset_minutes BETWEEN -720 AND 840);

ALTER TABLE memory_thread_entries ADD COLUMN effective_date date,
  ADD COLUMN source_utc_offset_minutes smallint CHECK (source_utc_offset_minutes BETWEEN -720 AND 840);

-- Append to the original view column order so previous application images can
-- still read it after an application rollback. A future appointment date does
-- not make the planning statement newer than an already observed milestone.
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
  AND s.automatic_source_message_id = m.message_id
JOIN conversations cv ON cv.conversation_id = m.conversation_id AND cv.account_id = e.account_id AND cv.character_id = e.character_id
WHERE a.account_status = 'OPEN' AND a.deleted_at IS NULL AND c.status = 'ACTIVE' AND c.deleted_at IS NULL
  AND s.state = 'ACTIVE' AND s.deleted_at IS NULL AND s.valid_from <= statement_timestamp()
  AND (s.valid_until IS NULL OR s.valid_until > statement_timestamp())
  AND m.actor = 'USER' AND m.safety_level = 'R0' AND m.deleted_at IS NULL AND m.retention_expires_at > statement_timestamp()
  AND cv.status <> 'DELETED' AND cv.deleted_at IS NULL AND cv.retention_expires_at > statement_timestamp();

INSERT INTO schema_migrations (migration_id) VALUES ('077_memory_v3_event_effective_date.sql');
COMMIT;
