BEGIN;
ALTER TABLE companion_room_input_moderation DROP CONSTRAINT companion_room_input_moderation_state_check;
ALTER TABLE companion_room_input_moderation DROP CONSTRAINT companion_room_input_moderation_check;
ALTER TABLE companion_room_input_moderation ADD CONSTRAINT companion_room_input_moderation_state_check CHECK(state IN ('RESERVED','APPROVED','REJECTED','UNKNOWN','STALE'));
ALTER TABLE companion_room_input_moderation ADD CONSTRAINT companion_room_input_moderation_check CHECK(COALESCE((state='APPROVED' AND decision IN ('PASS','REVIEW')) OR (state='REJECTED' AND decision='BLOCK') OR (state='STALE' AND decision IN ('PASS','REVIEW','BLOCK')) OR (state IN ('RESERVED','UNKNOWN') AND decision IS NULL),false));
INSERT INTO schema_migrations(migration_id) VALUES('103_room_input_moderation_stale.sql');
COMMIT;
