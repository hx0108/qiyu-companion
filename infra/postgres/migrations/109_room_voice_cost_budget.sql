BEGIN;
CREATE TABLE room_voice_cost_reservations (
 request_id uuid PRIMARY KEY,
 account_id uuid NOT NULL,
 kind text NOT NULL CHECK (kind IN ('ASR','LLM','TTS','REVIEW')),
 reserved_fen integer NOT NULL CHECK (reserved_fen > 0),
 state text NOT NULL CHECK (state IN ('RESERVED','RELEASED','UNVERIFIED','CONFIRMED')),
 actual_fen integer CHECK (actual_fen IS NULL OR (actual_fen >= 0 AND actual_fen <= reserved_fen)),
 CHECK ((state = 'CONFIRMED') = (actual_fen IS NOT NULL)),
 created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON room_voice_cost_reservations FROM PUBLIC, qiyu_app;
INSERT INTO schema_migrations(migration_id) VALUES ('109_room_voice_cost_budget.sql');
COMMIT;
