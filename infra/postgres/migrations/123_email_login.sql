BEGIN;
CREATE TABLE email_login_identities (
  email_key bytea PRIMARY KEY CHECK (octet_length(email_key)=32),
  account_id uuid NOT NULL UNIQUE REFERENCES accounts(account_id) ON DELETE CASCADE
);
CREATE TABLE email_login_challenges (
  email_key bytea PRIMARY KEY,
  challenge_id uuid NOT NULL UNIQUE,
  code_digest bytea NOT NULL,
  attempts smallint NOT NULL DEFAULT 0,
  delivered boolean NOT NULL DEFAULT false,
  expires_at timestamptz NOT NULL
);
CREATE INDEX email_login_challenges_expiry ON email_login_challenges(expires_at);
CREATE TABLE email_send_buckets (
  bucket_key bytea NOT NULL,
  bucket_start bigint NOT NULL,
  used integer NOT NULL,
  PRIMARY KEY(bucket_key, bucket_start)
);
CREATE INDEX email_send_buckets_expiry ON email_send_buckets(bucket_start);
CREATE TABLE email_login_sessions (
  account_id uuid PRIMARY KEY REFERENCES accounts(account_id) ON DELETE CASCADE,
  access_hash bytea NOT NULL UNIQUE,
  refresh_hash bytea NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  refresh_expires_at timestamptz NOT NULL
);
CREATE FUNCTION app.clear_closed_email_credentials() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  DELETE FROM public.email_login_challenges WHERE email_key IN
    (SELECT email_key FROM public.email_login_identities WHERE account_id=NEW.account_id);
  DELETE FROM public.email_login_sessions WHERE account_id=NEW.account_id;
  DELETE FROM public.email_login_identities WHERE account_id=NEW.account_id;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.clear_closed_email_credentials() FROM PUBLIC;
CREATE TRIGGER clear_closed_email_credentials AFTER UPDATE OF account_status ON accounts
  FOR EACH ROW WHEN (NEW.account_status='CLOSED' AND OLD.account_status IS DISTINCT FROM NEW.account_status)
  EXECUTE FUNCTION app.clear_closed_email_credentials();
REVOKE ALL ON email_login_identities,email_login_challenges,email_send_buckets,email_login_sessions FROM PUBLIC,qiyu_app;
INSERT INTO schema_migrations(migration_id) VALUES ('123_email_login.sql');
COMMIT;
