BEGIN;

-- Existing tasks have never been claimed by a V3 worker. Treat them as shadow
-- until a new active fact change explicitly enqueues the next generation.
ALTER TABLE memory_consolidation_jobs ADD COLUMN mode text NOT NULL DEFAULT 'shadow'
  CHECK (mode IN ('shadow', 'active'));
ALTER TABLE memory_consolidation_jobs ADD COLUMN input_tokens integer CHECK (input_tokens >= 0);
ALTER TABLE memory_consolidation_jobs ADD COLUMN output_tokens integer CHECK (output_tokens >= 0);

CREATE TABLE memory_consolidation_budget (
  account_id uuid PRIMARY KEY REFERENCES accounts(account_id) ON DELETE CASCADE,
  utc_day date NOT NULL,
  reserved smallint NOT NULL CHECK (reserved BETWEEN 1 AND 20)
);
ALTER TABLE memory_consolidation_budget ENABLE ROW LEVEL SECURITY;
ALTER TABLE memory_consolidation_budget FORCE ROW LEVEL SECURITY;
CREATE POLICY memory_consolidation_budget_scope ON memory_consolidation_budget FOR ALL TO qiyu_app
  USING (account_id = app.current_account_id()) WITH CHECK (account_id = app.current_account_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON memory_consolidation_budget TO qiyu_app;

CREATE FUNCTION app.set_memory_consolidation_mode() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  configured_mode text := current_setting('app.memory_v3_mode', true);
BEGIN
  IF configured_mode IN ('active', 'shadow') THEN
    NEW.mode := configured_mode;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER memory_consolidation_record_mode BEFORE INSERT OR UPDATE OF input_generation ON memory_consolidation_jobs
  FOR EACH ROW EXECUTE FUNCTION app.set_memory_consolidation_mode();

INSERT INTO schema_migrations (migration_id) VALUES ('074_memory_v3_worker_controls.sql');
COMMIT;
