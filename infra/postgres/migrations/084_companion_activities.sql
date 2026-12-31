-- M2 activity records are separate from private conversations and memory input.
BEGIN;
CREATE TABLE companion_activities (
  activity_id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts(account_id),
  character_id uuid NOT NULL,
  type text NOT NULL CHECK (type IN ('CHOICE','CLUES','CHAIN','STORY')),
  domain text NOT NULL CHECK ((type='STORY' AND domain='FICTION') OR (type<>'STORY' AND domain='ACTIVITY')),
  state text NOT NULL CHECK (state IN ('READY','ACTIVE','PAUSED','COMPLETED','CANCELLED','EXPIRED','INVALIDATED')),
  version bigint NOT NULL CHECK (version > 0),
  payload_json jsonb NOT NULL CHECK (jsonb_typeof(payload_json)='object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(activity_id,account_id),
  UNIQUE(activity_id,account_id,character_id,domain),
  FOREIGN KEY(character_id,account_id) REFERENCES characters(character_id,account_id)
);
CREATE UNIQUE INDEX companion_activities_one_open ON companion_activities(account_id,character_id)
  WHERE state IN ('READY','ACTIVE','PAUSED');
CREATE INDEX companion_activities_account_character ON companion_activities(account_id,character_id,updated_at DESC);
CREATE TABLE companion_activity_actions (
  action_id uuid PRIMARY KEY,
  activity_id uuid NOT NULL,
  account_id uuid NOT NULL REFERENCES accounts(account_id),
  client_action_id text NOT NULL CHECK (length(client_action_id) BETWEEN 1 AND 128),
  payload_json jsonb NOT NULL CHECK (jsonb_typeof(payload_json)='object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  UNIQUE(activity_id,client_action_id),
  FOREIGN KEY(activity_id,account_id) REFERENCES companion_activities(activity_id,account_id)
);
CREATE TABLE companion_activity_messages (
  message_id uuid PRIMARY KEY,
  activity_id uuid NOT NULL,
  account_id uuid NOT NULL REFERENCES accounts(account_id),
  character_id uuid NOT NULL,
  domain text NOT NULL CHECK(domain IN ('ACTIVITY','FICTION')),
  seq integer NOT NULL CHECK(seq>0),
  actor text NOT NULL CHECK(actor IN ('USER','CHARACTER','SYSTEM')),
  payload_json jsonb NOT NULL CHECK(jsonb_typeof(payload_json)='object'),
  retention_expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  UNIQUE(activity_id,seq),
  FOREIGN KEY(activity_id,account_id,character_id,domain) REFERENCES companion_activities(activity_id,account_id,character_id,domain),
  FOREIGN KEY(activity_id,account_id) REFERENCES companion_activities(activity_id,account_id),
  FOREIGN KEY(character_id,account_id) REFERENCES characters(character_id,account_id)
);
ALTER TABLE companion_activities ENABLE ROW LEVEL SECURITY;
ALTER TABLE companion_activities FORCE ROW LEVEL SECURITY;
CREATE POLICY companion_activities_scope ON companion_activities FOR ALL TO qiyu_app
 USING(account_id=app.current_account_id()) WITH CHECK(account_id=app.current_account_id());
ALTER TABLE companion_activity_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE companion_activity_actions FORCE ROW LEVEL SECURITY;
CREATE POLICY companion_activity_actions_scope ON companion_activity_actions FOR ALL TO qiyu_app
 USING(account_id=app.current_account_id()) WITH CHECK(account_id=app.current_account_id());
ALTER TABLE companion_activity_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE companion_activity_messages FORCE ROW LEVEL SECURITY;
CREATE POLICY companion_activity_messages_scope ON companion_activity_messages FOR ALL TO qiyu_app
 USING(account_id=app.current_account_id()) WITH CHECK(account_id=app.current_account_id());
GRANT SELECT,INSERT,UPDATE,DELETE ON companion_activities,companion_activity_actions,companion_activity_messages TO qiyu_app;
INSERT INTO schema_migrations(migration_id) VALUES('084_companion_activities.sql');
COMMIT;
