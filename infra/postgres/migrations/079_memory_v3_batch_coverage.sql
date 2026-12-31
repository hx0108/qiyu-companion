BEGIN;

ALTER TABLE memory_consolidation_jobs ADD COLUMN coverage_generation bigint CHECK (coverage_generation > 0),
  ADD COLUMN covered_asset_ids uuid[] NOT NULL DEFAULT '{}' CHECK (cardinality(covered_asset_ids) <= 20),
  ADD COLUMN covered_candidate_ids uuid[] NOT NULL DEFAULT '{}' CHECK (cardinality(covered_candidate_ids) <= 5),
  ADD COLUMN completed_batches smallint NOT NULL DEFAULT 0 CHECK (completed_batches BETWEEN 0 AND 25),
  ADD COLUMN last_input_byte_bound integer CHECK (last_input_byte_bound BETWEEN 1 AND 6000);

ALTER TABLE memory_topic_views ADD COLUMN input_generation bigint CHECK (input_generation > 0);

INSERT INTO schema_migrations (migration_id) VALUES ('079_memory_v3_batch_coverage.sql');
COMMIT;
