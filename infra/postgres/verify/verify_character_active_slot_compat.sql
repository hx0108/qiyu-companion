-- Run as migration owner in an isolated migrated database. Always rolls back.
BEGIN;
DO $$
DECLARE
  a uuid := app.uuid_v7();
  c uuid := app.uuid_v7();
  actual smallint;
BEGIN
  IF to_regclass('one_active_core_character_per_account_idx') IS NULL THEN
    RAISE EXCEPTION 'DB-A must retain single-character capacity';
  END IF;
  INSERT INTO accounts(account_id) VALUES(a);
  INSERT INTO characters(character_id, account_id) VALUES(c, a);
  SELECT active_slot INTO actual FROM characters WHERE character_id = c;
  IF actual IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'legacy insert slot'; END IF;
  BEGIN
    INSERT INTO characters(account_id, active_slot) VALUES(a, 2);
    RAISE EXCEPTION 'second active character unexpectedly accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  UPDATE characters SET status = 'ARCHIVED' WHERE character_id = c;
  SELECT active_slot INTO actual FROM characters WHERE character_id = c;
  IF actual IS NOT NULL THEN RAISE EXCEPTION 'archive must release slot'; END IF;
  UPDATE characters SET status = 'ACTIVE' WHERE character_id = c;
  SELECT active_slot INTO actual FROM characters WHERE character_id = c;
  IF actual IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'legacy restore slot'; END IF;
  BEGIN
    UPDATE characters SET active_slot = 4 WHERE character_id = c;
    RAISE EXCEPTION 'invalid slot unexpectedly accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE characters SET deleted_at = now() WHERE character_id = c;
  SELECT active_slot INTO actual FROM characters WHERE character_id = c;
  IF actual IS NOT NULL THEN RAISE EXCEPTION 'soft delete must release slot'; END IF;
  IF EXISTS (SELECT 1 FROM characters WHERE status = 'ACTIVE'
    AND deleted_at IS NULL AND active_slot IS NULL) THEN
    RAISE EXCEPTION 'active history not backfilled';
  END IF;
END;
$$;
ROLLBACK;
