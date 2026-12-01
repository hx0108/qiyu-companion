BEGIN;
-- A trusted reviewer workflow must create/update these records separately.
-- No application write grant or automatic approval is provided.
CREATE TABLE character_voice_bindings (
 account_id uuid NOT NULL,
 character_id uuid NOT NULL,
 voice_id text NOT NULL CHECK (voice_id ~ '^[A-Za-z0-9._:-]{1,128}$'),
 authorization_version bigint NOT NULL CHECK (authorization_version > 0),
 authorization_record_id text NOT NULL CHECK (length(authorization_record_id) BETWEEN 1 AND 128),
 rights_review_id text NOT NULL CHECK (length(rights_review_id) BETWEEN 1 AND 128),
 state text NOT NULL CHECK (state IN ('APPROVED','REVOKED')),
 revoked_at timestamptz,
 PRIMARY KEY(account_id,character_id),
 FOREIGN KEY(character_id,account_id) REFERENCES characters(character_id,account_id) ON DELETE CASCADE,
 CHECK ((state='APPROVED' AND revoked_at IS NULL) OR (state='REVOKED' AND revoked_at IS NOT NULL))
);
CREATE FUNCTION app.character_voice_binding_version_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.account_id<>OLD.account_id OR NEW.character_id<>OLD.character_id OR NEW.authorization_version<=OLD.authorization_version THEN
  RAISE EXCEPTION 'CHARACTER_VOICE_VERSION_INVALID' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER character_voice_binding_version_guard BEFORE UPDATE ON character_voice_bindings FOR EACH ROW EXECUTE FUNCTION app.character_voice_binding_version_guard();
ALTER TABLE character_voice_bindings ENABLE ROW LEVEL SECURITY;
ALTER TABLE character_voice_bindings FORCE ROW LEVEL SECURITY;
CREATE POLICY character_voice_bindings_read ON character_voice_bindings FOR SELECT TO qiyu_app USING (account_id=app.current_account_id());
REVOKE ALL ON character_voice_bindings FROM PUBLIC,qiyu_app;
GRANT SELECT ON character_voice_bindings TO qiyu_app;
INSERT INTO schema_migrations(migration_id) VALUES ('099_character_voice_bindings.sql');
COMMIT;
