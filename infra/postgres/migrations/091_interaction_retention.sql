BEGIN;
-- Historical room rows did not record creation time. Fail closed rather than
-- invent a new retention window for undated raw text.
UPDATE companion_room_messages m SET payload_json=m.payload_json || jsonb_build_object(
 'created_at',COALESCE(m.payload_json->>'created_at',to_char(now() - make_interval(days=>CASE WHEN a.retention_policy_id='RETENTION_90D' THEN 90 ELSE 30 END),'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
 'retention_expires_at',COALESCE(m.payload_json->>'retention_expires_at',CASE WHEN m.payload_json->>'created_at' IS NULL THEN to_char(now(),'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') ELSE to_char((m.payload_json->>'created_at')::timestamptz + make_interval(days=>CASE WHEN a.retention_policy_id='RETENTION_90D' THEN 90 ELSE 30 END),'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END))
 FROM accounts a WHERE a.account_id=m.account_id;
UPDATE companion_activities c SET payload_json=c.payload_json || jsonb_build_object('retention_expires_at',
 to_char(COALESCE((c.payload_json->>'created_at')::timestamptz,c.created_at) + make_interval(days=>CASE WHEN a.retention_policy_id='RETENTION_90D' THEN 90 ELSE 30 END),'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
 FROM accounts a WHERE a.account_id=c.account_id AND c.payload_json->>'retention_expires_at' IS NULL;
CREATE INDEX companion_room_message_retention ON companion_room_messages(account_id,(payload_json->>'retention_expires_at'));
CREATE INDEX companion_activity_retention ON companion_activities(account_id,(payload_json->>'retention_expires_at'));
INSERT INTO schema_migrations(migration_id) VALUES('091_interaction_retention.sql');
COMMIT;
