BEGIN;
-- Existing aliases receive the migration time: their age is unknown, so they
-- must be retained for a full window after this migration.
ALTER TABLE companion_room_input_moderation_key_alias
 ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();
INSERT INTO schema_migrations(migration_id) VALUES('106_room_moderation_alias_retention.sql');
COMMIT;
