BEGIN;
CREATE TABLE companion_room_summaries (
 summary_id uuid PRIMARY KEY, account_id uuid NOT NULL REFERENCES accounts(account_id), room_id uuid NOT NULL,
 state text NOT NULL CHECK(state IN ('RUNNING','ACTIVE','FAILED','INVALIDATED')), version bigint NOT NULL,
 payload_json jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(room_id,account_id) REFERENCES companion_rooms(room_id,account_id) ON DELETE CASCADE
);
CREATE INDEX companion_room_summaries_scope ON companion_room_summaries(account_id,room_id,created_at DESC);
CREATE UNIQUE INDEX companion_room_summaries_running ON companion_room_summaries(account_id,room_id) WHERE state='RUNNING';
CREATE UNIQUE INDEX companion_room_summaries_request ON companion_room_summaries(account_id,room_id,(payload_json->>'request_id')) WHERE payload_json->>'request_id' IS NOT NULL;
ALTER TABLE companion_room_summaries ENABLE ROW LEVEL SECURITY;
ALTER TABLE companion_room_summaries FORCE ROW LEVEL SECURITY;
CREATE POLICY companion_room_summaries_scope ON companion_room_summaries FOR ALL TO qiyu_app USING(account_id=app.current_account_id()) WITH CHECK(account_id=app.current_account_id());
GRANT SELECT,INSERT,UPDATE,DELETE ON companion_room_summaries TO qiyu_app;
INSERT INTO schema_migrations(migration_id) VALUES('097_room_summaries.sql');
COMMIT;

