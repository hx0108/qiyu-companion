BEGIN;
-- Review records are distinct from user-controlled voice profile strings.
-- Deliberately no application grants or automatic approvals.
CREATE TABLE voice_preset_review_evidence (
 evidence_id uuid PRIMARY KEY DEFAULT app.uuid_v7(),
 provider text NOT NULL CHECK(provider = 'TENCENT'),
 voice_id text NOT NULL CHECK(voice_id ~ '^[A-Za-z0-9._:-]{1,128}$'),
 source_url text NOT NULL CHECK(source_url LIKE 'https://cloud.tencent.com/%'),
 evidence_sha256 text NOT NULL CHECK(evidence_sha256 ~ '^[a-f0-9]{64}$'),
 captured_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
 captured_by uuid NOT NULL REFERENCES reviewer_accounts(reviewer_id),
 state text NOT NULL DEFAULT 'PENDING' CHECK(state IN ('PENDING','APPROVED','REJECTED','REVOKED')),
 reviewed_by uuid REFERENCES reviewer_accounts(reviewer_id),
 reviewed_at timestamptz,
 CHECK ((state='PENDING' AND reviewed_by IS NULL AND reviewed_at IS NULL) OR (state<>'PENDING' AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL))
);
REVOKE ALL ON voice_preset_review_evidence FROM PUBLIC, qiyu_app;
INSERT INTO schema_migrations(migration_id) VALUES ('104_voice_preset_review_evidence.sql');
COMMIT;
