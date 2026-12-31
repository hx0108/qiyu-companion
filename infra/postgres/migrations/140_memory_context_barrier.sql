BEGIN;
-- A source change must be visible to every API process after commit. Keep
-- the fence separate from accounts so a background publisher never needs
-- to update the user profile. NOTIFY is a hint, the row is authoritative.
CREATE TABLE public.memory_context_versions (
  account_id uuid PRIMARY KEY REFERENCES public.accounts ON DELETE CASCADE,
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0)
);
ALTER TABLE public.memory_context_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.memory_context_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY memory_revision_read ON public.memory_context_versions
  FOR SELECT TO qiyu_app USING (account_id = app.current_account_id());
GRANT SELECT ON public.memory_context_versions TO qiyu_app;

CREATE FUNCTION app.invalidate_memory_context() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE owner_id uuid;
BEGIN
  IF TG_TABLE_SCHEMA <> 'public' THEN RAISE EXCEPTION 'invalid memory source'; END IF;
  IF TG_TABLE_NAME = 'messages' THEN
    SELECT account_id INTO owner_id FROM public.conversations WHERE conversation_id = OLD.conversation_id;
  ELSE
    owner_id := OLD.account_id;
  END IF;
  IF owner_id IS NOT NULL AND EXISTS (SELECT FROM public.accounts WHERE account_id=owner_id) THEN
    INSERT INTO public.memory_context_versions(account_id) VALUES (owner_id)
      ON CONFLICT (account_id) DO UPDATE SET revision=public.memory_context_versions.revision+1;
    PERFORM pg_notify('qiyu_memory_changed', owner_id::text);
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION app.invalidate_memory_context() FROM PUBLIC;
CREATE TRIGGER memory_fence_asset AFTER UPDATE ON relationship_assets FOR EACH ROW
  WHEN ((OLD.version,OLD.state,OLD.fact_conflict,OLD.deleted_at,OLD.valid_until) IS DISTINCT FROM
        (NEW.version,NEW.state,NEW.fact_conflict,NEW.deleted_at,NEW.valid_until))
  EXECUTE FUNCTION app.invalidate_memory_context();
CREATE TRIGGER memory_fence_message AFTER UPDATE ON messages FOR EACH ROW
  WHEN ((OLD.deleted_at,OLD.memory_revoked_at,OLD.memory_refused,OLD.retention_expires_at,OLD.content_ciphertext) IS DISTINCT FROM
        (NEW.deleted_at,NEW.memory_revoked_at,NEW.memory_refused,NEW.retention_expires_at,NEW.content_ciphertext))
  EXECUTE FUNCTION app.invalidate_memory_context();
CREATE TRIGGER memory_fence_event AFTER UPDATE ON life_events FOR EACH ROW
  WHEN ((OLD.version,OLD.domain,OLD.deleted_at,OLD.status) IS DISTINCT FROM
        (NEW.version,NEW.domain,NEW.deleted_at,NEW.status)) EXECUTE FUNCTION app.invalidate_memory_context();
CREATE TRIGGER memory_fence_summary AFTER UPDATE ON conversation_summaries FOR EACH ROW
  WHEN ((OLD.state,OLD.retention_expires_at,OLD.source_checksum) IS DISTINCT FROM
        (NEW.state,NEW.retention_expires_at,NEW.source_checksum)) EXECUTE FUNCTION app.invalidate_memory_context();
CREATE TRIGGER memory_fence_share AFTER UPDATE ON companion_share_grants FOR EACH ROW
  WHEN (OLD.state IS DISTINCT FROM NEW.state OR OLD.version <> NEW.version) EXECUTE FUNCTION app.invalidate_memory_context();
CREATE TRIGGER memory_fence_account AFTER UPDATE ON accounts FOR EACH ROW
  WHEN (OLD.revocation_epoch <> NEW.revocation_epoch) EXECUTE FUNCTION app.invalidate_memory_context();
DO $$
DECLARE source text;
BEGIN
  FOREACH source IN ARRAY ARRAY['messages','relationship_assets','conversation_summaries','life_events','companion_share_grants']
  LOOP
    EXECUTE format('CREATE TRIGGER memory_fence_removed AFTER DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION app.invalidate_memory_context()',source);
  END LOOP;
END $$;
INSERT INTO schema_migrations(migration_id) VALUES ('140_memory_context_barrier.sql');
COMMIT;
