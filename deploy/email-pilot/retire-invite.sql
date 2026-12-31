BEGIN;
SET LOCAL lock_timeout = '5s';
DO $$ BEGIN
 IF current_database() <> 'qiyu' OR to_regclass('public.email_login_identities') IS NOT NULL THEN RAISE EXCEPTION 'Unexpected invite database'; END IF;
END $$;
CREATE FUNCTION app.refuse_retired_trial_session() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Invite login retired' USING ERRCODE='28000'; END $$;
CREATE TRIGGER refuse_retired_trial_session BEFORE INSERT OR UPDATE OF access_token_hash,refresh_token_hash,expires_at,refresh_expires_at ON public.trial_sessions FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_retired_trial_session();
UPDATE public.trial_sessions SET revoked_at=now() WHERE revoked_at IS NULL;
COMMIT;
