BEGIN;
ALTER TABLE media_assets ADD COLUMN object_version text;
INSERT INTO schema_migrations(migration_id) VALUES ('108_media_asset_object_version.sql');
COMMIT;
