BEGIN;
CREATE TABLE memory_turn_dispatches (
  account_id uuid NOT NULL REFERENCES accounts ON DELETE CASCADE,
  operation_hash text NOT NULL CHECK (operation_hash ~ '^[0-9a-f]{64}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  usage_date date NOT NULL,
  reserved_tokens integer NOT NULL CHECK (reserved_tokens > 0),
  state text NOT NULL DEFAULT 'DISPATCHED' CHECK (state IN ('DISPATCHED','SETTLED','UNKNOWN')),
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz,
  PRIMARY KEY(account_id,operation_hash),
  CHECK ((state='DISPATCHED') = (finished_at IS NULL))
);
ALTER TABLE memory_turn_dispatches ENABLE ROW LEVEL SECURITY;
ALTER TABLE memory_turn_dispatches FORCE ROW LEVEL SECURITY;
CREATE POLICY memory_dispatch_owner ON memory_turn_dispatches TO qiyu_app
  USING (account_id=app.current_account_id()) WITH CHECK (account_id=app.current_account_id());
GRANT SELECT, INSERT, UPDATE(state,finished_at) ON memory_turn_dispatches TO qiyu_app;
CREATE INDEX memory_dispatch_unsettled ON memory_turn_dispatches(started_at) WHERE state <> 'SETTLED';
INSERT INTO schema_migrations(migration_id) VALUES('141_memory_turn_dispatch.sql');
COMMIT;
