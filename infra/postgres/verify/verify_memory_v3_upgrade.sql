-- Run only on a disposable qiyu_v3_upgrade_* database migrated through 071.
\set ON_ERROR_STOP on
DO $$
BEGIN
  IF current_database() !~ '^qiyu_v3_upgrade_[0-9a-f]+$' OR
     NOT EXISTS (SELECT FROM schema_migrations WHERE migration_id = '071_automatic_memory_v2.sql') OR
     to_regclass('memory_consolidation_jobs') IS NOT NULL OR EXISTS (SELECT FROM accounts) THEN
    RAISE EXCEPTION 'Expected a disposable empty V2 database at migration 071';
  END IF;
END $$;

INSERT INTO accounts (account_id, automatic_memory_enabled, automatic_memory_preference_source, automatic_memory_preference_version)
VALUES ('00000000-0000-0000-0000-000000000101', true, 'DEFAULT', 0),
       ('00000000-0000-0000-0000-000000000102', false, 'USER', 4);
INSERT INTO characters (account_id, character_id)
VALUES ('00000000-0000-0000-0000-000000000101', '00000000-0000-0000-0000-000000000201');
INSERT INTO conversations (account_id, character_id, conversation_id, retention_expires_at)
VALUES ('00000000-0000-0000-0000-000000000101', '00000000-0000-0000-0000-000000000201',
        '00000000-0000-0000-0000-000000000301', now() + interval '1 day');
INSERT INTO messages (conversation_id, message_id, actor, content_ciphertext, retention_expires_at)
VALUES ('00000000-0000-0000-0000-000000000301', '00000000-0000-0000-0000-000000000401', 'USER',
        convert_to('synthetic V2 source', 'UTF8'), now() + interval '1 day');
INSERT INTO relationship_assets (account_id, character_id, asset_id, type, value_json, display_text,
  state, activation_actor, automatic_source_message_id, automatic_policy_version)
VALUES ('00000000-0000-0000-0000-000000000101', '00000000-0000-0000-0000-000000000201',
        '00000000-0000-0000-0000-000000000501', 'PREFERENCE', '{"fact_key":"v2:interest:ceramics","fact_value":"ceramics"}',
        'synthetic V2 asset', 'ACTIVE', 'SYSTEM', '00000000-0000-0000-0000-000000000401', 'v2');
INSERT INTO automatic_memory_jobs (account_id, message_id, preference_version, revocation_epoch, mode)
VALUES ('00000000-0000-0000-0000-000000000101', '00000000-0000-0000-0000-000000000401', 0, 0, 'active');

\ir ../migrations/072_memory_v3_topic_dependencies.sql
\ir ../migrations/073_memory_v3_consolidation_queue.sql
\ir ../migrations/074_memory_v3_worker_controls.sql
\ir ../migrations/075_memory_v3_event_threads.sql
\ir ../migrations/076_memory_v3_revision_scheduling.sql
\ir ../migrations/077_memory_v3_event_effective_date.sql

BEGIN;
DO $$
DECLARE
  owner_id uuid := '00000000-0000-0000-0000-000000000101';
  source_id uuid := '00000000-0000-0000-0000-000000000401';
BEGIN
  IF NOT EXISTS (SELECT FROM accounts WHERE account_id = '00000000-0000-0000-0000-000000000102'
      AND NOT automatic_memory_enabled AND automatic_memory_preference_source = 'USER'
      AND automatic_memory_preference_version = 4) THEN
    RAISE EXCEPTION 'User opt-out changed';
  END IF;
  IF EXISTS (SELECT FROM memory_consolidation_jobs) OR EXISTS (SELECT FROM memory_topic_views)
      OR EXISTS (SELECT FROM memory_threads) THEN
    RAISE EXCEPTION 'Upgrade backfilled existing V2 data';
  END IF;
  PERFORM set_config('app.account_id', owner_id::text, true);
  SET LOCAL ROLE qiyu_app;
  IF NOT EXISTS (SELECT FROM relationship_assets WHERE account_id = owner_id AND state = 'ACTIVE'
      AND display_text = 'synthetic V2 asset' AND automatic_source_message_id = source_id AND automatic_policy_version = 'v2') THEN
    RAISE EXCEPTION 'V2 memory read or source changed';
  END IF;
  UPDATE automatic_memory_jobs SET state = 'COMPLETED' WHERE message_id = source_id AND state = 'PENDING';
  IF NOT FOUND THEN RAISE EXCEPTION 'V2 pending job could not finish'; END IF;
  PERFORM set_config('app.memory_v3_mode', 'off', true);
  UPDATE relationship_assets SET display_text = 'updated V2 asset' WHERE account_id = owner_id;
  IF NOT FOUND OR EXISTS (SELECT FROM memory_consolidation_jobs) THEN
    RAISE EXCEPTION 'V2-only write path changed';
  END IF;
  PERFORM set_config('app.account_id', '00000000-0000-0000-0000-000000000102', true);
  IF EXISTS (SELECT FROM relationship_assets WHERE account_id = owner_id)
      OR EXISTS (SELECT FROM automatic_memory_jobs WHERE account_id = owner_id) THEN
    RAISE EXCEPTION 'Upgrade weakened V2 RLS';
  END IF;
END $$;
ROLLBACK;

\ir verify_memory_v3_topic_dependencies.sql
\ir verify_memory_v3_consolidation_queue.sql
