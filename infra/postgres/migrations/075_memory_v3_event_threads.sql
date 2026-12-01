BEGIN;

CREATE TABLE memory_threads (
  thread_id uuid PRIMARY KEY DEFAULT app.uuid_v7(),
  account_id uuid NOT NULL,
  character_id uuid NOT NULL,
  anchor_digest text NOT NULL CHECK (anchor_digest ~ '^[0-9a-f]{64}$'),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (account_id, character_id, anchor_digest),
  UNIQUE (thread_id, account_id, character_id),
  FOREIGN KEY (character_id, account_id) REFERENCES characters(character_id, account_id) ON DELETE CASCADE
);

CREATE TABLE memory_thread_entries (
  thread_id uuid NOT NULL,
  account_id uuid NOT NULL,
  character_id uuid NOT NULL,
  asset_id uuid NOT NULL,
  asset_version bigint NOT NULL CHECK (asset_version > 0),
  message_id uuid NOT NULL REFERENCES messages(message_id) ON DELETE CASCADE,
  message_version bigint NOT NULL CHECK (message_version > 0),
  stage text NOT NULL CHECK (stage IN ('PLANNED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED')),
  recorded_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (thread_id, asset_id),
  UNIQUE (account_id, character_id, asset_id),
  FOREIGN KEY (thread_id, account_id, character_id) REFERENCES memory_threads(thread_id, account_id, character_id) ON DELETE CASCADE,
  FOREIGN KEY (asset_id, account_id, character_id) REFERENCES relationship_assets(asset_id, account_id, character_id) ON DELETE CASCADE
);
CREATE INDEX memory_thread_entries_message_idx ON memory_thread_entries (message_id);

ALTER TABLE memory_threads ENABLE ROW LEVEL SECURITY;
ALTER TABLE memory_threads FORCE ROW LEVEL SECURITY;
CREATE POLICY memory_threads_scope ON memory_threads FOR ALL TO qiyu_app
  USING (account_id = app.current_account_id()) WITH CHECK (account_id = app.current_account_id());
ALTER TABLE memory_thread_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE memory_thread_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY memory_thread_entries_scope ON memory_thread_entries FOR ALL TO qiyu_app
  USING (account_id = app.current_account_id()) WITH CHECK (account_id = app.current_account_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON memory_threads, memory_thread_entries TO qiyu_app;

CREATE VIEW recallable_memory_thread_entries WITH (security_invoker = true) AS
SELECT e.*, s.display_text, m.created_at AS expressed_at
FROM memory_thread_entries e JOIN memory_threads t USING (thread_id, account_id, character_id)
JOIN accounts a USING (account_id)
JOIN characters c USING (account_id, character_id)
JOIN relationship_assets s ON s.asset_id = e.asset_id AND s.account_id = e.account_id
  AND s.character_id = e.character_id AND s.version = e.asset_version
JOIN messages m ON m.message_id = e.message_id AND m.version = e.message_version
  AND s.automatic_source_message_id = m.message_id
JOIN conversations cv ON cv.conversation_id = m.conversation_id AND cv.account_id = e.account_id AND cv.character_id = e.character_id
WHERE a.account_status = 'OPEN' AND a.deleted_at IS NULL AND c.status = 'ACTIVE' AND c.deleted_at IS NULL
  AND s.state = 'ACTIVE' AND s.deleted_at IS NULL AND s.valid_from <= statement_timestamp()
  AND (s.valid_until IS NULL OR s.valid_until > statement_timestamp())
  AND m.actor = 'USER' AND m.safety_level = 'R0' AND m.deleted_at IS NULL AND m.retention_expires_at > statement_timestamp()
  AND cv.status <> 'DELETED' AND cv.deleted_at IS NULL AND cv.retention_expires_at > statement_timestamp();
GRANT SELECT ON recallable_memory_thread_entries TO qiyu_app;

INSERT INTO schema_migrations (migration_id) VALUES ('075_memory_v3_event_threads.sql');
COMMIT;
