BEGIN;

-- Keep ephemeral role sessions separate from characters, conversations, messages,
-- official quotas, account memory and the subscription trial event stream.
-- The id of each typed Map is account-local. No FK from an accepted character
-- or its first history items points back at an expiring draft.
DO $ddl$
DECLARE relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY[
    'role_drafts','role_match_results','role_proposals','role_rehearsals',
    'role_rehearsal_turns','role_operations','role_commits','character_presentation',
    'conversation_intro_items','role_adjustments','role_creation_usage',
    'role_creation_consent','role_creation_events'
  ] LOOP
    EXECUTE format($table$
      CREATE TABLE public.%I (
        account_id uuid NOT NULL REFERENCES public.accounts(account_id) ON DELETE CASCADE,
        id text NOT NULL CHECK (length(id) BETWEEN 1 AND 256),
        payload jsonb NOT NULL CHECK (
          jsonb_typeof(payload)='object' AND payload ?& ARRAY['id','account_id'] AND
          (payload->>'id') IS NOT DISTINCT FROM id AND
          (payload->>'account_id') IS NOT DISTINCT FROM account_id::text
        ),
        expires_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
        updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
        PRIMARY KEY (account_id,id)
      )
    $table$, relation);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', relation);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', relation);
    EXECUTE format('CREATE POLICY account_scope ON public.%I FOR ALL TO qiyu_app
                    USING (account_id=app.current_account_id())
                    WITH CHECK (account_id=app.current_account_id())', relation);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC', relation);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO qiyu_app', relation);
    IF relation = ANY(ARRAY['role_drafts','role_match_results','role_proposals','role_rehearsals',
                             'conversation_intro_items','role_adjustments']) THEN
      EXECUTE format('ALTER TABLE public.%I ALTER COLUMN expires_at SET NOT NULL', relation);
    END IF;
    EXECUTE format('CREATE INDEX ON public.%I (expires_at,account_id) WHERE expires_at IS NOT NULL', relation);
  END LOOP;
END $ddl$;

ALTER TABLE role_drafts
  ADD COLUMN rev integer GENERATED ALWAYS AS ((payload->>'rev')::integer) STORED NOT NULL CHECK (rev > 0),
  ADD COLUMN status text GENERATED ALWAYS AS (payload->>'status') STORED;
CREATE INDEX role_drafts_recent ON role_drafts (account_id,status,updated_at DESC);

ALTER TABLE role_rehearsals
  ADD COLUMN draft_id text GENERATED ALWAYS AS (payload->>'draft_id') STORED NOT NULL,
  ADD COLUMN state text GENERATED ALWAYS AS (COALESCE(payload->>'state',payload->>'status')) STORED NOT NULL,
  ADD FOREIGN KEY (account_id,draft_id) REFERENCES role_drafts(account_id,id) ON DELETE CASCADE;
CREATE UNIQUE INDEX role_one_open_rehearsal ON role_rehearsals (account_id,draft_id) WHERE state='OPEN';

ALTER TABLE role_rehearsal_turns
  ADD COLUMN rehearsal_id text GENERATED ALWAYS AS (payload->>'rehearsal_id') STORED NOT NULL,
  ADD COLUMN seq integer GENERATED ALWAYS AS ((payload->>'seq')::integer) STORED NOT NULL CHECK (seq >= 0),
  ADD COLUMN operation_id text GENERATED ALWAYS AS (payload->>'operation_id') STORED,
  ADD FOREIGN KEY (account_id,rehearsal_id) REFERENCES role_rehearsals(account_id,id) ON DELETE CASCADE,
  ADD UNIQUE (account_id,rehearsal_id,seq),
  ADD UNIQUE (account_id,operation_id);

-- Each operation id is already derived from the account, method, canonical
-- path and idempotency key. Persist only digests and references, no raw input.
ALTER TABLE role_operations
  ADD COLUMN op_id text GENERATED ALWAYS AS (COALESCE(payload->>'op_id',payload->>'operation_id')) STORED,
  ADD COLUMN phase text GENERATED ALWAYS AS (payload->>'phase') STORED,
  ADD UNIQUE (account_id,op_id),
  ADD CHECK (NOT (payload ?| ARRAY['user_text','assistant_text','idempotency_key','raw_body','instruction','description','text'])),
  ADD CHECK (phase NOT IN ('RESERVED','RUNNING','UNKNOWN') OR expires_at IS NULL);
CREATE INDEX role_operations_reconcile ON role_operations (phase,updated_at)
  WHERE phase IN ('RESERVED','RUNNING','UNKNOWN');

-- Optional product analytics are not operational receipts. Enforce the
-- same closed set at the database boundary as the event intake module.
ALTER TABLE role_creation_events
  ALTER COLUMN expires_at SET NOT NULL,
  ADD CHECK (id ~ '^[0-9a-f]{64}$' AND
    payload - ARRAY['id','account_id','event','version','occurred_at','origin','mode','count'] = '{}'::jsonb AND
    (payload->'version'='1'::jsonb AND payload->>'event' IN
      ('creation_eligible','creation_view','match_completed','candidate_ready','preview_opened',
       'rehearsal_turn_done','adjustment_applied','adjustment_undone','creation_committed','first_formal_turn')
      AND payload->>'occurred_at' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
      AND (NOT payload ? 'origin' OR payload->>'origin' IN ('official','adapted','generated','custom','oc'))
      AND (NOT payload ? 'mode' OR payload->>'mode' IN ('direct','carry','fresh'))
      AND (NOT payload ? 'count' OR (jsonb_typeof(payload->'count')='number' AND payload->>'count' ~ '^[0-7]$'))
    ) IS TRUE);
REVOKE UPDATE ON role_creation_events FROM qiyu_app;
CREATE POLICY analytics_permission ON role_creation_events AS RESTRICTIVE FOR INSERT TO qiyu_app
  WITH CHECK (EXISTS (SELECT 1 FROM accounts a WHERE a.account_id=role_creation_events.account_id
    AND a.account_status='OPEN' AND a.deleted_at IS NULL AND a.trial_behavior_enabled));
CREATE FUNCTION app.clear_role_analytics() RETURNS trigger LANGUAGE plpgsql
  SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF TG_TABLE_SCHEMA<>'public' OR TG_TABLE_NAME<>'accounts' THEN RAISE EXCEPTION 'invalid event source'; END IF;
  DELETE FROM public.role_creation_events WHERE account_id=OLD.account_id;
  RETURN NULL;
END $fn$;
REVOKE ALL ON FUNCTION app.clear_role_analytics() FROM PUBLIC;
CREATE TRIGGER clear_role_analytics AFTER UPDATE OF trial_behavior_enabled,account_status,deleted_at ON accounts
  FOR EACH ROW WHEN ((OLD.trial_behavior_enabled AND NOT NEW.trial_behavior_enabled)
    OR (OLD.account_status='OPEN' AND NEW.account_status<>'OPEN')
    OR (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL))
  EXECUTE FUNCTION app.clear_role_analytics();

ALTER TABLE character_presentation
  ADD COLUMN character_id uuid GENERATED ALWAYS AS (id::uuid) STORED,
  ADD CHECK (NOT (payload ? 'character_id') OR (payload->>'character_id') IS NOT DISTINCT FROM id),
  ADD FOREIGN KEY (character_id,account_id) REFERENCES characters(character_id,account_id) ON DELETE CASCADE;

ALTER TABLE role_commits
  ADD COLUMN character_id uuid GENERATED ALWAYS AS ((payload->>'character_id')::uuid) STORED,
  ADD COLUMN conversation_id uuid GENERATED ALWAYS AS ((payload->>'conversation_id')::uuid) STORED,
  ADD CHECK ((character_id IS NOT NULL AND conversation_id IS NOT NULL AND COALESCE(payload->>'draft_id',id)=id)
    OR (payload->>'deleted_at' IS NOT NULL AND payload-ARRAY['id','account_id','deleted_at']='{}'::jsonb)),
  ADD UNIQUE (account_id,character_id),
  ADD UNIQUE (account_id,conversation_id);

ALTER TABLE conversation_intro_items
  ADD COLUMN character_id uuid GENERATED ALWAYS AS ((payload->>'character_id')::uuid) STORED NOT NULL,
  ADD COLUMN conversation_id uuid GENERATED ALWAYS AS ((payload->>'conversation_id')::uuid) STORED NOT NULL,
  ADD COLUMN position integer GENERATED ALWAYS AS ((payload->>'position')::integer) STORED NOT NULL CHECK(position >= 0),
  ADD FOREIGN KEY (character_id,account_id) REFERENCES characters(character_id,account_id) ON DELETE CASCADE,
  ADD FOREIGN KEY (conversation_id) REFERENCES conversations(conversation_id) ON DELETE CASCADE,
  ADD UNIQUE (account_id,conversation_id,position);

-- The legacy conversations primary key is a single uuid. Verify the full
-- owner/character triple without building a redundant index on live history.
CREATE FUNCTION app.check_role_reference() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  IF TG_TABLE_NAME='role_commits' AND NEW.payload->>'deleted_at' IS NOT NULL THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.conversations c JOIN public.characters ch USING(account_id,character_id)
      WHERE c.account_id=NEW.account_id AND c.conversation_id=(NEW.payload->>'conversation_id')::uuid
        AND c.character_id=(NEW.payload->>'character_id')::uuid AND c.deleted_at IS NULL AND c.status<>'DELETED'
        AND ch.deleted_at IS NULL AND ch.status<>'DELETED'
  ) THEN
    RAISE EXCEPTION 'invalid role owner' USING ERRCODE='23503';
  END IF;
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION app.check_role_reference() FROM PUBLIC;
CREATE TRIGGER check_intro_owner BEFORE INSERT OR UPDATE ON conversation_intro_items
  FOR EACH ROW EXECUTE FUNCTION app.check_role_reference();
CREATE TRIGGER check_commit_owner BEFORE INSERT OR UPDATE ON role_commits
  FOR EACH ROW EXECUTE FUNCTION app.check_role_reference();

-- Legacy dispatch rows did not retain the character of an in-flight call.
-- Scope it while unresolved only. Old clients keep writing NULL. Once a
-- result is committed or abandoned the link is removed in the same update.
ALTER TABLE memory_turn_dispatches ADD COLUMN character_id uuid;
CREATE INDEX memory_turn_pending_character ON memory_turn_dispatches(account_id,character_id)
  WHERE state='DISPATCHED';
CREATE FUNCTION app.bind_role_dispatch(turn_hash text,conversation uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  UPDATE public.memory_turn_dispatches t SET character_id=c.character_id
    FROM public.conversations c WHERE t.account_id=app.current_account_id()
      AND t.operation_hash=turn_hash AND t.state='DISPATCHED' AND t.character_id IS NULL
      AND c.account_id=t.account_id AND c.conversation_id=conversation AND c.deleted_at IS NULL;
  RETURN FOUND;
END $fn$;
REVOKE ALL ON FUNCTION app.bind_role_dispatch(text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.bind_role_dispatch(text,uuid) TO qiyu_app;
CREATE FUNCTION app.release_role_dispatch() RETURNS trigger
  LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  NEW.character_id := NULL;
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION app.release_role_dispatch() FROM PUBLIC;
CREATE TRIGGER release_role_dispatch BEFORE UPDATE OF state ON memory_turn_dispatches
  FOR EACH ROW WHEN (OLD.character_id IS NOT NULL AND NEW.state<>'DISPATCHED')
  EXECUTE FUNCTION app.release_role_dispatch();

-- Share the 140 revision/notification mechanism with ordinary, streaming
-- and real-time replies. Its original function uses OLD, so the first
-- insertion into an existing character's profile has a separate transition.
CREATE FUNCTION app.invalidate_role_insert() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF TG_TABLE_SCHEMA<>'public' OR TG_TABLE_NAME NOT IN ('character_presentation','user_preferences') THEN
    RAISE EXCEPTION 'invalid role source';
  END IF;
  INSERT INTO public.memory_context_versions(account_id) VALUES (NEW.account_id)
    ON CONFLICT(account_id) DO UPDATE SET revision=public.memory_context_versions.revision+1;
  PERFORM pg_notify('qiyu_memory_changed',NEW.account_id::text);
  RETURN NULL;
END $fn$;
REVOKE ALL ON FUNCTION app.invalidate_role_insert() FROM PUBLIC;
CREATE TRIGGER fence_first_presentation AFTER INSERT ON character_presentation
  FOR EACH ROW EXECUTE FUNCTION app.invalidate_role_insert();
CREATE TRIGGER fence_first_preferences AFTER INSERT ON user_preferences
  FOR EACH ROW EXECUTE FUNCTION app.invalidate_role_insert();
CREATE TRIGGER fence_role_presentation AFTER UPDATE OR DELETE ON character_presentation
  FOR EACH ROW EXECUTE FUNCTION app.invalidate_memory_context();
CREATE TRIGGER fence_role_intro AFTER UPDATE OR DELETE ON conversation_intro_items
  FOR EACH ROW EXECUTE FUNCTION app.invalidate_memory_context();
CREATE TRIGGER fence_preference_change AFTER UPDATE ON user_preferences
  FOR EACH ROW WHEN ((OLD.version,OLD.address_terms,OLD.taboos,OLD.style,OLD.schedule)
    IS DISTINCT FROM (NEW.version,NEW.address_terms,NEW.taboos,NEW.style,NEW.schedule))
  EXECUTE FUNCTION app.invalidate_memory_context();
CREATE TRIGGER fence_preference_removal AFTER DELETE ON user_preferences
  FOR EACH ROW EXECUTE FUNCTION app.invalidate_memory_context();
CREATE TRIGGER fence_role_text_revocation AFTER UPDATE OF enabled,notice_version ON companion_feature_access
  FOR EACH ROW WHEN (OLD.feature='text' AND OLD.enabled AND (NOT NEW.enabled OR OLD.notice_version<>NEW.notice_version))
  EXECUTE FUNCTION app.invalidate_memory_context();
CREATE TRIGGER fence_role_text_removal AFTER DELETE ON companion_feature_access
  FOR EACH ROW WHEN (OLD.feature='text' AND OLD.enabled) EXECUTE FUNCTION app.invalidate_memory_context();

-- A prior API, a disabled creation flag, or a deletion worker can still close
-- an account, a character or a conversation. Do the erasure in that same TX.
CREATE FUNCTION app.clear_role_creation() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
  owner_id uuid := OLD.account_id;
  relation text;
BEGIN
  IF TG_TABLE_SCHEMA<>'public' THEN RAISE EXCEPTION 'invalid role erasure source'; END IF;
  IF TG_TABLE_NAME='accounts' THEN
    IF NEW.deleted_at IS NOT NULL OR NEW.account_status IN ('CLOSING','CLOSED') THEN
      FOREACH relation IN ARRAY ARRAY[
        'role_rehearsal_turns','role_rehearsals','role_drafts','role_match_results',
        'role_proposals','role_operations','role_commits','character_presentation',
        'conversation_intro_items','role_adjustments','role_creation_usage','role_creation_consent','role_creation_events',
        'role_call_leases'
      ] LOOP
        EXECUTE format('DELETE FROM public.%I WHERE account_id=$1',relation) USING owner_id;
      END LOOP;
    ELSIF NEW.retention_policy_id='RETENTION_30D' THEN
      UPDATE public.conversation_intro_items SET
        expires_at=LEAST(expires_at,created_at+interval '720 hours',
          (payload->>'occurred_at')::timestamptz+interval '720 hours'),
        updated_at=statement_timestamp()
      WHERE account_id=owner_id;
      DELETE FROM public.conversation_intro_items WHERE account_id=owner_id AND expires_at<=statement_timestamp();
    END IF;
  ELSIF TG_TABLE_NAME='companion_feature_access' THEN
    DELETE FROM public.role_rehearsals WHERE account_id=owner_id;
    DELETE FROM public.role_proposals WHERE account_id=owner_id;
  ELSIF TG_TABLE_NAME='characters' THEN
    DELETE FROM public.character_presentation WHERE account_id=owner_id AND character_id=OLD.character_id;
    DELETE FROM public.conversation_intro_items WHERE account_id=owner_id AND character_id=OLD.character_id;
    DELETE FROM public.role_adjustments WHERE account_id=owner_id AND
      COALESCE(payload->>'character_id',payload#>>'{target,character_id}',payload->>'target_id',payload->>'target_ref')=OLD.character_id::text;
    DELETE FROM public.role_proposals WHERE account_id=owner_id AND
      COALESCE(payload->>'character_id',payload#>>'{target,character_id}',payload->>'target_id',payload->>'target_ref')=OLD.character_id::text;
    UPDATE public.role_commits SET
      payload=jsonb_build_object('id',id,'account_id',owner_id,'deleted_at',statement_timestamp()),
      updated_at=statement_timestamp() WHERE account_id=owner_id AND character_id=OLD.character_id;
  ELSIF TG_TABLE_NAME='conversations' THEN
    DELETE FROM public.conversation_intro_items WHERE account_id=owner_id AND conversation_id=OLD.conversation_id;
    DELETE FROM public.role_proposals WHERE account_id=owner_id AND
      (COALESCE(payload->>'conversation_id',payload#>>'{target,conversation_id}',payload#>>'{sample_ref,conversation_id}')=OLD.conversation_id::text
       OR payload->>'target_ref'=OLD.character_id::text);
    UPDATE public.role_commits SET
      payload=jsonb_build_object('id',id,'account_id',owner_id,'deleted_at',statement_timestamp()),
      updated_at=statement_timestamp() WHERE account_id=owner_id AND conversation_id=OLD.conversation_id;
  END IF;
  RETURN NULL;
END $fn$;
REVOKE ALL ON FUNCTION app.clear_role_creation() FROM PUBLIC;
CREATE TRIGGER role_account_erasure AFTER UPDATE OF account_status,deleted_at,retention_policy_id ON accounts
  FOR EACH ROW WHEN (
    (OLD.account_status IS DISTINCT FROM NEW.account_status AND NEW.account_status IN ('CLOSING','CLOSED'))
    OR (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
    OR (OLD.retention_policy_id IS DISTINCT FROM NEW.retention_policy_id AND NEW.retention_policy_id='RETENTION_30D')
  ) EXECUTE FUNCTION app.clear_role_creation();
CREATE TRIGGER role_character_erasure AFTER UPDATE OF status,deleted_at ON characters
  FOR EACH ROW WHEN (
    (OLD.status IS DISTINCT FROM NEW.status AND NEW.status='DELETED')
    OR (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  ) EXECUTE FUNCTION app.clear_role_creation();
CREATE TRIGGER role_conversation_erasure AFTER UPDATE OF status,deleted_at ON conversations
  FOR EACH ROW WHEN (
    (OLD.status IS DISTINCT FROM NEW.status AND NEW.status='DELETED')
    OR (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  ) EXECUTE FUNCTION app.clear_role_creation();
CREATE TRIGGER role_removed_character AFTER DELETE ON characters FOR EACH ROW EXECUTE FUNCTION app.clear_role_creation();
CREATE TRIGGER role_removed_conversation AFTER DELETE ON conversations FOR EACH ROW EXECUTE FUNCTION app.clear_role_creation();
CREATE TRIGGER role_text_revocation AFTER UPDATE OF enabled,notice_version ON companion_feature_access
  FOR EACH ROW WHEN (OLD.feature='text' AND OLD.enabled AND (NOT NEW.enabled OR OLD.notice_version <> NEW.notice_version))
  EXECUTE FUNCTION app.clear_role_creation();
CREATE TRIGGER role_text_removed AFTER DELETE ON companion_feature_access
  FOR EACH ROW WHEN (OLD.feature='text' AND OLD.enabled) EXECUTE FUNCTION app.clear_role_creation();

-- One aggregate per Shanghai calendar day, shared by all API instances and
-- all operation kinds. Never put account, provider or message data here.
CREATE TABLE public.role_global_calls (
  billing_day date PRIMARY KEY,
  calls integer NOT NULL CHECK(calls>0),
  by_hour jsonb NOT NULL CHECK(jsonb_typeof(by_hour)='object')
);
REVOKE ALL ON public.role_global_calls FROM PUBLIC,qiyu_app;
CREATE FUNCTION app.reserve_role_call(hourly_limit integer,daily_limit integer) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
  local_time timestamp := clock_timestamp() AT TIME ZONE 'Asia/Shanghai';
  bucket text := extract(hour FROM local_time)::integer::text;
BEGIN
  IF app.current_account_id() IS NULL OR hourly_limit IS NULL OR daily_limit IS NULL
     OR hourly_limit<=0 OR daily_limit<=0 THEN RETURN false; END IF;
  -- PostgreSQL resolves both checks against the winning row while holding
  -- the conflict lock. A rollback also cancels the reservation.
  INSERT INTO public.role_global_calls AS g(billing_day,calls,by_hour)
    VALUES (local_time::date,1,jsonb_build_object(bucket,1))
    ON CONFLICT (billing_day) DO UPDATE SET
      calls=g.calls+1,
      by_hour=jsonb_set(g.by_hour,ARRAY[bucket],to_jsonb(COALESCE((g.by_hour->>bucket)::integer,0)+1))
    WHERE g.calls<daily_limit AND COALESCE((g.by_hour->>bucket)::integer,0)<hourly_limit;
  RETURN FOUND;
END $fn$;
REVOKE ALL ON FUNCTION app.reserve_role_call(integer,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.reserve_role_call(integer,integer) TO qiyu_app;

-- Per-provider limits are additional to the combined call ceiling. The cost
-- unit is one millionth of the deployment's single accounting currency. This
-- is a conservative risk counter, not a provider invoice. Even known failures
-- retain their full upper bound for the rest of the window.
CREATE TABLE public.role_channel_usage (
  channel text NOT NULL CHECK(channel IN ('model','moderation')),
  billing_day date NOT NULL,
  billing_hour smallint NOT NULL CHECK(billing_hour BETWEEN 0 AND 23),
  calls integer NOT NULL CHECK(calls > 0),
  cost_micros bigint NOT NULL CHECK(cost_micros > 0),
  PRIMARY KEY(channel,billing_day,billing_hour)
);
-- Unknown delivery is never inferred to be free from elapsed wall time.
-- Only a recorded outcome, explicit reconciliation or account erasure can
-- drop the slot. No model inputs, message bodies or provider ids are stored.
CREATE TABLE public.role_call_leases (
  lease_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.accounts(account_id) ON DELETE CASCADE,
  channel text NOT NULL CHECK(channel IN ('model','moderation')),
  billing_day date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX role_call_lease_account ON role_call_leases(account_id);
CREATE INDEX role_call_lease_channel ON role_call_leases(channel,billing_day);
ALTER TABLE role_call_leases ENABLE ROW LEVEL SECURITY;
ALTER TABLE role_call_leases FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.role_channel_usage,public.role_call_leases FROM PUBLIC,qiyu_app;

CREATE FUNCTION app.reserve_role_budget(
  kind text, total_hour integer, total_day integer, kind_hour integer, kind_day integer,
  max_concurrent integer, hour_micros bigint, day_micros bigint, unit_micros bigint
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER STRICT SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE
  owner_id uuid := app.current_account_id();
  charged_at timestamp;
  current_day date;
  current_hour integer;
  daily_calls bigint;
  hourly_calls bigint;
  daily_cost numeric;
  hourly_cost numeric;
  token uuid;
BEGIN
  IF owner_id IS NULL OR kind NOT IN ('model','moderation')
     OR LEAST(total_hour,total_day,kind_hour,kind_day,max_concurrent,hour_micros,day_micros,unit_micros)<=0
    THEN RETURN NULL; END IF;
  -- Serialize only short admissions of the same kind across all instances,
  -- even across the hour/day boundary. No external I/O runs under this lock.
  PERFORM pg_advisory_xact_lock(hashtext('qiyu_role_budget:'||kind));
  charged_at := clock_timestamp() AT TIME ZONE 'Asia/Shanghai';
  current_day := charged_at::date;
  current_hour := extract(hour FROM charged_at)::integer;
  IF (SELECT count(*) FROM public.role_call_leases WHERE channel=kind)>=max_concurrent THEN RETURN NULL; END IF;
  SELECT COALESCE(sum(calls),0),COALESCE(sum(calls) FILTER(WHERE billing_hour=current_hour),0),
         COALESCE(sum(cost_micros),0),COALESCE(sum(cost_micros) FILTER(WHERE billing_hour=current_hour),0)
    INTO daily_calls,hourly_calls,daily_cost,hourly_cost
    FROM public.role_channel_usage WHERE channel=kind AND billing_day=current_day;
  IF daily_calls>=kind_day OR hourly_calls>=kind_hour
     OR daily_cost+unit_micros>day_micros OR hourly_cost+unit_micros>hour_micros
    THEN RETURN NULL; END IF;
  IF NOT app.reserve_role_call(total_hour,total_day) THEN RETURN NULL; END IF;
  INSERT INTO public.role_channel_usage AS u(channel,billing_day,billing_hour,calls,cost_micros)
    VALUES(kind,current_day,current_hour,1,unit_micros)
    ON CONFLICT(channel,billing_day,billing_hour) DO UPDATE SET
      calls=u.calls+1,cost_micros=u.cost_micros+unit_micros;
  INSERT INTO public.role_call_leases(account_id,channel,billing_day) VALUES(owner_id,kind,current_day)
    RETURNING lease_id INTO token;
  RETURN token;
END $fn$;
REVOKE ALL ON FUNCTION app.reserve_role_budget(text,integer,integer,integer,integer,integer,bigint,bigint,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.reserve_role_budget(text,integer,integer,integer,integer,integer,bigint,bigint,bigint) TO qiyu_app;

CREATE FUNCTION app.release_role_call(token uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER STRICT SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  DELETE FROM public.role_call_leases WHERE account_id=app.current_account_id() AND lease_id=token;
  RETURN FOUND;
END $fn$;
REVOKE ALL ON FUNCTION app.release_role_call(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.release_role_call(uuid) TO qiyu_app;

-- Worker does not need to read any stored user content. Explicitly grant
-- EXECUTE only to the approved maintenance identity when provisioning it.
CREATE FUNCTION app.sweep_role_creation(batch_size integer) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
  relation text;
  affected integer;
  removed integer := 0;
BEGIN
  IF batch_size IS NULL OR batch_size NOT BETWEEN 1 AND 1000 THEN
    RAISE EXCEPTION 'invalid role cleanup limit' USING ERRCODE='22023';
  END IF;
  FOREACH relation IN ARRAY ARRAY[
    'role_drafts','role_rehearsals','role_rehearsal_turns','role_match_results',
    'role_proposals','conversation_intro_items','role_adjustments','role_operations',
    'role_creation_usage','role_creation_events'
  ] LOOP
    -- Match the account row lock acquired before request state is loaded.
    -- Never wait here for busy foreground sessions, recheck on the next pass.
    EXECUTE format($sql$
      WITH due AS (
        SELECT t.account_id,t.id FROM public.%I t JOIN public.accounts a USING(account_id)
        WHERE t.expires_at<=statement_timestamp()
        ORDER BY t.expires_at LIMIT $1 FOR UPDATE OF a SKIP LOCKED
      )
      DELETE FROM public.%I t USING due
        WHERE (t.account_id,t.id)=(due.account_id,due.id)
          AND t.expires_at<=statement_timestamp()
    $sql$,relation,relation) USING batch_size;
    GET DIAGNOSTICS affected = ROW_COUNT;
    removed := removed + affected;
  END LOOP;
  DELETE FROM public.role_channel_usage c WHERE billing_day < (statement_timestamp() AT TIME ZONE 'Asia/Shanghai')::date - 31
    AND NOT EXISTS (SELECT 1 FROM public.role_call_leases l WHERE (l.channel,l.billing_day)=(c.channel,c.billing_day));
  DELETE FROM public.role_global_calls g WHERE billing_day < (statement_timestamp() AT TIME ZONE 'Asia/Shanghai')::date - 31
    AND NOT EXISTS (SELECT 1 FROM public.role_call_leases l WHERE l.billing_day=g.billing_day);
  RETURN removed;
END $fn$;
REVOKE ALL ON FUNCTION app.sweep_role_creation(integer) FROM PUBLIC;

INSERT INTO schema_migrations(migration_id) VALUES('144_role_creation.sql');
COMMIT;
