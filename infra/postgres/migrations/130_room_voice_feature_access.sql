BEGIN;
ALTER TABLE public.companion_feature_access DROP CONSTRAINT companion_feature_access_feature_check;
ALTER TABLE public.companion_feature_access ADD CONSTRAINT companion_feature_access_feature_check
  CHECK (feature IN ('text','voice','room_voice'));
INSERT INTO public.schema_migrations(migration_id) VALUES ('130_room_voice_feature_access.sql');
COMMIT;
