BEGIN;

CREATE TABLE memory_topic_views (
  topic_id uuid PRIMARY KEY DEFAULT app.uuid_v7(),
  account_id uuid NOT NULL,
  character_id uuid NOT NULL,
  topic_key text NOT NULL CHECK (char_length(topic_key) BETWEEN 1 AND 80),
  summary text CHECK (char_length(summary) BETWEEN 1 AND 4000),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  policy_version text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (account_id, character_id, topic_key),
  UNIQUE (topic_id, account_id, character_id),
  FOREIGN KEY (character_id, account_id) REFERENCES characters(character_id, account_id) ON DELETE CASCADE
);

CREATE TABLE memory_derivations (
  topic_id uuid NOT NULL,
  account_id uuid NOT NULL,
  character_id uuid NOT NULL,
  source_kind text NOT NULL CHECK (source_kind IN ('MESSAGE', 'ASSET', 'EVENT')),
  source_id uuid NOT NULL,
  source_version bigint NOT NULL CHECK (source_version > 0),
  PRIMARY KEY (topic_id, source_kind, source_id),
  FOREIGN KEY (topic_id, account_id, character_id)
    REFERENCES memory_topic_views(topic_id, account_id, character_id) ON DELETE CASCADE
);
CREATE INDEX memory_derivations_source_idx ON memory_derivations (source_kind, source_id);

ALTER TABLE memory_topic_views ENABLE ROW LEVEL SECURITY;
ALTER TABLE memory_topic_views FORCE ROW LEVEL SECURITY;
CREATE POLICY memory_topic_views_scope ON memory_topic_views FOR ALL TO qiyu_app
  USING (account_id = app.current_account_id()) WITH CHECK (account_id = app.current_account_id());
ALTER TABLE memory_derivations ENABLE ROW LEVEL SECURITY;
ALTER TABLE memory_derivations FORCE ROW LEVEL SECURITY;
CREATE POLICY memory_derivations_scope ON memory_derivations FOR ALL TO qiyu_app
  USING (account_id = app.current_account_id()) WITH CHECK (account_id = app.current_account_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON memory_topic_views, memory_derivations TO qiyu_app;

-- The read boundary checks current evidence as well as the persisted invalidation.
-- Expiry can happen without a write, and the model may finish after a source changed.
CREATE VIEW recallable_memory_topics WITH (security_invoker = true) AS
SELECT topic.*
FROM memory_topic_views topic
JOIN characters c USING (character_id, account_id)
JOIN accounts a USING (account_id)
WHERE topic.summary IS NOT NULL AND c.deleted_at IS NULL AND c.status = 'ACTIVE'
  AND a.account_status = 'OPEN'
  AND EXISTS (SELECT 1 FROM memory_derivations d WHERE d.topic_id = topic.topic_id)
  AND NOT EXISTS (
    SELECT 1 FROM memory_derivations d WHERE d.topic_id = topic.topic_id AND NOT (
      (d.source_kind = 'MESSAGE' AND EXISTS (
        SELECT 1 FROM messages m JOIN conversations cv USING (conversation_id)
        WHERE m.message_id = d.source_id AND m.version = d.source_version
          AND cv.account_id = d.account_id AND cv.character_id = d.character_id
          AND m.actor = 'USER' AND m.safety_level = 'R0' AND m.deleted_at IS NULL
          AND cv.deleted_at IS NULL AND cv.status <> 'DELETED'
          AND m.retention_expires_at > statement_timestamp()
          AND cv.retention_expires_at > statement_timestamp()
      )) OR (d.source_kind = 'ASSET' AND EXISTS (
        SELECT 1 FROM relationship_assets s WHERE s.asset_id = d.source_id
          AND s.account_id = d.account_id AND s.character_id = d.character_id AND s.version = d.source_version
          AND s.state = 'ACTIVE' AND s.deleted_at IS NULL AND s.valid_from <= statement_timestamp()
          AND (s.valid_until IS NULL OR s.valid_until > statement_timestamp())
      )) OR (d.source_kind = 'EVENT' AND EXISTS (
        SELECT 1 FROM life_events e JOIN relationship_assets s ON s.asset_id = e.current_asset_id
          AND s.account_id = e.account_id AND s.character_id = e.character_id AND s.version = e.asset_version
        WHERE e.event_id = d.source_id AND e.account_id = d.account_id AND e.character_id = d.character_id
          AND e.version = d.source_version AND e.deleted_at IS NULL
          AND s.state = 'ACTIVE' AND s.deleted_at IS NULL AND s.valid_from <= statement_timestamp()
          AND (s.valid_until IS NULL OR s.valid_until > statement_timestamp())
      ))
    )
  );
GRANT SELECT ON recallable_memory_topics TO qiyu_app;

CREATE FUNCTION app.invalidate_memory_topics() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  source_key uuid := (to_jsonb(OLD)->>TG_ARGV[1])::uuid;
BEGIN
  UPDATE memory_topic_views t SET summary = NULL, version = t.version + 1, updated_at = CURRENT_TIMESTAMP
  WHERE t.summary IS NOT NULL AND EXISTS (
    SELECT 1 FROM memory_derivations d WHERE d.topic_id = t.topic_id
      AND d.source_kind = TG_ARGV[0] AND d.source_id = source_key
  );
  RETURN NULL;
END;
$$;

CREATE TRIGGER memory_topics_message_changed AFTER UPDATE ON messages
  FOR EACH ROW WHEN (OLD.version IS DISTINCT FROM NEW.version OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at)
  EXECUTE FUNCTION app.invalidate_memory_topics('MESSAGE', 'message_id');
CREATE TRIGGER memory_topics_message_deleted AFTER DELETE ON messages
  FOR EACH ROW EXECUTE FUNCTION app.invalidate_memory_topics('MESSAGE', 'message_id');
CREATE TRIGGER memory_topics_asset_changed AFTER UPDATE ON relationship_assets
  FOR EACH ROW WHEN (OLD.version IS DISTINCT FROM NEW.version)
  EXECUTE FUNCTION app.invalidate_memory_topics('ASSET', 'asset_id');
CREATE TRIGGER memory_topics_asset_deleted AFTER DELETE ON relationship_assets
  FOR EACH ROW EXECUTE FUNCTION app.invalidate_memory_topics('ASSET', 'asset_id');
CREATE TRIGGER memory_topics_event_changed AFTER UPDATE ON life_events
  FOR EACH ROW WHEN (OLD.version IS DISTINCT FROM NEW.version OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at)
  EXECUTE FUNCTION app.invalidate_memory_topics('EVENT', 'event_id');
CREATE TRIGGER memory_topics_event_deleted AFTER DELETE ON life_events
  FOR EACH ROW EXECUTE FUNCTION app.invalidate_memory_topics('EVENT', 'event_id');

INSERT INTO schema_migrations (migration_id) VALUES ('072_memory_v3_topic_dependencies.sql');
COMMIT;
