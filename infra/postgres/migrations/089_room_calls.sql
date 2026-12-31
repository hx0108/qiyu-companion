-- Extend the existing shared slot. The original ACTIVE/account unique index remains authoritative.
BEGIN;
ALTER TABLE call_sessions ADD COLUMN kind text NOT NULL DEFAULT 'SINGLE' CHECK(kind IN ('SINGLE','ROOM'));
ALTER TABLE call_sessions ADD COLUMN room_id uuid;
ALTER TABLE call_sessions ADD COLUMN room_payload_json jsonb;
ALTER TABLE call_sessions ADD COLUMN room_version bigint NOT NULL DEFAULT 1 CHECK(room_version > 0);
ALTER TABLE call_sessions ALTER COLUMN conversation_id DROP NOT NULL;
ALTER TABLE call_sessions ALTER COLUMN character_id DROP NOT NULL;
ALTER TABLE call_sessions ADD CONSTRAINT call_sessions_kind_scope CHECK (
 (kind='SINGLE' AND conversation_id IS NOT NULL AND character_id IS NOT NULL AND room_id IS NULL AND room_payload_json IS NULL)
 OR (kind='ROOM' AND conversation_id IS NULL AND character_id IS NULL AND room_id IS NOT NULL AND room_payload_json IS NOT NULL)
);
ALTER TABLE call_sessions ADD CONSTRAINT call_sessions_room_account_fk
 FOREIGN KEY(room_id,account_id) REFERENCES companion_rooms(room_id,account_id) ON DELETE CASCADE;
INSERT INTO schema_migrations(migration_id) VALUES('089_room_calls.sql');
COMMIT;
