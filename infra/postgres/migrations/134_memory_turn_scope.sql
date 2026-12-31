BEGIN;
-- The old DEFAULT and LEGACY booleans are not evidence of consent.
-- Preserve the stored values for audit. Readers require a USER decision.
ALTER TABLE accounts ALTER COLUMN automatic_memory_enabled SET DEFAULT false;
ALTER TABLE accounts ADD COLUMN automatic_memory_prompted boolean NOT NULL DEFAULT false;
ALTER TABLE messages ADD COLUMN memory_turn jsonb
  CHECK (memory_turn IS NULL OR jsonb_typeof(memory_turn) = 'object');
INSERT INTO schema_migrations (migration_id) VALUES ('134_memory_turn_scope.sql');
COMMIT;
