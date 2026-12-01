BEGIN;
-- The dedicated summary worker validates the character before generation and commit.
GRANT SELECT ON characters TO qiyu_conversation_summary_worker;
INSERT INTO schema_migrations (migration_id) VALUES ('081_summary_worker_character_scope.sql');
COMMIT;
