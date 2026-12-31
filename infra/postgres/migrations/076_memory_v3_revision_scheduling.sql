BEGIN;

ALTER TABLE memory_candidates ADD COLUMN v3_revision_asset_id uuid;
ALTER TABLE memory_candidates ADD COLUMN v3_revision_asset_version bigint;
ALTER TABLE memory_candidates ADD COLUMN v3_revision_message_version bigint;
ALTER TABLE memory_candidates ADD CONSTRAINT memory_candidate_v3_revision_shape CHECK (
  (v3_revision_asset_id IS NULL AND v3_revision_asset_version IS NULL AND v3_revision_message_version IS NULL)
  OR (v3_revision_asset_id IS NOT NULL AND v3_revision_asset_version > 0 AND v3_revision_message_version > 0
    AND v3_revision_asset_version IS NOT NULL AND v3_revision_message_version IS NOT NULL)
);

-- The extraction worker creates the conflict candidate in the same transaction
-- as its source recheck. Scheduling from INSERT avoids a loop when V3 annotates it.
CREATE TRIGGER memory_consolidation_conflict_added AFTER INSERT ON memory_candidates
  FOR EACH ROW WHEN (NEW.state = 'CANDIDATE' AND NEW.provider = 'qwen' AND NEW.source_message_id IS NOT NULL)
  EXECUTE FUNCTION app.schedule_memory_consolidation();

INSERT INTO schema_migrations (migration_id) VALUES ('076_memory_v3_revision_scheduling.sql');
COMMIT;
