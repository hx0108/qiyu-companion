BEGIN;
CREATE TABLE companion_rooms (
 room_id uuid PRIMARY KEY, account_id uuid NOT NULL REFERENCES accounts(account_id),
 domain text NOT NULL DEFAULT 'ROOM_SHARED' CHECK(domain='ROOM_SHARED'),
 state text NOT NULL CHECK(state IN ('ACTIVE','CANCELLED')), epoch bigint NOT NULL CHECK(epoch>0),
 version bigint NOT NULL CHECK(version>0), payload_json jsonb NOT NULL,
 UNIQUE(room_id,account_id)
);
CREATE TABLE companion_room_members (
 room_id uuid NOT NULL, account_id uuid NOT NULL, character_id uuid NOT NULL, slot smallint NOT NULL CHECK(slot BETWEEN 1 AND 3),
 PRIMARY KEY(room_id,character_id), UNIQUE(room_id,slot), UNIQUE(room_id,account_id,character_id),
 FOREIGN KEY(room_id,account_id) REFERENCES companion_rooms(room_id,account_id),
 FOREIGN KEY(character_id,account_id) REFERENCES characters(character_id,account_id)
);
CREATE TABLE companion_room_turns (
 turn_id uuid PRIMARY KEY, room_id uuid NOT NULL, account_id uuid NOT NULL,
 epoch bigint NOT NULL CHECK(epoch>0), state text NOT NULL CHECK(state IN ('PENDING','LEASED','COMPLETED','CANCELLED')),
 lease_token uuid, lease_owner text, lease_until bigint,
 payload_json jsonb NOT NULL,
 FOREIGN KEY(room_id,account_id) REFERENCES companion_rooms(room_id,account_id),
 CHECK((state='LEASED')=(lease_token IS NOT NULL AND lease_owner IS NOT NULL AND lease_until IS NOT NULL))
);
CREATE UNIQUE INDEX companion_room_one_generator ON companion_room_turns(room_id) WHERE state IN ('PENDING','LEASED');
CREATE TABLE companion_room_messages (
 message_id uuid PRIMARY KEY, room_id uuid NOT NULL, account_id uuid NOT NULL,
 seq bigint NOT NULL CHECK(seq>0), domain text NOT NULL CHECK(domain='ROOM_SHARED'),
 speaker_character_id uuid, payload_json jsonb NOT NULL, UNIQUE(room_id,seq),
 FOREIGN KEY(room_id,account_id) REFERENCES companion_rooms(room_id,account_id),
 FOREIGN KEY(room_id,account_id,speaker_character_id) REFERENCES companion_room_members(room_id,account_id,character_id)
);
CREATE TABLE companion_room_actions (
 action_id uuid PRIMARY KEY, room_id uuid NOT NULL, account_id uuid NOT NULL,
 client_action_id text NOT NULL CHECK(length(client_action_id) BETWEEN 1 AND 128), payload_json jsonb NOT NULL,
 UNIQUE(room_id,client_action_id), FOREIGN KEY(room_id,account_id) REFERENCES companion_rooms(room_id,account_id)
);
ALTER TABLE companion_rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE companion_rooms FORCE ROW LEVEL SECURITY;
CREATE POLICY companion_rooms_scope ON companion_rooms FOR ALL TO qiyu_app USING(account_id=app.current_account_id()) WITH CHECK(account_id=app.current_account_id());
GRANT SELECT,INSERT,UPDATE,DELETE ON companion_rooms TO qiyu_app;
ALTER TABLE companion_room_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE companion_room_members FORCE ROW LEVEL SECURITY;
CREATE POLICY companion_room_members_scope ON companion_room_members FOR ALL TO qiyu_app USING(account_id=app.current_account_id()) WITH CHECK(account_id=app.current_account_id());
GRANT SELECT,INSERT,UPDATE,DELETE ON companion_room_members TO qiyu_app;
ALTER TABLE companion_room_turns ENABLE ROW LEVEL SECURITY;
ALTER TABLE companion_room_turns FORCE ROW LEVEL SECURITY;
CREATE POLICY companion_room_turns_scope ON companion_room_turns FOR ALL TO qiyu_app USING(account_id=app.current_account_id()) WITH CHECK(account_id=app.current_account_id());
GRANT SELECT,INSERT,UPDATE,DELETE ON companion_room_turns TO qiyu_app;
ALTER TABLE companion_room_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE companion_room_messages FORCE ROW LEVEL SECURITY;
CREATE POLICY companion_room_messages_scope ON companion_room_messages FOR ALL TO qiyu_app USING(account_id=app.current_account_id()) WITH CHECK(account_id=app.current_account_id());
GRANT SELECT,INSERT,UPDATE,DELETE ON companion_room_messages TO qiyu_app;
ALTER TABLE companion_room_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE companion_room_actions FORCE ROW LEVEL SECURITY;
CREATE POLICY companion_room_actions_scope ON companion_room_actions FOR ALL TO qiyu_app USING(account_id=app.current_account_id()) WITH CHECK(account_id=app.current_account_id());
GRANT SELECT,INSERT,UPDATE,DELETE ON companion_room_actions TO qiyu_app;
INSERT INTO schema_migrations(migration_id) VALUES('087_companion_rooms.sql');
COMMIT;
