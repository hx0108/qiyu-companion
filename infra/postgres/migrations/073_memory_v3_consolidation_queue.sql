BEGIN;

CREATE TABLE memory_consolidation_jobs (
  account_id uuid NOT NULL,
  character_id uuid NOT NULL,
  input_generation bigint NOT NULL DEFAULT 1 CHECK (input_generation > 0),
  policy_version text NOT NULL DEFAULT 'v3.1',
  state text NOT NULL DEFAULT 'PENDING' CHECK (state IN ('PENDING', 'PROCESSING', 'COMPLETED', 'CANCELLED', 'FAILED')),
  first_dirty_at timestamptz NOT NULL,
  due_at timestamptz NOT NULL,
  lease_id uuid,
  lease_expires_at timestamptz,
  attempts smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 2),
  result_code text,
  PRIMARY KEY (account_id, character_id),
  FOREIGN KEY (character_id, account_id) REFERENCES characters(character_id, account_id) ON DELETE CASCADE,
  CHECK ((state = 'PROCESSING' AND lease_id IS NOT NULL AND lease_expires_at IS NOT NULL)
    OR (state <> 'PROCESSING' AND lease_id IS NULL AND lease_expires_at IS NULL))
);

CREATE INDEX memory_consolidation_pending_idx ON memory_consolidation_jobs (due_at, account_id, character_id)
  WHERE state = 'PENDING';
CREATE INDEX memory_consolidation_leases_idx ON memory_consolidation_jobs (lease_expires_at, account_id, character_id)
  WHERE state = 'PROCESSING';

ALTER TABLE memory_consolidation_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE memory_consolidation_jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY memory_consolidation_jobs_scope ON memory_consolidation_jobs FOR ALL TO qiyu_app
  USING (account_id = app.current_account_id()) WITH CHECK (account_id = app.current_account_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON memory_consolidation_jobs TO qiyu_app;

CREATE FUNCTION app.schedule_memory_consolidation() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  owner_id uuid;
  role_id uuid;
  changed_at timestamptz := statement_timestamp();
BEGIN
  IF COALESCE(current_setting('app.memory_v3_mode', true), '') NOT IN ('shadow', 'active') THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'DELETE' THEN
    owner_id := OLD.account_id;
    role_id := OLD.character_id;
  ELSE
    owner_id := NEW.account_id;
    role_id := NEW.character_id;
  END IF;

  INSERT INTO memory_consolidation_jobs AS job (account_id, character_id, first_dirty_at, due_at)
    SELECT a.account_id, c.character_id, changed_at, changed_at + interval '60 seconds'
    FROM accounts a JOIN characters c USING (account_id)
    WHERE a.account_id = owner_id AND c.character_id = role_id
      AND a.account_status = 'OPEN' AND a.deleted_at IS NULL AND a.automatic_memory_enabled
      AND c.status = 'ACTIVE' AND c.deleted_at IS NULL
  ON CONFLICT (account_id, character_id) DO UPDATE SET
    input_generation = job.input_generation + 1,
    first_dirty_at = CASE WHEN job.state = 'PENDING' OR (job.state = 'PROCESSING' AND job.attempts = 0)
      THEN job.first_dirty_at ELSE EXCLUDED.first_dirty_at END,
    due_at = CASE WHEN job.state = 'PENDING' OR (job.state = 'PROCESSING' AND job.attempts = 0)
      THEN LEAST(EXCLUDED.due_at, job.first_dirty_at + interval '5 minutes')
      ELSE EXCLUDED.due_at END,
    state = CASE WHEN job.state = 'PROCESSING' THEN 'PROCESSING' ELSE 'PENDING' END,
    attempts = 0,
    result_code = NULL;
  RETURN NULL;
END;
$$;

CREATE TRIGGER memory_consolidation_asset_added AFTER INSERT ON relationship_assets
  FOR EACH ROW WHEN (NEW.state = 'ACTIVE') EXECUTE FUNCTION app.schedule_memory_consolidation();
CREATE TRIGGER memory_consolidation_asset_changed AFTER UPDATE ON relationship_assets
  FOR EACH ROW WHEN (OLD.version IS DISTINCT FROM NEW.version AND (OLD.state = 'ACTIVE' OR NEW.state = 'ACTIVE'))
  EXECUTE FUNCTION app.schedule_memory_consolidation();
CREATE TRIGGER memory_consolidation_asset_deleted AFTER DELETE ON relationship_assets
  FOR EACH ROW WHEN (OLD.state = 'ACTIVE') EXECUTE FUNCTION app.schedule_memory_consolidation();

CREATE TRIGGER memory_consolidation_event_added AFTER INSERT ON life_events
  FOR EACH ROW EXECUTE FUNCTION app.schedule_memory_consolidation();
CREATE TRIGGER memory_consolidation_event_changed AFTER UPDATE ON life_events
  FOR EACH ROW WHEN (OLD.version IS DISTINCT FROM NEW.version OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at)
  EXECUTE FUNCTION app.schedule_memory_consolidation();
CREATE TRIGGER memory_consolidation_event_deleted AFTER DELETE ON life_events
  FOR EACH ROW EXECUTE FUNCTION app.schedule_memory_consolidation();

INSERT INTO schema_migrations (migration_id) VALUES ('073_memory_v3_consolidation_queue.sql');
COMMIT;
