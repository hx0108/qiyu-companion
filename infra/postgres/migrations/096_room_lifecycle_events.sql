BEGIN;
ALTER TABLE companion_room_events DROP CONSTRAINT companion_room_events_type_check;
ALTER TABLE companion_room_events ADD CONSTRAINT companion_room_events_type_check
 CHECK(type IN ('room.created','message.committed','room.stopped','accepted','speaker.selected','reply.committed','turn.cancelled','turn.failed','turn.completed'));
INSERT INTO schema_migrations(migration_id) VALUES('096_room_lifecycle_events.sql');
COMMIT;
