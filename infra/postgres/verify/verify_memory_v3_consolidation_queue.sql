BEGIN;
DO $$
DECLARE
  owner_id uuid := app.uuid_v7();
  role_id uuid := app.uuid_v7();
  source_asset uuid := app.uuid_v7();
  active_lease uuid := app.uuid_v7();
BEGIN
  INSERT INTO accounts (account_id) VALUES (owner_id);
  INSERT INTO characters (character_id, account_id) VALUES (role_id, owner_id);
  PERFORM set_config('app.account_id', owner_id::text, true);
  SET LOCAL ROLE qiyu_app;
  INSERT INTO relationship_assets (asset_id, account_id, character_id, type, value_json, state, activation_actor)
    VALUES (source_asset, owner_id, role_id, 'PREFERENCE', '{}', 'ACTIVE', 'USER');
  IF EXISTS (SELECT 1 FROM memory_consolidation_jobs) THEN RAISE EXCEPTION 'Off mode enqueued work'; END IF;

  PERFORM set_config('app.memory_v3_mode', 'shadow', true);
  UPDATE relationship_assets SET display_text = 'first revision' WHERE asset_id = source_asset;
  IF NOT EXISTS (SELECT 1 FROM memory_consolidation_jobs WHERE input_generation = 1
    AND state = 'PENDING' AND due_at = first_dirty_at + interval '60 seconds') THEN
    RAISE EXCEPTION 'First revision did not schedule a debounced job';
  END IF;
  UPDATE memory_consolidation_jobs SET first_dirty_at = statement_timestamp() - interval '4 minutes 30 seconds';
  UPDATE relationship_assets SET display_text = 'second revision' WHERE asset_id = source_asset;
  IF NOT EXISTS (SELECT 1 FROM memory_consolidation_jobs WHERE input_generation = 2
    AND due_at = first_dirty_at + interval '5 minutes') THEN
    RAISE EXCEPTION 'Coalescing did not cap the wait';
  END IF;
  UPDATE memory_consolidation_jobs SET state = 'PROCESSING', attempts = 1, lease_id = active_lease,
    lease_expires_at = statement_timestamp() + interval '1 minute';
  UPDATE relationship_assets SET display_text = 'third revision' WHERE asset_id = source_asset;
  IF NOT EXISTS (SELECT 1 FROM memory_consolidation_jobs WHERE input_generation = 3
    AND state = 'PROCESSING' AND lease_id = active_lease AND attempts = 0) THEN
    RAISE EXCEPTION 'In-flight job was not fenced by generation while retaining its lease';
  END IF;
  UPDATE accounts SET automatic_memory_enabled = false WHERE account_id = owner_id;
  UPDATE relationship_assets SET display_text = 'fourth revision' WHERE asset_id = source_asset;
  IF NOT EXISTS (SELECT 1 FROM memory_consolidation_jobs WHERE input_generation = 3) THEN
    RAISE EXCEPTION 'Opt-out failed to stop scheduling';
  END IF;
  RESET ROLE;
END;
$$;
ROLLBACK;
