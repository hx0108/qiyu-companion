BEGIN;

-- Deployers provision separate LOGINs and grant each only its corresponding group.
DO $$
DECLARE group_name text;
BEGIN
  FOREACH group_name IN ARRAY ARRAY['qiyu_email_auth','qiyu_email_session_reader'] LOOP
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname=group_name) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',group_name);
    ELSIF EXISTS (
      SELECT FROM pg_roles r WHERE r.rolname=group_name AND
        (r.rolcanlogin OR r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls OR
         EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid))
    ) THEN RAISE EXCEPTION 'Incompatible existing group %', group_name;
    END IF;
  END LOOP;
END $$;

GRANT USAGE ON SCHEMA app TO qiyu_email_auth, qiyu_email_session_reader;
GRANT SELECT, INSERT, UPDATE, DELETE ON email_login_challenges, email_send_buckets TO qiyu_email_auth;
GRANT SELECT, INSERT ON email_login_identities TO qiyu_email_auth;
GRANT SELECT, INSERT, UPDATE ON email_login_sessions TO qiyu_email_auth;

-- Only these fixed operations cross the boundary into account and legacy auth tables.
CREATE FUNCTION app.create_email_account() RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE new_id uuid;
BEGIN
  INSERT INTO public.accounts DEFAULT VALUES RETURNING account_id INTO new_id;
  INSERT INTO public.account_interaction_controls(account_id) VALUES (new_id);
  INSERT INTO public.required_notices(account_id,type,notice_version,state)
    VALUES (new_id,'AI_IDENTITY','ai_identity_m1.0','PENDING');
  RETURN new_id;
END $$;

CREATE FUNCTION app.lock_open_email_account(target uuid)
RETURNS TABLE(account_id uuid, age_status text)
LANGUAGE sql VOLATILE STRICT SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT a.account_id, a.age_status FROM public.accounts a
  WHERE a.account_id=target AND a.account_status='OPEN'
    AND EXISTS (SELECT FROM public.email_login_identities i WHERE i.account_id=a.account_id)
  FOR UPDATE OF a
$$;

CREATE FUNCTION app.claim_legacy_email_session(token_hash bytea, refresh boolean) RETURNS uuid
LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE matched uuid;
BEGIN
  SELECT s.account_id INTO matched FROM public.trial_sessions s
    JOIN public.trial_invites i ON i.invite_id=s.invite_id AND i.account_id=s.account_id
    JOIN public.accounts a ON a.account_id=s.account_id
    WHERE CASE WHEN refresh THEN s.refresh_token_hash=token_hash AND s.refresh_expires_at>now()
               ELSE s.access_token_hash=token_hash AND s.expires_at>now() END
      AND s.revoked_at IS NULL AND i.status='ACTIVE' AND (i.expires_at IS NULL OR i.expires_at>now())
      AND a.account_status='OPEN' FOR UPDATE OF a,i,s;
  IF matched IS NOT NULL THEN
    UPDATE public.trial_sessions SET revoked_at=now() WHERE account_id=matched AND revoked_at IS NULL;
  END IF;
  RETURN matched;
END $$;

CREATE FUNCTION app.resolve_email_session(token_hash bytea)
RETURNS TABLE(account_id uuid, has_trial_access boolean)
LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT a.account_id, EXISTS (SELECT FROM public.trial_invites i WHERE i.account_id=a.account_id
    AND i.first_claimed_at IS NOT NULL AND i.status='ACTIVE' AND (i.expires_at IS NULL OR i.expires_at>now()))
  FROM public.email_login_sessions s JOIN public.accounts a USING(account_id)
  WHERE s.access_hash=token_hash AND s.expires_at>now() AND a.account_status='OPEN'
$$;

REVOKE ALL ON FUNCTION app.create_email_account(), app.lock_open_email_account(uuid),
  app.claim_legacy_email_session(bytea,boolean), app.resolve_email_session(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.create_email_account(), app.lock_open_email_account(uuid),
  app.claim_legacy_email_session(bytea,boolean), app.resolve_email_session(bytea) TO qiyu_email_auth;
GRANT EXECUTE ON FUNCTION app.resolve_email_session(bytea) TO qiyu_email_session_reader;

-- Perform attestation as the connected identity. The business login deliberately
-- has NOINHERIT and accesses this function only after SET LOCAL ROLE qiyu_app.
CREATE FUNCTION app.email_runtime_role_ready(expected_group name) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
  SELECT CASE WHEN expected_group='qiyu_app'
         THEN current_user='qiyu_app' AND NOT r.rolinherit AND NOT pg_has_role(r.oid,g.oid,'USAGE')
         ELSE current_user=session_user AND pg_has_role(r.oid,g.oid,'USAGE') END
    AND r.oid<>g.oid AND r.rolcanlogin AND NOT g.rolcanlogin
    AND NOT (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls OR
             g.rolsuper OR g.rolcreaterole OR g.rolcreatedb OR g.rolreplication OR g.rolbypassrls)
    AND NOT EXISTS (SELECT FROM pg_roles other WHERE other.oid NOT IN (r.oid,g.oid)
                    AND pg_has_role(r.oid,other.oid,'MEMBER'))
    AND EXISTS (SELECT FROM pg_auth_members m WHERE m.member=r.oid AND m.roleid=g.oid AND NOT m.admin_option)
    AND NOT has_database_privilege(r.oid,current_database(),'CREATE')
    AND NOT (has_schema_privilege(r.oid,'public','CREATE') OR has_schema_privilege(r.oid,'app','CREATE')
          OR has_schema_privilege(g.oid,'public','CREATE') OR has_schema_privilege(g.oid,'app','CREATE'))
    AND (expected_group<>'qiyu_app' OR NOT EXISTS (
      SELECT FROM unnest(ARRAY['public.reviewer_accounts','public.reviewer_sessions',
        'public.dual_approval_requests','public.ops_audit_events','public.content_rights_reviewer_identities',
        'public.email_login_sessions','public.email_login_identities','public.email_login_challenges',
        'public.email_send_buckets','public.trial_invites','public.trial_sessions']) AS target(relation)
      WHERE has_any_column_privilege(g.oid,relation,'SELECT,INSERT,UPDATE,REFERENCES')
        OR has_table_privilege(g.oid,relation,'DELETE,TRIGGER,TRUNCATE')
    ))
    AND (expected_group<>'qiyu_app' OR NOT EXISTS (
      SELECT FROM unnest(ARRAY['public.age_review_decisions','public.content_rights_review_decisions']) AS target(relation)
      WHERE has_any_column_privilege(g.oid,relation,'INSERT,UPDATE') OR has_table_privilege(g.oid,relation,'DELETE')
    ))
    AND NOT EXISTS (SELECT FROM pg_class c WHERE c.relowner IN (r.oid,g.oid)
                    AND c.relnamespace IN ('public'::regnamespace,'app'::regnamespace))
    AND NOT EXISTS (SELECT FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
                    WHERE c.relnamespace IN ('public'::regnamespace,'app'::regnamespace)
                      AND (a.grantee=r.oid OR (a.grantee=g.oid AND (
                        expected_group NOT IN ('qiyu_email_auth','qiyu_app') OR
                        (expected_group='qiyu_email_auth' AND c.oid NOT IN (
                          'public.email_login_sessions'::regclass,'public.email_login_identities'::regclass,
                          'public.email_send_buckets'::regclass,'public.email_login_challenges'::regclass))))))
    AND NOT EXISTS (SELECT FROM pg_attribute col JOIN pg_class c ON c.oid=col.attrelid
                    CROSS JOIN LATERAL aclexplode(col.attacl) a
                    WHERE c.relnamespace IN ('public'::regnamespace,'app'::regnamespace)
                      AND (a.grantee=r.oid OR (a.grantee=g.oid AND expected_group<>'qiyu_app')))
    AND NOT EXISTS (SELECT FROM pg_proc f WHERE f.pronamespace IN ('public'::regnamespace,'app'::regnamespace)
                    AND (f.proowner IN (r.oid,g.oid) OR EXISTS (
                      SELECT FROM aclexplode(f.proacl) acl WHERE acl.grantee=r.oid)))
  FROM pg_roles r, pg_roles g WHERE r.rolname=session_user AND g.rolname=expected_group
$$;
CREATE FUNCTION app.email_auth_role_ready() RETURNS boolean
LANGUAGE sql STABLE AS $$ SELECT app.email_runtime_role_ready('qiyu_email_auth') $$;
CREATE FUNCTION app.email_session_reader_role_ready() RETURNS boolean
LANGUAGE sql STABLE AS $$ SELECT app.email_runtime_role_ready('qiyu_email_session_reader') $$;
CREATE FUNCTION app.email_business_role_ready() RETURNS boolean
LANGUAGE sql STABLE AS $$ SELECT app.email_runtime_role_ready('qiyu_app') $$;
REVOKE ALL ON FUNCTION app.email_runtime_role_ready(name),app.email_auth_role_ready(),
  app.email_session_reader_role_ready(),app.email_business_role_ready() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.email_runtime_role_ready(name) TO qiyu_email_auth,qiyu_email_session_reader,qiyu_app;
GRANT EXECUTE ON FUNCTION app.email_auth_role_ready() TO qiyu_email_auth;
GRANT EXECUTE ON FUNCTION app.email_session_reader_role_ready() TO qiyu_email_session_reader;
GRANT EXECUTE ON FUNCTION app.email_business_role_ready() TO qiyu_app;

INSERT INTO schema_migrations(migration_id) VALUES ('124_email_auth_runtime_roles.sql');
COMMIT;
