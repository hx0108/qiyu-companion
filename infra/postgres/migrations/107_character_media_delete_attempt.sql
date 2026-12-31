BEGIN;
CREATE TABLE character_media_delete_attempt (
 attempt_id uuid PRIMARY KEY,
 account_id uuid NOT NULL,
 object_identity text NOT NULL,
 object_version text NOT NULL,
 state text NOT NULL CHECK (state IN ('PENDING','DISPATCHED','NEEDS_RECONCILIATION','COMPLETED')),
 receipt text,
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE (account_id, object_identity, object_version),
 CHECK (state <> 'COMPLETED' OR (receipt IS NOT NULL AND length(receipt) > 0))
);
REVOKE ALL ON character_media_delete_attempt FROM PUBLIC, qiyu_app;
INSERT INTO schema_migrations(migration_id) VALUES ('107_character_media_delete_attempt.sql');
COMMIT;
