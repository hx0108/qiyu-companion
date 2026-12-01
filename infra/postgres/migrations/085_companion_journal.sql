BEGIN;
CREATE TABLE companion_journal_entries (
 entry_id uuid PRIMARY KEY,
 account_id uuid NOT NULL REFERENCES accounts(account_id),
 character_id uuid NOT NULL,
 domain text NOT NULL CHECK(domain IN ('PRIVATE_REAL','FICTION')),
 state text NOT NULL CHECK(state IN ('DRAFT','SAVED','NEEDS_REVIEW','DELETED')),
 version bigint NOT NULL CHECK(version>0),
 payload_json jsonb NOT NULL CHECK(jsonb_typeof(payload_json)='object'),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(entry_id,account_id,character_id),
 FOREIGN KEY(character_id,account_id) REFERENCES characters(character_id,account_id)
);
CREATE INDEX companion_journal_entries_page ON companion_journal_entries(account_id,created_at DESC,entry_id DESC);
CREATE TABLE companion_journal_sources (
 journal_source_id text PRIMARY KEY,
 entry_id uuid NOT NULL,
 paragraph_id uuid NOT NULL,
 account_id uuid NOT NULL,
 character_id uuid NOT NULL,
 source_type text NOT NULL CHECK(source_type IN ('MESSAGE','RELATIONSHIP_ASSET','LIFE_EVENT','ACTIVITY_MESSAGE')),
 source_id uuid NOT NULL,
 source_version bigint NOT NULL CHECK(source_version>0),
 revocation_epoch bigint NOT NULL DEFAULT 0 CHECK(revocation_epoch>=0),
 UNIQUE(entry_id,paragraph_id,source_type,source_id),
 FOREIGN KEY(entry_id,account_id,character_id) REFERENCES companion_journal_entries(entry_id,account_id,character_id) ON DELETE CASCADE
);
CREATE INDEX companion_journal_sources_reverse ON companion_journal_sources(account_id,source_type,source_id);
ALTER TABLE companion_journal_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE companion_journal_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY companion_journal_entries_scope ON companion_journal_entries FOR ALL TO qiyu_app
 USING(account_id=app.current_account_id()) WITH CHECK(account_id=app.current_account_id());
ALTER TABLE companion_journal_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE companion_journal_sources FORCE ROW LEVEL SECURITY;
CREATE POLICY companion_journal_sources_scope ON companion_journal_sources FOR ALL TO qiyu_app
 USING(account_id=app.current_account_id()) WITH CHECK(account_id=app.current_account_id());
GRANT SELECT,INSERT,UPDATE,DELETE ON companion_journal_entries,companion_journal_sources TO qiyu_app;
INSERT INTO schema_migrations(migration_id) VALUES('085_companion_journal.sql');
COMMIT;
