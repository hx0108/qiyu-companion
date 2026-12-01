BEGIN;
ALTER TABLE companion_jobs DROP CONSTRAINT companion_jobs_kind_check;
ALTER TABLE companion_jobs ADD CONSTRAINT companion_jobs_kind_check CHECK(kind IN ('JOURNAL_GENERATE','CHAIN_GENERATE'));
CREATE UNIQUE INDEX companion_chain_round_job ON companion_jobs(account_id,(payload_json->>'activity_id'),(payload_json->>'round')) WHERE kind='CHAIN_GENERATE';
INSERT INTO schema_migrations(migration_id) VALUES('088_chain_jobs.sql');
COMMIT;
