-- User-confirmed contract spelling. Apply with room writers/workers stopped;
-- restart with ROOM_REAL-compatible code. Never restore the old spelling by
-- rewriting the historical 087 migration or by dropping existing room data.
BEGIN;

-- Transform only structured domain fields, including cached action replies and
-- heard commits. User text containing the old spelling must remain unchanged.
CREATE FUNCTION pg_temp.qiyu_room_real(value jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE result jsonb;
BEGIN
 IF jsonb_typeof(value)='object' THEN
  SELECT COALESCE(jsonb_object_agg(key,
   CASE WHEN key='domain' AND item='"ROOM_SHARED"'::jsonb THEN '"ROOM_REAL"'::jsonb
        ELSE pg_temp.qiyu_room_real(item) END),'{}'::jsonb)
  INTO result FROM jsonb_each(value) AS fields(key,item);
  RETURN result;
 ELSIF jsonb_typeof(value)='array' THEN
  SELECT COALESCE(jsonb_agg(pg_temp.qiyu_room_real(item) ORDER BY ordinal),'[]'::jsonb)
  INTO result FROM jsonb_array_elements(value) WITH ORDINALITY AS items(item,ordinal);
  RETURN result;
 END IF;
 RETURN value;
END $$;

ALTER TABLE companion_rooms DROP CONSTRAINT companion_rooms_domain_check;
ALTER TABLE companion_room_messages DROP CONSTRAINT companion_room_messages_domain_check;
ALTER TABLE companion_rooms ALTER COLUMN domain SET DEFAULT 'ROOM_REAL';
UPDATE companion_rooms SET domain='ROOM_REAL',payload_json=jsonb_set(pg_temp.qiyu_room_real(payload_json),'{domain}','"ROOM_REAL"'::jsonb,true);
UPDATE companion_room_messages SET domain='ROOM_REAL',payload_json=jsonb_set(pg_temp.qiyu_room_real(payload_json),'{domain}','"ROOM_REAL"'::jsonb,true);
UPDATE companion_room_turns SET payload_json=pg_temp.qiyu_room_real(payload_json);
UPDATE companion_room_actions SET payload_json=pg_temp.qiyu_room_real(payload_json);
UPDATE call_sessions SET room_payload_json=pg_temp.qiyu_room_real(room_payload_json) WHERE kind='ROOM';
UPDATE idempotency_keys SET response_body=pg_temp.qiyu_room_real(response_body)
 WHERE request_path LIKE '/api/v1/rooms/%' OR request_path='/api/v1/rooms'
    OR request_path LIKE '/api/v1/room-calls/%' OR request_path LIKE '/internal/room-calls/%'
    OR request_path LIKE '/api/v1/calls/%/played';
ALTER TABLE companion_rooms ADD CONSTRAINT companion_rooms_domain_check
 CHECK(domain='ROOM_REAL' AND (payload_json->>'domain') IS NOT DISTINCT FROM 'ROOM_REAL');
ALTER TABLE companion_room_messages ADD CONSTRAINT companion_room_messages_domain_check
 CHECK(domain='ROOM_REAL' AND (payload_json->>'domain') IS NOT DISTINCT FROM 'ROOM_REAL');
INSERT INTO schema_migrations(migration_id) VALUES('093_room_real_domain.sql');
COMMIT;
