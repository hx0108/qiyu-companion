BEGIN;
CREATE TABLE companion_room_input_moderation (
 account_id uuid NOT NULL REFERENCES accounts(account_id), room_id uuid NOT NULL,
 request_key text NOT NULL CHECK(length(request_key) BETWEEN 1 AND 128), request_hash text NOT NULL CHECK(request_hash ~ '^[0-9a-f]{64}$'),
 room_epoch bigint NOT NULL CHECK(room_epoch>0), revocation_epoch bigint NOT NULL CHECK(revocation_epoch>=0),
 state text NOT NULL CHECK(state IN ('RESERVED','APPROVED','REJECTED','UNKNOWN')),
 decision text CHECK(decision IN ('PASS','REVIEW','BLOCK')), provider_request_id text, policy_version text,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(account_id,room_id,request_key), FOREIGN KEY(room_id,account_id) REFERENCES companion_rooms(room_id,account_id),
 CHECK(COALESCE((state='APPROVED' AND decision IN ('PASS','REVIEW')) OR (state='REJECTED' AND decision='BLOCK') OR (state IN ('RESERVED','UNKNOWN') AND decision IS NULL),false))
);
ALTER TABLE companion_room_input_moderation ENABLE ROW LEVEL SECURITY;
ALTER TABLE companion_room_input_moderation FORCE ROW LEVEL SECURITY;
CREATE POLICY room_input_moderation_scope ON companion_room_input_moderation TO qiyu_app USING(account_id=app.current_account_id()) WITH CHECK(account_id=app.current_account_id());
GRANT SELECT,INSERT,UPDATE ON companion_room_input_moderation TO qiyu_app;
INSERT INTO schema_migrations(migration_id) VALUES('100_room_input_moderation.sql');
COMMIT;
