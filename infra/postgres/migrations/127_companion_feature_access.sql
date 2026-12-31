BEGIN;
CREATE TABLE companion_feature_access (
  account_id uuid NOT NULL REFERENCES accounts ON DELETE CASCADE,
  feature text NOT NULL CHECK (feature IN ('text','voice')),
  notice_version text NOT NULL,
  enabled boolean NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(account_id,feature)
);
ALTER TABLE companion_feature_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE companion_feature_access FORCE ROW LEVEL SECURITY;
CREATE POLICY companion_feature_owner ON companion_feature_access TO qiyu_app
USING (account_id = app.current_account_id()) WITH CHECK (account_id = app.current_account_id());
GRANT SELECT, INSERT, UPDATE(notice_version,enabled,updated_at) ON companion_feature_access TO qiyu_app;
INSERT INTO schema_migrations(migration_id) VALUES ('127_companion_feature_access.sql');
COMMIT;
