BEGIN;
-- Clearance is written only by a separately provisioned reviewer; absence is
-- never evidence that a record has no hold. No application grants are made.
CREATE TABLE companion_room_moderation_retention_clearance (
 account_id uuid NOT NULL, room_id uuid NOT NULL, request_key text NOT NULL,
 state text NOT NULL CHECK (state IN ('HELD', 'CLEARED')),
 reviewed_at timestamptz NOT NULL DEFAULT now(),
 reviewer text NOT NULL CHECK (length(reviewer) BETWEEN 1 AND 200),
 PRIMARY KEY (account_id, room_id, request_key),
 FOREIGN KEY (account_id, room_id, request_key)
   REFERENCES companion_room_input_moderation(account_id, room_id, request_key)
);
ALTER TABLE companion_room_moderation_retention_clearance ENABLE ROW LEVEL SECURITY;
ALTER TABLE companion_room_moderation_retention_clearance FORCE ROW LEVEL SECURITY;
INSERT INTO schema_migrations(migration_id) VALUES('105_room_moderation_retention_clearance.sql');
COMMIT;
