BEGIN;
-- Manual review records do not resolve UNKNOWN or authorize deletion.
CREATE TABLE companion_room_moderation_unknown_review (
 review_id uuid PRIMARY KEY, account_id uuid NOT NULL, room_id uuid NOT NULL, request_key text NOT NULL,
 reviewer text NOT NULL CHECK(length(reviewer) BETWEEN 1 AND 200),
 reason text NOT NULL CHECK(reason IN ('NO_PROVIDER_RECEIPT','BILLING_UNRESOLVED','DISPUTE_OR_HOLD','OTHER')),
 reviewed_at timestamptz NOT NULL DEFAULT now(), next_review_at timestamptz NOT NULL,
 CHECK(next_review_at > reviewed_at),
 FOREIGN KEY(account_id,room_id,request_key) REFERENCES companion_room_input_moderation(account_id,room_id,request_key)
);
ALTER TABLE companion_room_moderation_unknown_review ENABLE ROW LEVEL SECURITY;
ALTER TABLE companion_room_moderation_unknown_review FORCE ROW LEVEL SECURITY;
REVOKE ALL ON companion_room_moderation_unknown_review FROM PUBLIC,qiyu_app;
INSERT INTO schema_migrations(migration_id) VALUES('110_room_moderation_unknown_review.sql');
COMMIT;
