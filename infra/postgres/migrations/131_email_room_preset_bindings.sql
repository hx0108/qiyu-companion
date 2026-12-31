BEGIN;

-- Project the signed email-room scope into individual character bindings.
-- The public API cannot issue a review, write a binding or invoke the provisioner.
CREATE FUNCTION app.sync_email_room_character_voice(owner_id uuid, target_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  approved public.voice_preset_review_evidence%ROWTYPE;
  scope_hash constant text := '6180bea1a477048f407abb2713870ac67d43d9c78b991b5e1a1a3f6fb94788f8';
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtext('email-room-preset-review'));
  SELECT e.* INTO approved FROM public.characters c
  JOIN public.email_login_identities i ON i.account_id=c.account_id
  JOIN public.voice_preset_review_evidence e ON e.voice_id=(ARRAY['402000','402001','402002'])[c.active_slot]
  WHERE c.account_id=owner_id AND c.character_id=target_id AND c.status='ACTIVE' AND c.deleted_at IS NULL
    AND e.state='APPROVED' AND e.provider='TENCENT' AND e.evidence_sha256=scope_hash
    AND EXISTS (SELECT 1 FROM public.ops_audit_events a WHERE a.action='ROOM_PRESET_REVIEWED'
      AND a.resource_id=e.evidence_id::text AND a.resource_type='VOICE_PRESET_REVIEW'
      AND a.actor_id=e.reviewed_by::text AND a.after_json->>'fingerprint'=scope_hash AND a.after_json->>'state'='APPROVED')
  FOR SHARE OF e;
  IF NOT FOUND THEN RETURN; END IF;

  INSERT INTO public.character_voice_bindings AS b(account_id,character_id,voice_id,authorization_version,
      authorization_record_id,rights_review_id,state)
    VALUES(owner_id,target_id,approved.voice_id,1,'email-room-preset:'||approved.evidence_id,approved.evidence_id::text,'APPROVED')
    ON CONFLICT(account_id,character_id) DO UPDATE SET
      voice_id=excluded.voice_id, authorization_version=b.authorization_version+1,
      authorization_record_id=excluded.authorization_record_id,rights_review_id=excluded.rights_review_id
    WHERE b.state='APPROVED' AND b.authorization_record_id='email-room-preset:'||b.rights_review_id
      AND b.rights_review_id<>excluded.rights_review_id;
END $$;
REVOKE ALL ON FUNCTION app.sync_email_room_character_voice(uuid,uuid) FROM PUBLIC;

CREATE FUNCTION app.sync_email_room_character_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_OP='UPDATE' AND NEW.status='DELETED' AND NEW.deleted_at IS NOT NULL THEN
    DELETE FROM public.character_voice_bindings WHERE account_id=NEW.account_id AND character_id=NEW.character_id
      AND authorization_record_id='email-room-preset:'||rights_review_id;
    RETURN NEW;
  END IF;
  IF TG_OP='INSERT' OR OLD.active_slot IS DISTINCT FROM NEW.active_slot OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at THEN
    PERFORM app.sync_email_room_character_voice(NEW.account_id,NEW.character_id);
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.sync_email_room_character_trigger() FROM PUBLIC;
CREATE TRIGGER sync_email_room_character AFTER INSERT OR UPDATE OF active_slot,status,deleted_at ON public.characters
  FOR EACH ROW WHEN (NEW.active_slot IS NOT NULL OR NEW.status='DELETED') EXECUTE FUNCTION app.sync_email_room_character_trigger();

CREATE FUNCTION app.sync_email_room_identity_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM app.sync_email_room_character_voice(c.account_id,c.character_id)
    FROM public.characters c WHERE c.account_id=NEW.account_id AND c.active_slot IS NOT NULL;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.sync_email_room_identity_trigger() FROM PUBLIC;
CREATE TRIGGER sync_email_room_identity AFTER INSERT ON public.email_login_identities
  FOR EACH ROW EXECUTE FUNCTION app.sync_email_room_identity_trigger();

CREATE FUNCTION app.sync_email_room_review_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM app.sync_email_room_character_voice(c.account_id,c.character_id)
    FROM public.characters c JOIN public.email_login_identities i ON i.account_id=c.account_id
    WHERE c.active_slot=array_position(ARRAY['402000','402001','402002'],NEW.after_json->>'voice_id');
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.sync_email_room_review_trigger() FROM PUBLIC;
CREATE TRIGGER sync_email_room_review AFTER INSERT ON public.ops_audit_events FOR EACH ROW
  WHEN (NEW.action='ROOM_PRESET_REVIEWED' AND NEW.after_json->>'state'='APPROVED')
  EXECUTE FUNCTION app.sync_email_room_review_trigger();

CREATE FUNCTION app.revoke_email_room_preset_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  UPDATE public.character_voice_bindings SET state='REVOKED',revoked_at=clock_timestamp(),
    authorization_version=authorization_version+1
    WHERE rights_review_id=OLD.evidence_id::text AND authorization_record_id='email-room-preset:'||OLD.evidence_id
      AND state='APPROVED';
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION app.revoke_email_room_preset_trigger() FROM PUBLIC;
CREATE TRIGGER revoke_email_room_preset AFTER UPDATE ON public.voice_preset_review_evidence FOR EACH ROW
  WHEN (OLD.state='APPROVED' AND NEW IS DISTINCT FROM OLD)
  EXECUTE FUNCTION app.revoke_email_room_preset_trigger();
CREATE TRIGGER delete_email_room_preset AFTER DELETE ON public.voice_preset_review_evidence FOR EACH ROW
  WHEN (OLD.state='APPROVED') EXECUTE FUNCTION app.revoke_email_room_preset_trigger();

SELECT app.sync_email_room_character_voice(c.account_id,c.character_id) FROM public.characters c
  JOIN public.email_login_identities i ON i.account_id=c.account_id WHERE c.active_slot IS NOT NULL;
INSERT INTO public.schema_migrations(migration_id) VALUES ('131_email_room_preset_bindings.sql');
COMMIT;
