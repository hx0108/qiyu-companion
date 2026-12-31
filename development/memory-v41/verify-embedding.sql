-- Fresh local PG16 migration test only. Keep the setup reusable in the
-- repository integration check, which also rolls back the outer transaction.
BEGIN;
DO $$
DECLARE a uuid; ch uuid; item uuid; ver bigint; j uuid; i integer;
BEGIN
  IF current_database() !~ '^qiyu_v41_[0-9a-f]{12}_test$' OR EXISTS (SELECT FROM public.accounts)
     OR current_setting('server_version_num')::int / 10000 <> 16
     OR NOT EXISTS (SELECT FROM public.schema_migrations WHERE migration_id='145_memory_v41.sql') THEN
    RAISE EXCEPTION 'disposable PG16 migration fixture required';
  END IF;
  FOR i IN 1..2 LOOP
    INSERT INTO accounts(automatic_memory_enabled,automatic_memory_preference_source,automatic_memory_preference_version)
      VALUES(true,'USER',1) RETURNING account_id INTO a;
    INSERT INTO characters(account_id,active_slot) VALUES(a,1) RETURNING character_id INTO ch;
    INSERT INTO relationship_assets(account_id,character_id,type,value_json,display_text,state,activation_actor,index_state)
      VALUES(a,ch,'PREFERENCE','{"text":"fixture"}','fixture-'||i,'ACTIVE','USER','PENDING')
      RETURNING asset_id,version INTO item,ver;
    INSERT INTO asset_embedding_jobs(account_id,character_id,asset_id,asset_version,state,next_attempt_at)
      VALUES(a,ch,item,ver,'PENDING',now()-(3-i)*interval '1 minute') RETURNING job_id INTO j;
    PERFORM set_config('fixture.a'||i,a::text,true),set_config('fixture.j'||i,j::text,true);
    IF i=1 THEN
      INSERT INTO memory_v41_scope(account_id,grant_version,categories,category_grants)
        VALUES(a,1,ARRAY['Q2'],'{"Q2":1}');
    END IF;
  END LOOP;
END $$;
-- end of shared fixture

SET LOCAL ROLE qiyu_asset_embedding_worker;
DO $$
DECLARE a uuid:=current_setting('fixture.a1')::uuid; b uuid:=current_setting('fixture.a2')::uuid;
        ja uuid:=current_setting('fixture.j1')::uuid; jb uuid:=current_setting('fixture.j2')::uuid;
BEGIN
  IF app.v41_legacy_embedding_allowed(ja,a) IS DISTINCT FROM false
     OR app.v41_legacy_embedding_allowed(jb,b) IS DISTINCT FROM true
     OR app.v41_legacy_embedding_allowed(jb,a) IS DISTINCT FROM false
     OR app.v41_legacy_embedding_allowed(ja,b) IS DISTINCT FROM false
     OR app.v41_legacy_embedding_allowed(gen_random_uuid(),b) IS DISTINCT FROM false
     OR has_function_privilege('qiyu_app','app.v41_legacy_embedding_allowed(uuid,uuid)','EXECUTE')
     OR has_function_privilege('qiyu_conversation_summary_worker','app.v41_legacy_embedding_allowed(uuid,uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'invalid embedding role or job isolation';
  END IF;
  BEGIN
    PERFORM account_id FROM public.memory_v41_scope;
    RAISE EXCEPTION 'embedding role can enumerate scopes';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;

-- Withdrawing the last category must not let a dormant legacy job resume.
UPDATE memory_v41_scope SET grant_version=2, categories='{}', category_grants='{}', revision=1, lock_version=2
  WHERE account_id=current_setting('fixture.a1')::uuid;
SET LOCAL ROLE qiyu_asset_embedding_worker;
DO $$
DECLARE claimed uuid;
BEGIN
  WITH candidate AS (
    SELECT job_id FROM asset_embedding_jobs WHERE state='PENDING' AND next_attempt_at<=now()
      AND exhausted_at IS NULL AND app.v41_legacy_embedding_allowed(job_id,account_id)
    ORDER BY next_attempt_at,created_at FOR UPDATE SKIP LOCKED LIMIT 1
  ) UPDATE asset_embedding_jobs j SET state='PROCESSING',attempt_count=1,lease_expires_at=now()+interval '1 minute'
    FROM candidate WHERE j.job_id=candidate.job_id RETURNING j.job_id INTO claimed;
  IF claimed IS DISTINCT FROM current_setting('fixture.j2')::uuid THEN
    RAISE EXCEPTION 'guarded queue head starved or displaced the eligible job';
  END IF;
END $$;
RESET ROLE;

INSERT INTO memory_v41_scope(account_id) VALUES(current_setting('fixture.a2')::uuid);
SET LOCAL ROLE qiyu_asset_embedding_worker;
DO $$
BEGIN
  IF app.v41_legacy_embedding_allowed(current_setting('fixture.j2')::uuid,
      current_setting('fixture.a2')::uuid) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'in-flight embedding remained eligible after scope entry';
  END IF;
END $$;
RESET ROLE;
ROLLBACK;
