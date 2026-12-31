BEGIN;

ALTER TABLE deletion_jobs ADD CONSTRAINT deletion_jobs_scope_with_life_event_check
  CHECK (scope IN ('ACCOUNT', 'CONVERSATION', 'MESSAGE', 'MEMORY', 'MEDIA', 'RELATIONSHIP_ASSET', 'LIFE_EVENT')) NOT VALID;
ALTER TABLE deletion_jobs DROP CONSTRAINT deletion_jobs_scope_check;
ALTER TABLE deletion_jobs RENAME CONSTRAINT deletion_jobs_scope_with_life_event_check TO deletion_jobs_scope_check;

COMMIT;

BEGIN;
ALTER TABLE deletion_jobs VALIDATE CONSTRAINT deletion_jobs_scope_check;
INSERT INTO schema_migrations (migration_id) VALUES ('078_life_event_deletion_scope.sql');
COMMIT;
