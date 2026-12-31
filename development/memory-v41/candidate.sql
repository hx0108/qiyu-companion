-- Guard only. run-pg.cjs applies the exact numbered migrations used by
-- deployments. No second version of the activation predicate lives here.
DO $$
BEGIN
  IF current_database() !~ '^qiyu_v41_[0-9a-f]{12}_test$' OR EXISTS (SELECT FROM public.accounts)
     OR current_setting('server_version_num')::int / 10000 <> 16
     OR NOT EXISTS (SELECT FROM public.schema_migrations WHERE migration_id='145_memory_v41.sql')
     OR to_regclass('public.memory_v41_scope') IS NULL
     OR to_regprocedure('app.v41_legacy_summary_allowed(uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'Empty disposable 145 PG16 fixture required';
  END IF;
END $$;
