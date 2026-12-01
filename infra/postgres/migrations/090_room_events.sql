BEGIN;
CREATE TABLE companion_room_events (
 event_id uuid PRIMARY KEY, account_id uuid NOT NULL, room_id uuid NOT NULL,
 event_seq bigint NOT NULL CHECK(event_seq>0), type text NOT NULL CHECK(type IN ('room.created','message.committed','room.stopped')),
 payload_json jsonb NOT NULL, created_at timestamptz NOT NULL,
 UNIQUE(room_id,event_seq), FOREIGN KEY(room_id,account_id) REFERENCES companion_rooms(room_id,account_id) ON DELETE CASCADE
);
ALTER TABLE companion_room_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE companion_room_events FORCE ROW LEVEL SECURITY;
CREATE POLICY companion_room_events_scope ON companion_room_events FOR ALL TO qiyu_app USING(account_id=app.current_account_id()) WITH CHECK(account_id=app.current_account_id());
GRANT SELECT,INSERT,DELETE ON companion_room_events TO qiyu_app;
INSERT INTO schema_migrations(migration_id) VALUES('090_room_events.sql');
COMMIT;
