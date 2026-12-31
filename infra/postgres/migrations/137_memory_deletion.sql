BEGIN;
-- Retain the user's chat history while denying subsequent model use.
ALTER TABLE messages ADD COLUMN memory_revoked_at timestamptz;
CREATE INDEX deletion_targets_memory_vector_pending_idx ON deletion_targets
  (account_id, updated_at, deletion_job_id)
  WHERE target_type = 'RELATIONSHIP_ASSET_EMBEDDINGS'
    AND deleted_at IS NULL AND state IN ('PENDING', 'FAILED');
INSERT INTO schema_migrations (migration_id) VALUES ('137_memory_deletion.sql');
COMMIT;
