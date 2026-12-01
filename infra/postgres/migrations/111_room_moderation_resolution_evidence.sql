BEGIN;
-- A separately authenticated verifier supplies evidence; application and cleanup
-- identities must never be allowed to assert a resolution.
CREATE TABLE companion_room_moderation_resolution_evidence (
 account_id uuid NOT NULL, room_id uuid NOT NULL, request_key text NOT NULL,
 resolution text NOT NULL CHECK (resolution IN ('PASS','REVIEW','BLOCK')),
 evidence_ref text NOT NULL CHECK (length(evidence_ref) BETWEEN 1 AND 500),
 verified_by text NOT NULL CHECK (length(verified_by) BETWEEN 1 AND 200),
 verified_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(account_id,room_id,request_key),
 FOREIGN KEY(account_id,room_id,request_key) REFERENCES companion_room_input_moderation(account_id,room_id,request_key)
);
ALTER TABLE companion_room_moderation_resolution_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE companion_room_moderation_resolution_evidence FORCE ROW LEVEL SECURITY;
REVOKE ALL ON companion_room_moderation_resolution_evidence FROM PUBLIC,qiyu_app;
INSERT INTO schema_migrations(migration_id) VALUES('111_room_moderation_resolution_evidence.sql');
COMMIT;
