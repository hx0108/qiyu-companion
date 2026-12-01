BEGIN;

-- DB-A only: retain the existing one-active-character index. DB-B must
-- replace this compatibility trigger before enabling multi-character writes.
ALTER TABLE characters ADD COLUMN active_slot smallint;

CREATE FUNCTION app.character_active_slot_compat() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'ACTIVE' AND NEW.deleted_at IS NULL THEN
    NEW.active_slot := COALESCE(NEW.active_slot, 1);
  ELSE
    NEW.active_slot := NULL;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER character_active_slot_compat
BEFORE INSERT OR UPDATE ON characters
FOR EACH ROW EXECUTE FUNCTION app.character_active_slot_compat();

UPDATE characters SET active_slot = 1
WHERE status = 'ACTIVE' AND deleted_at IS NULL;

ALTER TABLE characters ADD CONSTRAINT characters_active_slot_check CHECK (
  (status = 'ACTIVE' AND deleted_at IS NULL
    AND active_slot IS NOT NULL AND active_slot BETWEEN 1 AND 3)
  OR ((status <> 'ACTIVE' OR deleted_at IS NOT NULL) AND active_slot IS NULL)
);
CREATE UNIQUE INDEX characters_account_active_slot_idx
  ON characters(account_id, active_slot) WHERE active_slot IS NOT NULL;

INSERT INTO schema_migrations (migration_id) VALUES ('080_character_active_slot_compat.sql');
COMMIT;
