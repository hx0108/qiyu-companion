-- run-pg.cjs calls this in the fresh PG16 database before cloning. The
-- fixture, role changes, jobs, notifications and all rows are rolled back.
BEGIN;
DO $$
BEGIN
  IF current_database() !~ '^qiyu_v41_[0-9a-f]{12}_test$' OR EXISTS (SELECT FROM public.accounts)
     OR current_setting('server_version_num')::int / 10000 <> 16
     OR NOT EXISTS (SELECT FROM public.schema_migrations WHERE migration_id='145_memory_v41.sql') THEN
    RAISE EXCEPTION 'disposable PG16 migration fixture required';
  END IF;
END $$;

DO $$
DECLARE
  a uuid; ch uuid; c uuid; m uuid; ans uuid; j uuid; i integer;
BEGIN
  FOR i IN 1..2 LOOP
    INSERT INTO accounts(automatic_memory_enabled,automatic_memory_preference_source,automatic_memory_preference_version)
      VALUES(true,'USER',1) RETURNING account_id INTO a;
    INSERT INTO characters(account_id,active_slot) VALUES(a,1) RETURNING character_id INTO ch;
    INSERT INTO conversations(account_id,character_id,retention_expires_at)
      VALUES(a,ch,now()+interval '1 day') RETURNING conversation_id INTO c;
    INSERT INTO messages(conversation_id,actor,content_ciphertext,retention_expires_at)
      VALUES(c,'USER',convert_to('fixture','UTF8'),now()+interval '1 day') RETURNING message_id INTO m;
    INSERT INTO messages(conversation_id,actor,content_ciphertext,retention_expires_at)
      VALUES(c,'ASSISTANT',convert_to('fixture','UTF8'),now()+interval '1 day') RETURNING message_id INTO ans;
    INSERT INTO conversation_summary_jobs(account_id,conversation_id,source_to_id,captured_revocation_epoch,state)
      VALUES(a,c,ans,0,'PENDING') RETURNING job_id INTO j;
    PERFORM set_config('fixture.a'||i,a::text,true),set_config('fixture.j'||i,j::text,true);
    IF i=1 THEN
      INSERT INTO memory_v41_scope(account_id,grant_version,categories,category_grants)
        VALUES(a,1,ARRAY['Q2'],'{"Q2":1}');
      PERFORM set_config('fixture.role',ch::text,true),set_config('fixture.conversation',c::text,true),
        set_config('fixture.answer',ans::text,true),set_config('app.account_id',a::text,true);
    END IF;
  END LOOP;
END $$;

SET LOCAL ROLE qiyu_conversation_summary_worker;
DO $$
DECLARE a uuid:=current_setting('fixture.a1')::uuid; b uuid:=current_setting('fixture.a2')::uuid;
        ja uuid:=current_setting('fixture.j1')::uuid; jb uuid:=current_setting('fixture.j2')::uuid;
BEGIN
  IF app.v41_legacy_summary_allowed(ja,a) IS DISTINCT FROM false
     OR app.v41_legacy_summary_allowed(jb,b) IS DISTINCT FROM true
     OR app.v41_legacy_summary_allowed(ja,b) IS DISTINCT FROM false
     OR app.v41_legacy_summary_allowed(jb,a) IS DISTINCT FROM false
     OR app.v41_legacy_summary_allowed(gen_random_uuid(),b) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'invalid legacy summary job isolation';
  END IF;
  BEGIN
    PERFORM account_id FROM public.memory_v41_scope;
    RAISE EXCEPTION 'summary role can enumerate scopes';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;

SET LOCAL ROLE qiyu_app;
DO $$
DECLARE a uuid:=app.current_account_id(); ch uuid:=current_setting('fixture.role')::uuid;
        c uuid:=current_setting('fixture.conversation')::uuid; ans uuid:=current_setting('fixture.answer')::uuid;
        m uuid; v bigint; item uuid;
BEGIN
  IF has_function_privilege('app.v41_legacy_summary_allowed(uuid,uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'app role could probe foreign jobs';
  END IF;
  INSERT INTO message_feedback(feedback_id,account_id,conversation_id,message_id,type,severity)
    VALUES(gen_random_uuid(),a,c,ans,'PRAISE','LOW'),(gen_random_uuid(),a,c,ans,'MEMORY_ERROR','HIGH');
  BEGIN
    INSERT INTO message_feedback(feedback_id,account_id,conversation_id,message_id,type,severity)
      VALUES(gen_random_uuid(),a,c,ans,'HELPFUL','LOW');
    RAISE EXCEPTION 'presentation signal accepted as feedback type';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  IF EXISTS(SELECT FROM memory_v41_evidence) OR EXISTS(SELECT FROM relationship_assets)
    OR EXISTS(SELECT FROM characters WHERE character_id=ch AND version<>1) THEN
    RAISE EXCEPTION 'feedback mutated memory or personality';
  END IF;

  INSERT INTO relationship_assets(account_id,character_id,type,value_json,display_text,state,activation_actor,automatic_policy_version)
    VALUES(a,ch,'PREFERENCE','{"fact_key":"communication.response_style","fact_value":"concise"}','fixture','ACTIVE','SYSTEM',NULL),
          (a,ch,'PREFERENCE','{"fact_key":"user.preference.drink:tea","fact_value":"like"}','fixture','ACTIVE','SYSTEM','v2'),
          (a,ch,'PREFERENCE','{"text":"retained"}','fixture','ACTIVE','USER',NULL);
  BEGIN
    INSERT INTO relationship_assets(account_id,character_id,type,value_json,display_text,state,activation_actor,automatic_policy_version)
      VALUES(a,ch,'PREFERENCE','{"fact_key":"other","fact_value":"unknown"}','fixture','ACTIVE','SYSTEM','v2');
    RAISE EXCEPTION 'legacy predicate weakened';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  m:=gen_random_uuid();
  INSERT INTO messages(message_id,conversation_id,actor,content_ciphertext,retention_expires_at,memory_turn)
    VALUES(m,c,'USER',convert_to('fixture','UTF8'),now()+interval '1 day',
      jsonb_build_object('completed',true,'source_id',m,'automatic_version',1,
        'v41',jsonb_build_object('grant',1,'writable',true,'character_id',ch)))
    RETURNING version INTO v;
  INSERT INTO relationship_assets(account_id,character_id,type,value_json,display_text,state,activation_actor,
    automatic_policy_version,automatic_source_message_id,valid_until)
    VALUES(a,ch,'PREFERENCE','{"fact_key":"user.preference.drink:coffee","fact_value":"like","semantic_domain":"REAL_LIFE"}',
      'fixture','ACTIVE','SYSTEM','v4.1',m,now()+interval '1 hour') RETURNING asset_id INTO item;
  BEGIN
    INSERT INTO memory_v41_evidence(account_id,character_id,id,payload) VALUES(a,ch,item,
      jsonb_build_object('character_id',ch,'category','Q2','version',1,'sources',
        jsonb_build_array(jsonb_build_object('id',m,'actor','USER','version',(v+1)::text))));
    RAISE EXCEPTION 'stale source version accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  INSERT INTO memory_v41_evidence(account_id,character_id,id,payload) VALUES(a,ch,item,
    jsonb_build_object('character_id',ch,'category','Q2','version',1,'sources',
      jsonb_build_array(jsonb_build_object('id',m,'actor','USER','version',v::text))));
  SET CONSTRAINTS v41_activation IMMEDIATE;
  BEGIN
    UPDATE relationship_assets SET automatic_policy_version='v2' WHERE asset_id=item;
    RAISE EXCEPTION 'v4.1 relabelled as legacy';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE memory_v41_evidence SET payload=payload||'{"category":"Q1"}' WHERE id=item;
    RAISE EXCEPTION 'evidence category switched';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- The character eraser retains a tombstone for existing foreign keys.
  UPDATE relationship_assets SET display_text='',value_json='{}'::jsonb,state='DELETED',deleted_at=now()
    WHERE account_id=a AND character_id=ch;
  IF NOT EXISTS(SELECT FROM relationship_assets WHERE asset_id=item AND state='DELETED' AND value_json='{}'::jsonb) THEN
    RAISE EXCEPTION 'character tombstone blocked';
  END IF;
END $$;
ROLLBACK;
