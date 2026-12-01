BEGIN;
ALTER TABLE public.companion_feature_access DROP CONSTRAINT companion_feature_access_feature_check;
ALTER TABLE public.companion_feature_access ADD CONSTRAINT companion_feature_access_feature_check
  CHECK (feature IN ('text','voice','room_voice','private_reading'));

CREATE FUNCTION app.email_private_reading_voice(target_id uuid)
RETURNS TABLE(voice_id text, evidence_id uuid)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT e.voice_id, e.evidence_id FROM public.characters c
  JOIN public.email_login_identities i ON i.account_id=c.account_id
  JOIN public.voice_preset_review_evidence e ON e.voice_id=(ARRAY['402000','402001','402002'])[c.active_slot]
  WHERE c.account_id=app.current_account_id() AND c.character_id=target_id
    AND c.status='ACTIVE' AND c.deleted_at IS NULL AND e.state='APPROVED'
    AND e.provider='TENCENT' AND e.evidence_sha256='156a1e07fb637cb860482e9612a77b8ad21240d6171d6f1a596bd417a893067d'
    AND EXISTS (SELECT 1 FROM public.ops_audit_events a WHERE a.action='PRIVATE_REPLY_PRESET_REVIEWED'
      AND a.resource_type='VOICE_PRESET_REVIEW' AND a.resource_id=e.evidence_id::text
      AND a.actor_id=e.reviewed_by::text AND a.after_json->>'fingerprint'=e.evidence_sha256
      AND a.after_json->>'state'='APPROVED')
  LIMIT 1 FOR SHARE OF c,e
$$;
REVOKE ALL ON FUNCTION app.email_private_reading_voice(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.email_private_reading_voice(uuid) TO qiyu_app;
INSERT INTO public.schema_migrations(migration_id) VALUES ('133_private_reply_reading.sql');
COMMIT;
