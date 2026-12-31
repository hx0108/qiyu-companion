-- Local candidate only. No new account entitlement, V1 action or production route.
BEGIN;
CREATE TABLE story_access (
  account_id uuid PRIMARY KEY REFERENCES accounts(account_id) ON DELETE CASCADE,
  revision bigint NOT NULL CHECK (revision>=0),
  decision text NOT NULL CHECK (decision IN ('ACCEPT','REVOKE','UNKNOWN')),
  notice text,
  receipts jsonb NOT NULL CHECK (jsonb_typeof(receipts)='object'),
  stopped jsonb NOT NULL CHECK (jsonb_typeof(stopped)='object')
);
CREATE TABLE story_runs (
  activity_id uuid PRIMARY KEY, account_id uuid NOT NULL, character_id uuid NOT NULL,
  domain text NOT NULL DEFAULT 'FICTION' CHECK (domain='FICTION'),
  root_id uuid NOT NULL, expires_at timestamptz NOT NULL, data jsonb NOT NULL,
  CHECK (jsonb_typeof(data)='object' AND data->>'id'=activity_id::text AND data->>'char'=character_id::text),
  FOREIGN KEY(activity_id,account_id,character_id,domain)
    REFERENCES companion_activities(activity_id,account_id,character_id,domain) ON DELETE CASCADE,
  FOREIGN KEY(root_id,account_id,character_id,domain)
    REFERENCES companion_activities(activity_id,account_id,character_id,domain) ON DELETE CASCADE
);
CREATE INDEX story_runs_owner ON story_runs(account_id,character_id,expires_at);
CREATE TABLE story_commands (
  command_id uuid PRIMARY KEY, account_id uuid NOT NULL, activity_id uuid NOT NULL,
  status text NOT NULL CHECK(status IN ('PENDING','CANCELLED','FAILED','SUCCEEDED')),
  receipt jsonb NOT NULL CHECK (jsonb_typeof(receipt)='object' AND NOT receipt ?| ARRAY['text','prompt','reply']),
  FOREIGN KEY(activity_id,account_id) REFERENCES companion_activities(activity_id,account_id) ON DELETE CASCADE
);
CREATE INDEX story_commands_owner ON story_commands(account_id,activity_id);
CREATE UNIQUE INDEX story_one_pending ON story_commands(activity_id) WHERE status='PENDING';
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['story_access','story_runs','story_commands'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('CREATE POLICY story_scope ON %I FOR ALL TO qiyu_app USING(account_id=app.current_account_id()) WITH CHECK(account_id=app.current_account_id())',t);
    EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON %I TO qiyu_app',t);
  END LOOP;
END $$;
INSERT INTO schema_migrations(migration_id) VALUES('146_story_v2.sql');
COMMIT;
