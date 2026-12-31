BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='qiyu_email_age_ops') THEN
    CREATE ROLE qiyu_email_age_ops NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  ELSIF EXISTS (SELECT FROM pg_roles r WHERE rolname='qiyu_email_age_ops' AND
    (rolcanlogin OR rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls
     OR EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid))) THEN
    RAISE EXCEPTION 'Invalid age appeal operator role';
  END IF;
END $$;
GRANT USAGE ON SCHEMA app TO qiyu_email_age_ops;
CREATE UNIQUE INDEX email_age_decision_audit_receipt ON public.ops_audit_events(resource_id)
  WHERE action='AGE_REVIEW_DECIDED' AND resource_type='AGE_REVIEW_DECISION';

CREATE FUNCTION app.require_age_reviewer(session_hash text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor uuid;
BEGIN
  SELECT a.reviewer_id INTO actor
  FROM public.reviewer_sessions s JOIN public.reviewer_accounts a USING(reviewer_id)
  WHERE s.token_hash=session_hash AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()
    AND a.state='ACTIVE' AND 'REVIEWER'=ANY(a.roles) FOR SHARE OF a,s;
  IF actor IS NULL THEN RAISE EXCEPTION 'REVIEWER_SESSION_REQUIRED' USING ERRCODE='42501'; END IF;
  RETURN actor;
END $$;
REVOKE ALL ON FUNCTION app.require_age_reviewer(text) FROM PUBLIC;

CREATE FUNCTION app.read_email_age_appeal(session_hash text,target uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid := app.require_age_reviewer(session_hash); result jsonb;
BEGIN
  SELECT jsonb_build_object('account_id',a.account_id,'age_status',a.age_status,'version',a.version)
    INTO result FROM public.accounts a WHERE a.account_id=target
    AND a.account_status='OPEN' AND a.age_status='AGE_REVIEW';
  IF result IS NULL THEN RAISE EXCEPTION 'PENDING_REVIEW_NOT_FOUND'; END IF;
  INSERT INTO public.ops_audit_events(actor_type,actor_id,action,resource_type,resource_id)
    VALUES ('REVIEWER',actor::text,'AGE_REVIEW_VIEWED','AGE_REVIEW',target::text);
  RETURN result;
END $$;

CREATE FUNCTION app.decide_email_age_appeal(session_hash text,target uuid,expected_version bigint,
  request_id uuid,outcome text,review_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  actor uuid := app.require_age_reviewer(session_hash);
  record_key text := 'email-review/'||actor||'/'||target||'/'||request_id;
  original public.age_review_decisions%ROWTYPE;
  snapshot public.accounts%ROWTYPE;
  next_status text;
  receipt jsonb;
BEGIN
  IF request_id IS NULL OR target IS NULL OR expected_version IS NULL OR expected_version<1
    OR outcome IS NULL OR outcome NOT IN ('PASS','DENIED_MINOR','MAINTAIN_REVIEW')
    OR review_reason IS NULL OR length(btrim(review_reason)) NOT BETWEEN 1 AND 1000 THEN
    RAISE EXCEPTION 'INVALID_REVIEW_INPUT';
  END IF;
  SELECT * INTO snapshot FROM public.accounts WHERE account_id=target AND account_status='OPEN' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ACCOUNT_UNAVAILABLE'; END IF;
  SELECT * INTO original FROM public.age_review_decisions WHERE decision_id=record_key;
  IF FOUND THEN
    IF original.decision<>outcome OR original.reason<>btrim(review_reason) THEN
      RAISE EXCEPTION 'REVIEW_REQUEST_CONFLICT';
    END IF;
    SELECT after_json INTO receipt FROM public.ops_audit_events
      WHERE action='AGE_REVIEW_DECIDED' AND resource_type='AGE_REVIEW_DECISION' AND resource_id=record_key;
    IF receipt IS NULL OR (receipt->>'reviewed_version')::bigint IS DISTINCT FROM expected_version THEN
      RAISE EXCEPTION 'REVIEW_REQUEST_CONFLICT';
    END IF;
    RETURN receipt;
  END IF;
  IF snapshot.age_status<>'AGE_REVIEW' OR snapshot.version<>expected_version THEN
    RAISE EXCEPTION 'REVIEW_STATE_CHANGED';
  END IF;
  next_status := CASE outcome WHEN 'PASS' THEN 'AGE_PASS' WHEN 'DENIED_MINOR' THEN 'AGE_DENIED_MINOR'
                              ELSE 'AGE_REVIEW' END;
  UPDATE public.accounts SET age_status=next_status WHERE account_id=target;
  INSERT INTO public.age_review_decisions(decision_id,account_id,reviewer_id,decision,reason)
    VALUES(record_key,target,actor::text,outcome,btrim(review_reason));
  receipt := jsonb_build_object('decision_id',record_key,'account_id',target,'age_status',next_status,
                                 'decision',outcome,'reviewed_version',expected_version);
  INSERT INTO public.ops_audit_events(actor_type,actor_id,action,resource_type,resource_id,before_json,after_json)
    VALUES ('REVIEWER',actor::text,'AGE_REVIEW_DECIDED','AGE_REVIEW_DECISION',record_key,
            jsonb_build_object('age_status',snapshot.age_status),receipt);
  RETURN receipt;
END $$;

REVOKE ALL ON FUNCTION app.read_email_age_appeal(text,uuid),
  app.decide_email_age_appeal(text,uuid,bigint,uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_email_age_appeal(text,uuid),
  app.decide_email_age_appeal(text,uuid,bigint,uuid,text,text),
  app.email_runtime_role_ready(name) TO qiyu_email_age_ops;

INSERT INTO schema_migrations(migration_id) VALUES ('125_email_age_appeal_operator.sql');
COMMIT;
