-- Only domestic e-mail membership. Never store messages, audio or provider payloads.
BEGIN;
CREATE TABLE cn_membership_usage (
  account_id uuid NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  receipt_id uuid NOT NULL,
  kind text NOT NULL CHECK(kind IN ('IMAGE','READING','ROOM','STORY','VOICE')),
  window_key text NOT NULL CHECK(length(window_key) BETWEEN 1 AND 80),
  units integer NOT NULL CHECK(units BETWEEN 0 AND 1200 AND (kind='VOICE' OR units<=1)),
  state text NOT NULL CHECK(state IN ('HELD','SETTLED')),
  held_until timestamptz,
  next_segment text CHECK(kind='READING' OR next_segment IS NULL),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK(state='SETTLED' OR (held_until IS NOT NULL AND units>0)),
  PRIMARY KEY(account_id,receipt_id)
);
CREATE INDEX cn_membership_usage_window ON cn_membership_usage(account_id,window_key,kind);
ALTER TABLE cn_membership_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE cn_membership_usage FORCE ROW LEVEL SECURITY;
CREATE POLICY cn_usage_owner ON cn_membership_usage FOR ALL TO qiyu_app
  USING(account_id=app.current_account_id()) WITH CHECK(account_id=app.current_account_id());
GRANT SELECT,INSERT,UPDATE(units,state,next_segment) ON cn_membership_usage TO qiyu_app;
INSERT INTO schema_migrations(migration_id) VALUES ('148_cn_membership_usage.sql');
COMMIT;
