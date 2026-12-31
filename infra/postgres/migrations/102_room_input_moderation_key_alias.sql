BEGIN;
CREATE TABLE companion_room_input_moderation_key_alias (
 account_id uuid NOT NULL, room_id uuid NOT NULL,
 request_key text NOT NULL CHECK(length(request_key) BETWEEN 1 AND 128),
 canonical_key text NOT NULL,
 PRIMARY KEY(account_id,room_id,request_key),
 FOREIGN KEY(account_id,room_id,canonical_key) REFERENCES companion_room_input_moderation(account_id,room_id,request_key)
);
INSERT INTO companion_room_input_moderation_key_alias(account_id,room_id,request_key,canonical_key)
 SELECT account_id,room_id,request_key,request_key FROM companion_room_input_moderation;
ALTER TABLE companion_room_input_moderation_key_alias ENABLE ROW LEVEL SECURITY;
ALTER TABLE companion_room_input_moderation_key_alias FORCE ROW LEVEL SECURITY;
CREATE POLICY room_input_moderation_alias_scope ON companion_room_input_moderation_key_alias TO qiyu_app USING(account_id=app.current_account_id()) WITH CHECK(account_id=app.current_account_id());
GRANT SELECT,INSERT ON companion_room_input_moderation_key_alias TO qiyu_app;
INSERT INTO schema_migrations(migration_id) VALUES('102_room_input_moderation_key_alias.sql');
COMMIT;
