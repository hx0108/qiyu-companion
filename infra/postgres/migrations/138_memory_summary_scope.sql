BEGIN;
GRANT SELECT (account_id, character_id, state, fact_conflict)
  ON relationship_assets TO qiyu_conversation_summary_worker;
INSERT INTO schema_migrations (migration_id) VALUES ('138_memory_summary_scope.sql');
COMMIT;
