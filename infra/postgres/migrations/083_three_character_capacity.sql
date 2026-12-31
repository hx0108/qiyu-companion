-- DB-B: deploy compatible API/Workers with new-character entry disabled first.
-- Once multiple active characters exist, rollback only to a multi-character-compatible app.
BEGIN;
CREATE OR REPLACE FUNCTION app.character_active_slot_compat() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'ACTIVE' AND NEW.deleted_at IS NULL THEN
    PERFORM account_id FROM accounts WHERE account_id = NEW.account_id FOR UPDATE;
    IF NEW.active_slot IS NULL THEN
      SELECT slot INTO NEW.active_slot FROM generate_series(1,3) slot
      WHERE NOT EXISTS (SELECT 1 FROM characters c WHERE c.account_id = NEW.account_id
        AND c.active_slot = slot AND c.character_id <> NEW.character_id)
      ORDER BY slot LIMIT 1;
      IF NEW.active_slot IS NULL THEN
        RAISE EXCEPTION 'CHARACTER_CAPACITY_REACHED' USING ERRCODE = 'P0001';
      END IF;
    END IF;
  ELSE
    NEW.active_slot := NULL;
  END IF;
  RETURN NEW;
END;
$$;
DROP INDEX one_active_core_character_per_account_idx;
INSERT INTO schema_migrations(migration_id) VALUES ('083_three_character_capacity.sql');
COMMIT;
