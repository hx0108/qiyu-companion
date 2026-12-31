BEGIN;
-- NULL denotes a legacy job whose creation-time character version is unknown.
ALTER TABLE media_jobs ADD COLUMN character_version bigint
  CHECK (character_version IS NULL OR character_version > 0);
INSERT INTO schema_migrations(migration_id) VALUES ('082_media_character_version.sql');
COMMIT;
