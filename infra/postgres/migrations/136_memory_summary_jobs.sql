BEGIN;
-- NULL identifies older jobs that did not capture the authorising version.
ALTER TABLE conversation_summary_jobs
  ADD COLUMN captured_character_version bigint,
  ADD COLUMN allow_previous_summary boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX conversation_summary_single_pending_v31
  ON conversation_summary_jobs (account_id, conversation_id, source_to_id, captured_revocation_epoch)
  WHERE captured_character_version IS NOT NULL AND state IN ('PENDING','PROCESSING');
INSERT INTO schema_migrations (migration_id) VALUES ('136_memory_summary_jobs.sql');
COMMIT;
