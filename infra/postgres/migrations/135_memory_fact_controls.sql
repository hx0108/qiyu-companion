BEGIN;

-- Control state is independent of the proposal lifetime. Never retain an
-- unconfirmed replacement value on the original asset.
ALTER TABLE public.relationship_assets ADD COLUMN fact_conflict text
  CHECK (fact_conflict IN ('OPEN', 'RESOLVED_OLD', 'RESOLVED_NEW'));
ALTER TABLE public.messages ADD COLUMN memory_refused boolean NOT NULL DEFAULT false;

-- Keep a freshly opened conflict compatible with an existing PATCH editor,
-- but invalidate that editor on explicit resolution. For same-kind triggers
-- PostgreSQL orders names alphabetically, so this runs after the content
-- version comparison from 044. A simultaneous text edit still advances once.
CREATE FUNCTION app.version_resolved_fact() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.version := OLD.version + 1;
  RETURN NEW;
END;
$$;
CREATE TRIGGER relationship_assets_touch_version_resolved
  BEFORE UPDATE OF fact_conflict ON public.relationship_assets
  FOR EACH ROW WHEN (OLD.state = 'ACTIVE' AND NEW.state = 'ACTIVE' AND
    OLD.fact_conflict = 'OPEN' AND NEW.fact_conflict IN ('RESOLVED_OLD', 'RESOLVED_NEW'))
  EXECUTE FUNCTION app.version_resolved_fact();

-- The content version trigger intentionally ignores administrative flags.
-- Invalidate derived topics even when the asset text has not changed.
CREATE TRIGGER memory_topics_fact_conflict_changed AFTER UPDATE OF fact_conflict ON public.relationship_assets
  FOR EACH ROW WHEN (OLD.fact_conflict IS DISTINCT FROM NEW.fact_conflict AND OLD.version = NEW.version)
  EXECUTE FUNCTION app.invalidate_memory_topics('ASSET', 'asset_id');

INSERT INTO public.schema_migrations (migration_id) VALUES ('135_memory_fact_controls.sql');
COMMIT;
