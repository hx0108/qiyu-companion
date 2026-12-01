BEGIN;
ALTER TABLE companion_room_input_moderation ADD COLUMN client_action_id text
 CHECK(client_action_id IS NULL OR length(client_action_id) BETWEEN 1 AND 128);
CREATE UNIQUE INDEX companion_room_input_moderation_action_unique
 ON companion_room_input_moderation(account_id,room_id,client_action_id)
 WHERE client_action_id IS NOT NULL;
INSERT INTO schema_migrations(migration_id) VALUES('101_room_input_moderation_action.sql');
COMMIT;
