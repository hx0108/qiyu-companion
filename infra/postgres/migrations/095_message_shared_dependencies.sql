BEGIN;
ALTER TABLE messages ADD COLUMN shared_dependencies jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(shared_dependencies)='array');
COMMENT ON COLUMN messages.shared_dependencies IS 'Authorization references only; no copied source text';
INSERT INTO schema_migrations(migration_id) VALUES('095_message_shared_dependencies.sql');
COMMIT;
