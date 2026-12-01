BEGIN;
CREATE TABLE chat_provider_grants (
  grant_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES conversations ON DELETE CASCADE,
  notice_version text NOT NULL,
  text_hash bytea NOT NULL CHECK (octet_length(text_hash)=32),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '2 minutes',
  claimed_at timestamptz,
  revoked_at timestamptz
);
CREATE INDEX chat_provider_grants_account ON chat_provider_grants(account_id,expires_at);
ALTER TABLE chat_provider_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_provider_grants FORCE ROW LEVEL SECURITY;
CREATE POLICY chat_provider_grant_scope ON chat_provider_grants TO qiyu_app
USING (account_id=app.current_account_id()) WITH CHECK (account_id=app.current_account_id());
GRANT SELECT, INSERT, UPDATE(revoked_at,claimed_at) ON chat_provider_grants TO qiyu_app;
INSERT INTO schema_migrations(migration_id) VALUES ('126_chat_provider_grants.sql');
COMMIT;
