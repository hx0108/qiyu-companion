-- Expand only. Keep all historical facts, grants, constraints and legacy reads
-- on rollback. Disable new writers first and retain a scope-aware reader.
BEGIN;
SET LOCAL search_path=public,pg_temp;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='120s';

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM public.schema_migrations WHERE migration_id='143_memory_rejection_clock.sql')
     OR NOT EXISTS (SELECT FROM public.schema_migrations WHERE migration_id='144_role_creation.sql')
     OR to_regclass('public.memory_v41_scope') IS NOT NULL
     OR EXISTS (SELECT FROM public.relationship_assets WHERE automatic_policy_version='v4.1')
     OR NOT EXISTS (SELECT FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)) THEN
    RAISE EXCEPTION '145 requires the 144 baseline, an authorized migration owner and no untracked v4.1 data';
  END IF;
END $$;

-- 020 has exactly six complaint types. Keep its severity, snapshot and RLS
-- rules. PRAISE is a quality signal, never a grant or a durable preference.
ALTER TABLE public.message_feedback DROP CONSTRAINT message_feedback_type_check;
ALTER TABLE public.message_feedback ADD CONSTRAINT message_feedback_type_check
  CHECK (type IN ('OOC','MEMORY_ERROR','IMAGE_FACE_MISMATCH','IMAGE_WARDROBE_ERROR',
    'IMAGE_SCENE_CONFLICT','UNSAFE_OR_UNCOMFORTABLE','PRAISE'));

-- Preserve the old predicate exactly, with a separate branch for typed assets.
DO $$
DECLARE legacy text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO STRICT legacy FROM pg_constraint
    WHERE conrelid='relationship_assets'::regclass AND conname='relationship_assets_activation_origin_check'
      AND contype='c' AND convalidated;
  ALTER TABLE relationship_assets DROP CONSTRAINT relationship_assets_activation_origin_check;
  EXECUTE format($ddl$ALTER TABLE relationship_assets ADD CONSTRAINT relationship_assets_activation_origin_check
    CHECK (CASE WHEN automatic_policy_version IS DISTINCT FROM 'v4.1' THEN (%s)
    WHEN state <> 'ACTIVE' THEN true ELSE COALESCE(activation_actor='SYSTEM' AND source_candidate_id IS NULL
      AND valid_until IS NOT NULL AND isfinite(valid_until)
      AND jsonb_typeof(value_json->'fact_key')='string'
      AND length(value_json->>'fact_key') BETWEEN 1 AND 180 AND jsonb_typeof(value_json->'fact_value')='string'
      AND ((type IN ('CHAT_MOMENT','CHAT_CONTINUATION','INTERACTION_FEEDBACK') AND value_json->>'semantic_domain'='CHAT_INTERACTION')
        OR (type IN ('PREFERENCE','GOAL') AND value_json->>'semantic_domain'='REAL_LIFE')), false) END)$ddl$, legacy);
END $$;

-- The forward link remains checked at commit. Only the replacement writer
-- defers it, so a replacement can release the old partial unique key first.
ALTER TABLE relationship_assets ALTER CONSTRAINT relationship_assets_superseded_by_fkey DEFERRABLE INITIALLY IMMEDIATE;

-- Each selected category has its own minimum admission generation.
CREATE FUNCTION app.v41_grants_valid(g bigint, selected text[], grants jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
  SELECT CASE WHEN jsonb_typeof(grants)<>'object' THEN false ELSE
    cardinality(selected)=(SELECT count(*) FROM jsonb_object_keys(grants))
    AND cardinality(selected)=(SELECT count(DISTINCT k) FROM unnest(selected) k)
    AND NOT EXISTS (SELECT FROM jsonb_each(grants) AS entry(k,v)
      WHERE NOT (k=ANY(selected)) OR jsonb_typeof(v)<>'number' OR v::text !~ '^[1-9][0-9]*$'
        OR (v::text)::bigint>g) END
$$;

CREATE TABLE memory_v41_scope (
  account_id uuid PRIMARY KEY REFERENCES accounts ON DELETE CASCADE,
  grant_version bigint NOT NULL DEFAULT 0 CHECK(grant_version>=0),
  categories text[] NOT NULL DEFAULT '{}' CHECK (categories <@ ARRAY['Q1','Q2','Q3','Q4','Q5','Q6','Q7','Q8']),
  category_grants jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(category_grants)='object'),
  paused boolean NOT NULL DEFAULT false,
  revision bigint NOT NULL DEFAULT 0 CHECK(revision>=0),
  boundary bigint NOT NULL DEFAULT 0 CHECK(boundary>=0),
  CHECK(app.v41_grants_valid(grant_version,categories,category_grants)),
  notice jsonb CHECK (notice ?& ARRAY['token','expires','version']),
  clear_preview jsonb CHECK (clear_preview ?& ARRAY['token','impact_version','expires']),
  lock_version bigint NOT NULL DEFAULT 1 CHECK(lock_version>0)
);
CREATE FUNCTION app.v41_guard_scope() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE category text;
BEGIN
  IF OLD.account_id<>NEW.account_id OR NEW.lock_version<>OLD.lock_version+1
     OR NEW.grant_version<OLD.grant_version OR NEW.revision<OLD.revision OR NEW.boundary<OLD.boundary
     OR (NEW.categories IS DISTINCT FROM OLD.categories AND NEW.grant_version<=OLD.grant_version) THEN
    RAISE EXCEPTION 'stale v4.1 scope' USING ERRCODE='23514';
  END IF;
  FOREACH category IN ARRAY NEW.categories LOOP
    IF (NEW.category_grants->>category)::bigint IS DISTINCT FROM
       coalesce((OLD.category_grants->>category)::bigint,NEW.grant_version) THEN
      RAISE EXCEPTION 'invalid v4.1 category generation' USING ERRCODE='23514';
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
CREATE TRIGGER v41_scope_update BEFORE UPDATE ON memory_v41_scope
  FOR EACH ROW EXECUTE FUNCTION app.v41_guard_scope();

ALTER TABLE conversations ADD CONSTRAINT v41_conversation_scope UNIQUE(conversation_id,account_id,character_id);
CREATE TABLE memory_v41_modes (
  account_id uuid NOT NULL, character_id uuid NOT NULL, id uuid NOT NULL, payload jsonb NOT NULL,
  PRIMARY KEY(account_id,id),
  FOREIGN KEY(id,account_id,character_id) REFERENCES conversations(conversation_id,account_id,character_id) ON DELETE CASCADE,
  CHECK(jsonb_typeof(payload)='object' AND payload = jsonb_strip_nulls(payload) AND payload ?& ARRAY['mode','version'] AND payload->>'mode' IN ('TEMPORARY','RESUME') AND (payload->>'version')::bigint>0)
);
CREATE TABLE memory_v41_evidence (
  account_id uuid NOT NULL, character_id uuid NOT NULL, id uuid NOT NULL, payload jsonb NOT NULL,
  PRIMARY KEY(account_id,id),
  FOREIGN KEY(id,account_id,character_id) REFERENCES relationship_assets(asset_id,account_id,character_id) ON DELETE CASCADE,
  CHECK(jsonb_typeof(payload)='object' AND payload = jsonb_strip_nulls(payload) AND payload ?& ARRAY['category','character_id','sources','version'] AND (payload->>'version')::bigint>0
    AND payload->>'category' IN ('Q1','Q2','Q3','Q4','Q5','Q6','Q7','Q8') AND (payload->>'character_id')::uuid=character_id
    AND jsonb_array_length(payload->'sources') BETWEEN 1 AND 12)
);
CREATE INDEX memory_v41_evidence_sources ON memory_v41_evidence USING gin ((payload->'sources') jsonb_path_ops);
CREATE TABLE memory_v41_controls (
  account_id uuid NOT NULL, character_id uuid NOT NULL, id uuid NOT NULL, payload jsonb NOT NULL,
  asset_id uuid GENERATED ALWAYS AS ((payload->>'asset_id')::uuid) STORED,
  PRIMARY KEY(account_id,id),
  FOREIGN KEY(character_id,account_id) REFERENCES characters(character_id,account_id) ON DELETE CASCADE,
  FOREIGN KEY(asset_id,account_id,character_id) REFERENCES relationship_assets(asset_id,account_id,character_id) ON DELETE CASCADE,
  CHECK((jsonb_typeof(payload)='object' AND payload->>'kind' IN ('SUPPRESS','NO_PROMPT','ROLE_PAUSE')
    AND payload->>'control_id'=id::text AND payload->>'character_id'=character_id::text
    AND (payload->>'version')::bigint>0 AND jsonb_typeof(payload->'active')='boolean') IS TRUE)
);
CREATE TABLE memory_v41_continuations (
  account_id uuid NOT NULL, character_id uuid NOT NULL, id uuid NOT NULL, payload jsonb NOT NULL,
  source_conversation uuid GENERATED ALWAYS AS ((payload->>'source_conversation')::uuid) STORED NOT NULL,
  PRIMARY KEY(account_id,id),
  FOREIGN KEY(id,account_id,character_id) REFERENCES relationship_assets(asset_id,account_id,character_id) ON DELETE CASCADE,
  FOREIGN KEY(source_conversation,account_id,character_id) REFERENCES conversations(conversation_id,account_id,character_id) ON DELETE CASCADE,
  CHECK(jsonb_typeof(payload)='object' AND payload = jsonb_strip_nulls(payload) AND payload ?& ARRAY['id','character_id','character_version','start','end','revision','task','opportunity']
    AND payload->>'id'=id::text
    AND (payload->>'character_id')::uuid=character_id AND (payload->>'character_version')::bigint>0
    AND (payload->>'start')::bigint < (payload->>'end')::bigint AND (payload->>'revision')::bigint>0
    AND payload->>'task' IN ('OPEN','DONE','CANCELLED','EXPIRED','SUPERSEDED')
    AND payload->>'opportunity' IN ('WAITING','IN_FLIGHT','UNKNOWN','PRESENTED','CLOSED'))
);
CREATE TABLE memory_v41_attempts (
  account_id uuid NOT NULL, character_id uuid NOT NULL, id uuid NOT NULL, payload jsonb NOT NULL,
  conversation_id uuid GENERATED ALWAYS AS ((payload->>'conversation_id')::uuid) STORED,
  token uuid GENERATED ALWAYS AS ((payload->>'token')::uuid) STORED UNIQUE,
  PRIMARY KEY(account_id,id),
  FOREIGN KEY(id,account_id,character_id) REFERENCES relationship_assets(asset_id,account_id,character_id) ON DELETE CASCADE,
  FOREIGN KEY(conversation_id,account_id,character_id) REFERENCES conversations(conversation_id,account_id,character_id) ON DELETE CASCADE,
  CHECK(jsonb_typeof(payload)='object' AND payload ?& ARRAY['version','outcome'] AND conversation_id IS NOT NULL
    AND ((payload->>'version')::bigint>0 AND
      ((token IS NOT NULL AND payload->>'id'=id::text AND NOT (payload ? 'kind')) OR
       (token IS NULL AND payload->>'kind'='FEEDBACK'))) IS TRUE
    AND (payload->>'outcome' IN ('IN_FLIGHT','UNKNOWN','PRESENTED','SENT','CLOSED')) IS TRUE)
);
CREATE TABLE memory_v41_relations (
  account_id uuid NOT NULL, character_id uuid NOT NULL, id uuid NOT NULL, payload jsonb NOT NULL,
  from_id uuid GENERATED ALWAYS AS ((payload->>'from_id')::uuid) STORED NOT NULL,
  to_id uuid GENERATED ALWAYS AS ((payload->>'to_id')::uuid) STORED NOT NULL,
  PRIMARY KEY(account_id,id),
  FOREIGN KEY(from_id,account_id,character_id) REFERENCES relationship_assets(asset_id,account_id,character_id) ON DELETE CASCADE,
  FOREIGN KEY(to_id,account_id,character_id) REFERENCES relationship_assets(asset_id,account_id,character_id) ON DELETE CASCADE,
  CHECK(from_id<>to_id AND jsonb_typeof(payload)='object' AND payload = jsonb_strip_nulls(payload)
    AND payload ?& ARRAY['relation_id','account_id','character_id','kind','version','from_version','to_version','sources','valid_until','active']
    AND payload->>'relation_id'=id::text AND payload->>'account_id'=account_id::text
    AND payload->>'character_id'=character_id::text AND jsonb_typeof(payload->'active')='boolean'
    AND payload->>'kind' IN ('PART_OF','WORKED_ON','STATED_REASON')
    AND (payload->>'version')::bigint>0 AND (payload->>'from_version')::bigint>0 AND (payload->>'to_version')::bigint>0
    AND jsonb_array_length(payload->'sources')=1)
);
CREATE UNIQUE INDEX memory_v41_active_edge ON memory_v41_relations(account_id,character_id,from_id,to_id,(payload->>'kind'))
  WHERE (payload->>'active')::boolean;
CREATE INDEX memory_v41_reverse_edge ON memory_v41_relations(account_id,character_id,to_id);

-- sources is one necessary group. A single Q2 assertion may be reinforced
-- by other complete assertions. No Q3/Q5/Q7/Q8 group can be split or moved.
CREATE FUNCTION app.v41_validate_proof() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE src jsonb; category text; source_grant bigint; source_conversation uuid;
        first_conversation uuid; source_input text; i integer:=0;
        edge boolean:=TG_TABLE_NAME='memory_v41_relations';
        rotated boolean:=false; alt jsonb; backups jsonb; prior jsonb;
BEGIN
  IF TG_OP='UPDATE' THEN
    IF NOT edge AND OLD.payload->>'category'='Q2' AND OLD.payload ? 'until'
      AND NOT (OLD.payload ? 'stopped') AND NOT (NEW.payload ? 'stopped')
      AND jsonb_array_length(OLD.payload->'sources')=1 AND jsonb_array_length(NEW.payload->'sources')=1
      AND OLD.payload#>>'{sources,0,id}' IS DISTINCT FROM NEW.payload#>>'{sources,0,id}' THEN
      rotated:=(NEW.payload->>'version')::bigint=(OLD.payload->>'version')::bigint+1 AND
        (OLD.payload-ARRAY['sources','until','alternatives','version'])=(NEW.payload-ARRAY['sources','until','alternatives','version'])
        AND ((COALESCE(NEW.payload->'alternatives','[]') @> jsonb_build_array(
          (OLD.payload#>'{sources,0}')||jsonb_build_object('until',OLD.payload->'until')))
          OR (COALESCE(OLD.payload->'alternatives','[]') @> jsonb_build_array(
          (NEW.payload#>'{sources,0}')||jsonb_build_object('until',NEW.payload->'until'))));
      IF rotated IS NOT TRUE THEN RAISE EXCEPTION 'missing reinforcement receipt' USING ERRCODE='23514'; END IF;
    END IF;
    IF (OLD.account_id,OLD.character_id,OLD.id) IS DISTINCT FROM (NEW.account_id,NEW.character_id,NEW.id)
       OR (edge AND (OLD.payload-ARRAY['active','version']) IS DISTINCT FROM (NEW.payload-ARRAY['active','version']))
       OR (edge AND (NEW.payload->>'active')::boolean AND OLD.payload IS DISTINCT FROM NEW.payload)
       OR (NOT edge AND NOT rotated AND (OLD.payload-ARRAY['sources','stopped','alternatives'])
           IS DISTINCT FROM (NEW.payload-ARRAY['sources','stopped','alternatives']))
       OR (OLD.payload ? 'stopped' AND OLD.payload->'stopped' IS DISTINCT FROM NEW.payload->'stopped')
       OR jsonb_array_length(OLD.payload->'sources')<>jsonb_array_length(NEW.payload->'sources') THEN
      RAISE EXCEPTION 'immutable v4.1 proof' USING ERRCODE='23514';
    END IF;
    IF OLD.payload->'sources'=NEW.payload->'sources' AND
       OLD.payload->'alternatives' IS NOT DISTINCT FROM NEW.payload->'alternatives' THEN RETURN NEW; END IF;
  END IF;
  category:=NEW.payload->>'category';
  IF NEW.payload ?| ARRAY['alternatives','until'] THEN
    backups:=COALESCE(NEW.payload->'alternatives','[]');
    IF edge OR category IS DISTINCT FROM 'Q2' OR NEW.payload ? 'stopped' OR
       jsonb_typeof(backups)<>'array' OR jsonb_array_length(NEW.payload->'sources')<>1 OR
       (SELECT count(DISTINCT x->>'id') FROM jsonb_array_elements(backups) x)<>jsonb_array_length(backups) OR
       NOT EXISTS (SELECT FROM relationship_assets a WHERE a.asset_id=NEW.id AND a.account_id=NEW.account_id
         AND a.character_id=NEW.character_id AND a.type='PREFERENCE' AND a.value_json->>'fact_value' IN ('like','dislike')
         AND a.valid_until=(NEW.payload->>'until')::timestamptz AND a.valid_until>clock_timestamp()) THEN
      RAISE EXCEPTION 'invalid independent proof set' USING ERRCODE='23514';
    END IF;
    FOR alt IN SELECT jsonb_array_elements(backups) LOOP
      IF alt->>'id'=NEW.payload#>>'{sources,0,id}' THEN RAISE EXCEPTION 'duplicate primary' USING ERRCODE='23514'; END IF;
      prior:=NULL;
      IF TG_OP='UPDATE' THEN
        SELECT x INTO prior FROM jsonb_array_elements(COALESCE(OLD.payload->'alternatives','[]')) x
          WHERE x->>'id'=alt->>'id';
        IF prior=alt THEN CONTINUE; END IF;
        IF prior IS NOT NULL AND prior-'version' IS DISTINCT FROM alt-'version' OR
          OLD.payload#>>'{sources,0,id}'=alt->>'id' AND
          alt IS DISTINCT FROM (OLD.payload#>'{sources,0}')||jsonb_build_object('until',OLD.payload->'until') THEN
          RAISE EXCEPTION 'changed backup' USING ERRCODE='23514';
        END IF;
      END IF;
      IF NOT EXISTS (
        SELECT FROM messages m JOIN conversations c USING(conversation_id)
          JOIN memory_v41_scope h USING(account_id)
        WHERE c.account_id=NEW.account_id AND c.character_id=NEW.character_id AND c.deleted_at IS NULL AND c.status<>'DELETED'
          AND m.message_id=(alt->>'id')::uuid AND m.actor='USER' AND NOT m.memory_refused
          AND m.deleted_at IS NULL AND m.memory_revoked_at IS NULL AND m.memory_turn->>'source_id'=m.message_id::text
          AND (prior IS NULL OR m.memory_turn @> '{"context_blocked":true}')
          AND m.memory_turn @> '{"completed":true,"v41":{"writable":true}}'
          AND m.memory_turn#>>'{v41,character_id}'=NEW.character_id::text
          AND (m.memory_turn->>'automatic_version')::bigint>0 AND 'Q2'=ANY(h.categories)
          AND (m.memory_turn#>>'{v41,grant}')::bigint BETWEEN (h.category_grants->>'Q2')::bigint AND h.grant_version
          AND alt-'until'=jsonb_build_object('id',m.message_id,'actor','USER','version',m.version::text)
          AND (alt->>'until')::timestamptz>clock_timestamp()
          AND (alt->>'until')::timestamptz<=least(c.retention_expires_at,m.retention_expires_at)
      ) THEN RAISE EXCEPTION 'invalid backup source' USING ERRCODE='23514'; END IF;
    END LOOP;
  END IF;
  IF edge THEN
    category:=CASE WHEN NEW.payload->>'kind'='WORKED_ON' THEN 'Q5' ELSE 'Q3' END;
    IF NOT EXISTS (
      SELECT FROM relationship_assets a JOIN relationship_assets b USING(account_id,character_id)
      JOIN memory_v41_evidence ea ON ea.account_id=a.account_id AND ea.id=a.asset_id
      JOIN memory_v41_evidence eb ON eb.account_id=b.account_id AND eb.id=b.asset_id
      WHERE a.account_id=NEW.account_id AND a.character_id=NEW.character_id AND a.type='GOAL'
        AND a.asset_id=(NEW.payload->>'from_id')::uuid AND b.asset_id=(NEW.payload->>'to_id')::uuid
        AND a.automatic_policy_version='v4.1' AND b.automatic_policy_version='v4.1'
        AND a.state='ACTIVE' AND b.state='ACTIVE' AND a.deleted_at IS NULL AND b.deleted_at IS NULL
        AND a.version=(NEW.payload->>'from_version')::bigint AND b.version=(NEW.payload->>'to_version')::bigint
        AND (ea.payload->>'version')::bigint=a.version AND (eb.payload->>'version')::bigint=b.version
        AND ea.payload->>'category'='Q6' AND eb.payload->>'category'=category
        AND (NEW.payload->>'valid_until')::timestamptz>clock_timestamp()
        AND (NEW.payload->>'valid_until')::timestamptz<=least(a.valid_until,b.valid_until)
    ) THEN RAISE EXCEPTION 'invalid v4.1 endpoints' USING ERRCODE='23514'; END IF;
  ELSIF NOT EXISTS (
    SELECT FROM relationship_assets a WHERE a.account_id=NEW.account_id AND a.character_id=NEW.character_id
      AND a.asset_id=NEW.id AND a.state='ACTIVE' AND a.deleted_at IS NULL
      AND a.automatic_policy_version='v4.1' AND a.version=(NEW.payload->>'version')::bigint
      AND a.automatic_source_message_id=(NEW.payload#>>'{sources,0,id}')::uuid
  ) THEN RAISE EXCEPTION 'invalid v4.1 proof owner' USING ERRCODE='23514'; END IF;

  IF (SELECT count(DISTINCT (s->>'id')::uuid) FROM jsonb_array_elements(NEW.payload->'sources') s)
     IS DISTINCT FROM jsonb_array_length(NEW.payload->'sources') THEN
    RAISE EXCEPTION 'duplicate or incomplete v4.1 proof' USING ERRCODE='23514';
  END IF;
  FOR src IN SELECT jsonb_array_elements(NEW.payload->'sources') LOOP
    IF TG_OP='UPDATE' AND NOT rotated AND ((OLD.payload->'sources'->i) - 'version') IS DISTINCT FROM (src - 'version') THEN
      RAISE EXCEPTION 'cannot redirect proof' USING ERRCODE='23514';
    END IF;
    SELECT c.conversation_id,m.memory_turn->>'source_id',(m.memory_turn#>>'{v41,grant}')::bigint
      INTO source_conversation,source_input,source_grant
      FROM messages m JOIN conversations c USING(conversation_id)
      JOIN characters ch ON ch.character_id=c.character_id AND ch.account_id=c.account_id
      WHERE c.account_id=NEW.account_id AND c.character_id=NEW.character_id AND ch.status='ACTIVE' AND ch.deleted_at IS NULL
        AND m.message_id::text=src->>'id' AND m.message_id=(src->>'id')::uuid
        AND src=jsonb_build_object('id',m.message_id,'actor',m.actor,'version',m.version::text)
        AND m.actor IN ('USER','ASSISTANT') AND m.memory_turn @> '{"completed":true,"v41":{"writable":true}}'
        AND (m.actor<>'USER' OR m.memory_turn->>'source_id'=m.message_id::text)
        AND (m.memory_turn->>'automatic_version')::bigint>0
        AND m.memory_turn#>>'{v41,character_id}'=NEW.character_id::text
        AND jsonb_typeof(m.memory_turn#>'{v41,grant}')='number'
        AND NOT m.memory_refused AND m.memory_revoked_at IS NULL AND m.deleted_at IS NULL
        AND m.retention_expires_at>clock_timestamp() AND c.retention_expires_at>clock_timestamp()
        AND (NOT (NEW.payload ? 'until') OR (NEW.payload->>'until')::timestamptz<=least(c.retention_expires_at,m.retention_expires_at))
        AND c.deleted_at IS NULL AND c.status<>'DELETED';
    IF NOT FOUND OR NOT EXISTS (
      SELECT FROM memory_v41_scope h WHERE h.account_id=NEW.account_id AND category=ANY(h.categories)
        AND source_grant BETWEEN (h.category_grants->>category)::bigint AND h.grant_version
        AND (NOT edge OR source_grant >= (h.category_grants->>'Q6')::bigint)
    ) OR (i=0 AND src->>'actor'<>'USER')
      OR (i>0 AND category<>'Q7' AND source_conversation<>first_conversation)
      OR (src->>'actor'='ASSISTANT' AND source_input IS DISTINCT FROM (NEW.payload->'sources'->(i-1)->>'id'))
      OR (edge AND (src->>'actor'<>'USER' OR i<>0))
      OR (category IN ('Q3','Q7') AND src->>'actor'<>'USER') THEN
      RAISE EXCEPTION 'invalid v4.1 source' USING ERRCODE='23514';
    END IF;
    IF i=0 THEN first_conversation:=source_conversation; END IF;
    i:=i+1;
  END LOOP;
  RETURN NEW;
END $$;
CREATE TRIGGER memory_v41_proof BEFORE INSERT OR UPDATE ON memory_v41_evidence FOR EACH ROW EXECUTE FUNCTION app.v41_validate_proof();
CREATE TRIGGER memory_v41_relation_proof BEFORE INSERT OR UPDATE ON memory_v41_relations FOR EACH ROW EXECUTE FUNCTION app.v41_validate_proof();

-- An origin cannot be relabelled in place on rollback. Expiry may SET NULL
-- on the source FK. New values always use a fresh id, never a proof rewrite.
CREATE FUNCTION app.v41_guard_asset() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP='UPDATE' AND OLD.automatic_policy_version='v4.1' AND OLD.type='PREFERENCE' AND OLD.state='ACTIVE'
     AND OLD.deleted_at IS NULL AND OLD.automatic_source_message_id IS NOT NULL AND NEW.automatic_source_message_id IS NOT NULL
     AND OLD.automatic_source_message_id<>NEW.automatic_source_message_id AND NEW.index_state='PENDING'
     AND OLD.value_json->>'fact_value' IN ('like','dislike') AND
       (to_jsonb(OLD)-ARRAY['version','updated_at','index_state','automatic_source_message_id','valid_until','display_text'])=
       (to_jsonb(NEW)-ARRAY['version','updated_at','index_state','automatic_source_message_id','valid_until','display_text']) THEN
    NEW.version:=OLD.version+1;
    RETURN NEW;
  END IF;
  IF TG_OP='UPDATE' AND (OLD.automatic_policy_version='v4.1' OR NEW.automatic_policy_version='v4.1') AND (
       (NEW.asset_id,NEW.account_id,NEW.character_id,NEW.automatic_policy_version,NEW.activation_actor,
        NEW.type,NEW.valid_from,NEW.valid_until,NEW.source_candidate_id)
       IS DISTINCT FROM
       (OLD.asset_id,OLD.account_id,OLD.character_id,OLD.automatic_policy_version,OLD.activation_actor,
        OLD.type,OLD.valid_from,OLD.valid_until,OLD.source_candidate_id)
       OR ((NEW.value_json,NEW.display_text) IS DISTINCT FROM (OLD.value_json,OLD.display_text)
           AND NOT (NEW.state='DELETED' AND NEW.deleted_at IS NOT NULL AND NEW.value_json='{}'::jsonb AND NEW.display_text=''))
       OR (NEW.automatic_source_message_id IS NOT NULL AND NEW.automatic_source_message_id IS DISTINCT FROM OLD.automatic_source_message_id)
       OR (NEW.state='ACTIVE' AND OLD.state<>'ACTIVE')) THEN
    RAISE EXCEPTION 'immutable v4.1 identity' USING ERRCODE='23514';
  END IF;
  IF NEW.state='ACTIVE' AND NEW.type IN ('CHAT_MOMENT','CHAT_CONTINUATION','INTERACTION_FEEDBACK')
     AND NEW.automatic_policy_version IS DISTINCT FROM 'v4.1'
     AND (TG_OP='INSERT' OR OLD.type<>NEW.type OR OLD.state<>'ACTIVE') THEN
    RAISE EXCEPTION 'typed asset missing v4.1 origin' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER v41_identity BEFORE INSERT OR UPDATE ON relationship_assets FOR EACH ROW EXECUTE FUNCTION app.v41_guard_asset();

-- The writer flushes the scope and proof after assets. Validate the complete
-- group at commit. Retention can still purge the source; strict reads then
-- fail closed without reclassifying a V4.1 fact as a legacy confirmation.
CREATE FUNCTION app.v41_validate_activation() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE k text:=NEW.value_json->>'fact_key'; v text:=NEW.value_json->>'fact_value';
BEGIN
  IF NOT EXISTS (
    SELECT FROM memory_v41_evidence e JOIN memory_v41_scope h USING(account_id)
      JOIN accounts a USING(account_id)
      CROSS JOIN LATERAL (SELECT jsonb_array_length(e.payload->'sources') AS n) size
    WHERE e.account_id=NEW.account_id AND e.character_id=NEW.character_id AND e.id=NEW.asset_id
      AND a.automatic_memory_enabled AND a.automatic_memory_preference_source='USER' AND a.automatic_memory_preference_version>0
      AND a.account_status='OPEN' AND a.deleted_at IS NULL AND NEW.valid_until>clock_timestamp()
      AND (e.payload->>'version')::bigint=NEW.version AND NOT (e.payload ? 'stopped')
      AND e.payload->>'category'=ANY(h.categories) AND NOT h.paused
      AND (e.payload#>>'{sources,0,id}')::uuid=NEW.automatic_source_message_id
      AND e.payload#>>'{sources,0,actor}'='USER'
      AND CASE e.payload->>'category'
        WHEN 'Q1' THEN NEW.type='PREFERENCE' AND n=1 AND (k IN ('role.nickname','user.name','user.residence')
          OR (k='user.residence.history:'||v AND NEW.value_json->>'temporal_scope'='HISTORY'))
        WHEN 'Q2' THEN NEW.type='PREFERENCE' AND n=1 AND
          (((k LIKE 'user.preference.drink:%' OR k LIKE 'v2:preference:%') AND v IN ('like','dislike'))
            OR (k LIKE 'restriction.drink:%' AND v='avoid'))
        WHEN 'Q3' THEN NEW.type='PREFERENCE' AND n IN (1,2) AND k LIKE 'event:%'
          AND jsonb_typeof(NEW.value_json->'event')='object'
        WHEN 'Q4' THEN NEW.type='PREFERENCE' AND n=1 AND ((k='style.work_vent' AND v='LISTEN_FIRST')
          OR (k='communication.response_style' AND v IN ('direct','concise','detailed')))
        WHEN 'Q5' THEN NEW.type='CHAT_MOMENT' AND (
          (n=1 AND k='moment:ritual:friday' AND v='NAMED' AND NEW.value_json->>'activity'='NAMED_RITUAL')
          OR (n=2 AND k LIKE 'moment:resume:%' AND v='DISCUSSED' AND e.payload#>>'{sources,1,actor}'='ASSISTANT'))
        WHEN 'Q6' THEN NEW.type='GOAL' AND n=1 AND k='goal:'||(NEW.value_json->>'goal')
          AND v IN ('ACTIVE','CANCELLED','DONE') AND v=NEW.value_json->>'stage'
        WHEN 'Q7' THEN NEW.type='CHAT_CONTINUATION' AND n BETWEEN 1 AND 12
          AND k='continuation:'||v||':'||(NEW.value_json->>'target') AND v IN ('RESUME_TASK','ASK_ON_RETURN')
          AND EXISTS(SELECT FROM memory_v41_continuations t JOIN messages m ON m.message_id=NEW.automatic_source_message_id
            WHERE t.account_id=e.account_id AND t.id=e.id AND t.source_conversation=m.conversation_id)
        WHEN 'Q8' THEN NEW.type='INTERACTION_FEEDBACK' AND n=3
          AND k='feedback:task:'||(e.payload#>>'{sources,2,id}') AND v IN ('HELPFUL','UNHELPFUL')
          AND NEW.value_json @> '{"scene":"TASK_PLANNING","method":"BREAK_INTO_STEPS"}'
          AND e.payload#>>'{sources,1,actor}'='USER' AND e.payload#>>'{sources,2,actor}'='ASSISTANT'
        ELSE false END
  ) THEN RAISE EXCEPTION 'missing or invalid memory proof' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER v41_activation AFTER INSERT ON relationship_assets
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.automatic_policy_version='v4.1' AND NEW.state='ACTIVE')
  EXECUTE FUNCTION app.v41_validate_activation();

-- Rotation alone cannot redirect an existing proof. The evidence trigger
-- must have checked the new source and its predecessor in this transaction.
CREATE FUNCTION app.v41_check_rotation() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM memory_v41_evidence e WHERE e.id=NEW.asset_id AND e.account_id=NEW.account_id
    AND e.character_id=NEW.character_id AND e.payload->>'category'='Q2' AND NOT (e.payload ? 'stopped')
    AND (e.payload->>'version')::bigint=NEW.version AND (e.payload->>'until')::timestamptz=NEW.valid_until
    AND (e.payload#>>'{sources,0,id}')::uuid=NEW.automatic_source_message_id) THEN
    RAISE EXCEPTION 'unverified Q2 rotation' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER v41_rotation AFTER UPDATE ON relationship_assets
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD.automatic_policy_version='v4.1' AND
    OLD.automatic_source_message_id<>NEW.automatic_source_message_id)
  EXECUTE FUNCTION app.v41_check_rotation();

-- New and changed control rows must be visible to every active provider.
CREATE FUNCTION app.v41_touch_fence() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE owner_id uuid;
BEGIN
  owner_id := CASE WHEN TG_OP='DELETE' THEN OLD.account_id ELSE NEW.account_id END;
  IF TG_TABLE_NAME='characters' AND NOT EXISTS (SELECT FROM public.memory_v41_scope WHERE account_id=owner_id) THEN
    RETURN NULL;
  END IF;
  IF EXISTS(SELECT FROM public.accounts WHERE account_id=owner_id) THEN
    INSERT INTO public.memory_context_versions(account_id) VALUES(owner_id)
      ON CONFLICT (account_id) DO UPDATE SET revision=public.memory_context_versions.revision+1;
    PERFORM pg_notify('qiyu_memory_changed',owner_id::text);
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION app.v41_touch_fence() FROM PUBLIC;
DO $$
DECLARE tab text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['memory_v41_scope','memory_v41_modes','memory_v41_evidence','memory_v41_controls',
     'memory_v41_continuations','memory_v41_attempts','memory_v41_relations'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',tab);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',tab);
    EXECUTE format('CREATE POLICY v41_owner ON %I TO qiyu_app USING (account_id=app.current_account_id()) WITH CHECK (account_id=app.current_account_id())',tab);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, qiyu_conversation_summary_worker',tab);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO qiyu_app',tab);
    IF tab<>'memory_v41_scope' THEN
      EXECUTE format('GRANT DELETE ON %I TO qiyu_app',tab);
    END IF;
    IF tab NOT IN ('memory_v41_scope','memory_v41_relations') THEN
      EXECUTE format('CREATE INDEX ON %I (account_id,character_id)',tab);
    END IF;
    IF tab IN ('memory_v41_modes','memory_v41_controls','memory_v41_relations') THEN
      EXECUTE format('CREATE TRIGGER v41_fence AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION app.v41_touch_fence()',tab);
    ELSIF tab IN ('memory_v41_evidence','memory_v41_continuations') THEN
      EXECUTE format('CREATE TRIGGER v41_fence AFTER UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION app.v41_touch_fence()',tab);
    END IF;
  END LOOP;
END $$;
CREATE TRIGGER v41_fence AFTER UPDATE ON memory_v41_scope FOR EACH ROW
  WHEN ((NEW.grant_version,NEW.categories,NEW.paused,NEW.boundary,NEW.revision,NEW.category_grants)
    IS DISTINCT FROM (OLD.grant_version,OLD.categories,OLD.paused,OLD.boundary,OLD.revision,OLD.category_grants))
  EXECUTE FUNCTION app.v41_touch_fence();
CREATE TRIGGER v41_removed AFTER DELETE ON memory_v41_scope FOR EACH ROW EXECUTE FUNCTION app.v41_touch_fence();
CREATE TRIGGER v41_started AFTER INSERT ON memory_v41_scope FOR EACH ROW WHEN (NEW.paused OR NEW.revision>0)
  EXECUTE FUNCTION app.v41_touch_fence();
CREATE TRIGGER v41_fence AFTER UPDATE OF status,version,deleted_at ON characters FOR EACH ROW
  WHEN (NEW.status IS DISTINCT FROM OLD.status OR NEW.version IS DISTINCT FROM OLD.version OR NEW.deleted_at IS DISTINCT FROM OLD.deleted_at)
  EXECUTE FUNCTION app.v41_touch_fence();

-- Characters are normally soft-deleted. ON DELETE CASCADE alone would leave
-- controls, attempts and sources after the generic cleanup pass. Archiving
-- preserves the same role and its records.
CREATE FUNCTION app.v41_delete_role() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  DELETE FROM memory_v41_attempts WHERE account_id=NEW.account_id AND character_id=NEW.character_id;
  DELETE FROM memory_v41_continuations WHERE account_id=NEW.account_id AND character_id=NEW.character_id;
  DELETE FROM memory_v41_relations WHERE account_id=NEW.account_id AND character_id=NEW.character_id;
  DELETE FROM memory_v41_controls WHERE account_id=NEW.account_id AND character_id=NEW.character_id;
  DELETE FROM memory_v41_evidence WHERE account_id=NEW.account_id AND character_id=NEW.character_id;
  DELETE FROM memory_v41_modes WHERE account_id=NEW.account_id AND character_id=NEW.character_id;
  RETURN NULL;
END $$;
CREATE TRIGGER v41_delete_role AFTER UPDATE OF status,deleted_at ON characters FOR EACH ROW
  WHEN ((OLD.status IS DISTINCT FROM NEW.status AND NEW.status='DELETED') OR
        (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL))
  EXECUTE FUNCTION app.v41_delete_role();

-- The old summary role has BYPASSRLS and therefore receives no table grant.
-- Unknown job, wrong owner, closed job or persisted scope all return false.
-- row_security=off makes an inaccessible proof an error, never an empty set.
CREATE FUNCTION app.v41_legacy_summary_allowed(p_job uuid,p_account uuid)
RETURNS boolean LANGUAGE sql SECURITY DEFINER STABLE STRICT
SET search_path=pg_catalog SET row_security=off AS $$
  SELECT EXISTS (
    SELECT FROM public.conversation_summary_jobs j JOIN public.conversations c USING(conversation_id,account_id)
    WHERE j.job_id=p_job AND j.account_id=p_account AND j.state IN ('PENDING','PROCESSING')
      AND j.exhausted_at IS NULL
      AND NOT EXISTS (SELECT FROM public.memory_v41_scope s WHERE s.account_id=j.account_id)
  )
$$;
REVOKE ALL ON FUNCTION app.v41_legacy_summary_allowed(uuid,uuid) FROM PUBLIC, qiyu_app;
GRANT EXECUTE ON FUNCTION app.v41_legacy_summary_allowed(uuid,uuid) TO qiyu_conversation_summary_worker;

CREATE FUNCTION app.v41_legacy_embedding_allowed(p_job uuid,p_account uuid)
RETURNS boolean LANGUAGE sql SECURITY DEFINER STABLE STRICT
SET search_path=pg_catalog SET row_security=off AS $$
  SELECT EXISTS (
    SELECT FROM public.asset_embedding_jobs j JOIN public.relationship_assets a USING(asset_id,account_id,character_id)
    WHERE j.job_id=p_job AND j.account_id=p_account AND j.state IN ('PENDING','PROCESSING') AND j.exhausted_at IS NULL
      AND a.automatic_policy_version IS DISTINCT FROM 'v4.1'
      AND NOT EXISTS (SELECT FROM public.memory_v41_scope s WHERE s.account_id=j.account_id)
  )
$$;
REVOKE ALL ON FUNCTION app.v41_legacy_embedding_allowed(uuid,uuid) FROM PUBLIC, qiyu_app;
GRANT USAGE ON SCHEMA app TO qiyu_asset_embedding_worker;
GRANT EXECUTE ON FUNCTION app.v41_legacy_embedding_allowed(uuid,uuid) TO qiyu_asset_embedding_worker;

-- Follow-up grants are independent of automatic memory. A legacy job has
-- no topic proof, so an active restriction blocks that role only. Serialize
-- the final check with account controls without giving the worker UPDATE.
CREATE FUNCTION app.v41_followup_allowed(p_job uuid,p_account uuid,p_publish boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER VOLATILE STRICT
SET search_path=pg_catalog SET row_security=off AS $$
DECLARE role_id uuid;
BEGIN
  SELECT character_id INTO role_id FROM public.followup_jobs
    WHERE job_id=p_job AND account_id=p_account AND
      (state='LEASED' OR (NOT p_publish AND state='PENDING'));
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_publish THEN
    PERFORM 1 FROM public.accounts WHERE account_id=p_account FOR UPDATE;
    IF NOT FOUND THEN RETURN false; END IF;
  END IF;
  RETURN NOT EXISTS (SELECT FROM public.memory_v41_scope WHERE account_id=p_account AND paused)
    AND NOT EXISTS (SELECT FROM public.memory_v41_controls WHERE account_id=p_account
      AND character_id=role_id AND payload->>'active'='true')
    AND NOT EXISTS (SELECT FROM public.memory_v41_modes WHERE account_id=p_account
      AND character_id=role_id AND payload->>'mode'='TEMPORARY');
END $$;
REVOKE ALL ON FUNCTION app.v41_followup_allowed(uuid,uuid,boolean) FROM PUBLIC, qiyu_app;
GRANT EXECUTE ON FUNCTION app.v41_followup_allowed(uuid,uuid,boolean) TO qiyu_followup_worker;

INSERT INTO public.schema_migrations(migration_id) VALUES('145_memory_v41.sql');
COMMIT;
