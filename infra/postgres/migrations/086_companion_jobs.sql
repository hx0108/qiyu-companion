BEGIN;
CREATE TABLE companion_jobs (
 job_id uuid PRIMARY KEY,
 account_id uuid NOT NULL REFERENCES accounts(account_id),
 character_id uuid NOT NULL,
 kind text NOT NULL CHECK(kind='JOURNAL_GENERATE'),
 state text NOT NULL CHECK(state IN ('PENDING','RUNNING','COMPLETED','FAILED','CANCELLED')),
 version bigint NOT NULL CHECK(version>0),
 epoch bigint NOT NULL CHECK(epoch>0),
 lease_owner text,
 lease_token uuid,
 lease_until timestamptz,
 payload_json jsonb NOT NULL CHECK(jsonb_typeof(payload_json)='object'),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(character_id,account_id) REFERENCES characters(character_id,account_id),
 CHECK((state='RUNNING' AND lease_owner IS NOT NULL AND lease_token IS NOT NULL AND lease_until IS NOT NULL) OR (state<>'RUNNING' AND lease_token IS NULL AND lease_until IS NULL))
);
CREATE INDEX companion_jobs_pending ON companion_jobs(created_at,job_id) WHERE state='PENDING';
CREATE INDEX companion_jobs_lease ON companion_jobs(lease_until) WHERE state='RUNNING';
ALTER TABLE companion_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE companion_jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY companion_jobs_scope ON companion_jobs FOR ALL TO qiyu_app
 USING(account_id=app.current_account_id()) WITH CHECK(account_id=app.current_account_id());
GRANT SELECT,INSERT,UPDATE,DELETE ON companion_jobs TO qiyu_app;
INSERT INTO schema_migrations(migration_id) VALUES('086_companion_jobs.sql');
COMMIT;
