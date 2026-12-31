BEGIN;
-- Deploy before the new API. Old readers ignore this nullable column.
-- A prior rejection cannot be backfilled from an adjustable wall clock.
ALTER TABLE memory_candidates ADD COLUMN rejection_clock jsonb
  CHECK (rejection_clock IS NULL OR (
    jsonb_typeof(rejection_clock) = 'object'
    AND rejection_clock ?& ARRAY['clock_id', 'tick_ns']
    AND jsonb_typeof(rejection_clock->'clock_id') = 'string'
    AND jsonb_typeof(rejection_clock->'tick_ns') = 'string'
    AND rejection_clock->>'clock_id' ~ '^[0-9a-f]{64}$'
    AND rejection_clock->>'tick_ns' ~ '^[0-9]{1,20}$'
    AND rejection_clock - 'clock_id' - 'tick_ns' = '{}'::jsonb
  ));
INSERT INTO schema_migrations (migration_id) VALUES ('143_memory_rejection_clock.sql');
COMMIT;
