BEGIN;
CREATE TABLE email_device_sessions (
  refresh_hash bytea PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts ON DELETE CASCADE,
  access_hash bytea NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX email_device_sessions_by_account ON email_device_sessions(account_id);
REVOKE ALL ON email_device_sessions FROM PUBLIC,qiyu_app;
GRANT SELECT, INSERT, DELETE ON email_device_sessions TO qiyu_email_auth;
CREATE FUNCTION app.clear_closed_email_devices() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  DELETE FROM public.email_device_sessions WHERE account_id=NEW.account_id;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.clear_closed_email_devices() FROM PUBLIC;
CREATE TRIGGER clear_closed_email_devices AFTER UPDATE OF account_status ON accounts
  FOR EACH ROW WHEN (NEW.account_status='CLOSED' AND OLD.account_status IS DISTINCT FROM NEW.account_status)
  EXECUTE FUNCTION app.clear_closed_email_devices();
UPDATE email_login_sessions SET refresh_expires_at='infinity' WHERE refresh_expires_at>now();
CREATE OR REPLACE FUNCTION app.resolve_email_session(token_hash bytea)
RETURNS TABLE(account_id uuid, has_trial_access boolean)
LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT a.account_id, EXISTS (SELECT FROM public.trial_invites i WHERE i.account_id=a.account_id
    AND i.first_claimed_at IS NOT NULL AND i.status='ACTIVE' AND (i.expires_at IS NULL OR i.expires_at>now()))
  FROM (SELECT account_id FROM public.email_login_sessions WHERE access_hash=token_hash AND expires_at>now() UNION ALL SELECT account_id FROM public.email_device_sessions WHERE access_hash=token_hash AND expires_at>now()) s JOIN public.accounts a USING(account_id)
  WHERE a.account_status='OPEN'
$$;

CREATE OR REPLACE FUNCTION app.email_runtime_role_ready(expected_group name) RETURNS boolean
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
        'public.email_device_sessions','public.email_login_sessions','public.email_login_identities','public.email_login_challenges',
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
                          'public.email_device_sessions'::regclass,'public.email_login_sessions'::regclass,'public.email_login_identities'::regclass,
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
INSERT INTO schema_migrations(migration_id) VALUES ('128_remember_email_devices.sql');
COMMIT;
