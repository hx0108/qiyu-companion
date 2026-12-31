-- One-time, additive, after 146. A missing receipt never releases a hold.
BEGIN;
SET LOCAL lock_timeout='4s';
CREATE SCHEMA story_billing;
REVOKE ALL ON SCHEMA story_billing FROM PUBLIC;
CREATE TABLE story_billing.budget(
  qa boolean PRIMARY KEY, cap bigint NOT NULL CHECK(cap=CASE WHEN qa THEN 1000000000 ELSE 10000000000 END),
  used bigint NOT NULL DEFAULT 0 CHECK(used BETWEEN 0 AND cap),
  calls integer NOT NULL DEFAULT 0 CHECK(calls>=0 AND (NOT qa OR calls<=6)),
  tester uuid UNIQUE CHECK(qa OR tester IS NULL),
  enabled boolean NOT NULL DEFAULT true
);
INSERT INTO story_billing.budget(qa,cap) VALUES(false,10000000000),(true,1000000000);
CREATE TABLE story_billing.charges(
  op bytea PRIMARY KEY, qa boolean NOT NULL REFERENCES story_billing.budget,
  stage text NOT NULL CHECK(stage IN ('in','out','model')),
  started timestamptz NOT NULL DEFAULT clock_timestamp(), held bigint NOT NULL CHECK(held>0),
  receipt bytea UNIQUE CHECK(octet_length(receipt)=32),
  actual bigint CHECK(actual BETWEEN 0 AND held),
  CHECK((receipt IS NULL)=(actual IS NULL))
);
CREATE INDEX story_active_holds ON story_billing.charges(started) WHERE actual IS NULL AND stage='model';
CREATE FUNCTION story_billing.ready() RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT count(*)=2 AND to_regclass('public.story_commands') IS NOT NULL FROM story_billing.budget
$$;
CREATE FUNCTION story_billing.reserve(cmd uuid, kind text, units integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid:=app.current_account_id(); test boolean; cost bigint; entry bytea; stamp timestamptz;
BEGIN
 IF actor IS NULL OR cmd IS NULL OR kind IS NULL OR units IS NULL THEN RETURN false; END IF;
 IF kind='model' AND units=1 THEN cost:=20000000;
 ELSIF kind IN ('in','out') AND units BETWEEN 1 AND 10 THEN cost:=25000000;
 ELSE RETURN false; END IF;
 SELECT coalesce(tester=actor,false) INTO test FROM story_billing.budget WHERE qa;
 -- Serialize both pools for the global two-model limit.
 PERFORM 1 FROM story_billing.budget ORDER BY qa FOR UPDATE;
 stamp:=clock_timestamp();
 IF NOT EXISTS(SELECT FROM story_billing.budget WHERE qa=test AND enabled AND used+cost<=cap
   AND (NOT qa OR kind<>'model' OR calls<6)) THEN RETURN false; END IF;
 IF kind='model' AND (SELECT count(*) FROM story_billing.charges WHERE stage='model'
   AND actual IS NULL AND started>stamp-interval '30 seconds')>=2 THEN RETURN false; END IF;
 PERFORM 1 FROM public.story_commands c JOIN public.story_runs r USING(activity_id,account_id)
   JOIN public.story_access g USING(account_id) JOIN public.accounts a USING(account_id)
   JOIN public.account_interaction_controls ctrl USING(account_id)
   JOIN public.companion_feature_access f USING(account_id)
   JOIN public.companion_activities v USING(activity_id,account_id,character_id)
   WHERE c.account_id=actor AND c.command_id=cmd AND c.status='PENDING' AND r.data->>'pending'=cmd::text
   AND v.state='ACTIVE' AND r.expires_at>stamp AND g.decision='ACCEPT' AND g.notice='CN-STORY-PUBLIC-1'
   AND g.revision::text=c.receipt->>'grant' AND a.revocation_epoch::text=c.receipt->>'epoch'
   AND (c.receipt->>'created')::bigint BETWEEN extract(epoch FROM stamp)*1000-30000 AND extract(epoch FROM stamp)*1000+1000
   AND (CASE WHEN kind='model' THEN c.receipt->>'generated'='1' ELSE c.receipt->>('review_'||kind)='true' END)
   AND a.account_status='OPEN' AND a.age_status='AGE_PASS' AND ctrl.user_pause_state='ACTIVE'
   AND ctrl.safety_mode='R0_NORMAL' AND ctrl.service_mode='FULL'
   AND f.feature='text' AND f.enabled AND f.notice_version IN ('bailian-tencent-v1','bailian-kimi-tencent-v2')
   FOR SHARE NOWAIT;
 IF NOT FOUND THEN RETURN false; END IF;
 entry:=sha256(convert_to(actor::text||cmd::text||kind,'UTF8'));
 INSERT INTO story_billing.charges(op,qa,stage,held) VALUES(entry,test,kind,cost) ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RETURN false; END IF;
 UPDATE story_billing.budget SET used=used+cost,calls=calls+(kind='model')::int WHERE qa=test;
 RETURN true;
END $$;
CREATE FUNCTION story_billing.settle(cmd uuid,kind text,proof bytea,amount bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE item story_billing.charges;
BEGIN
 IF proof IS NULL OR octet_length(proof)<>32 OR amount IS NULL OR amount<=0 THEN RETURN false; END IF;
 UPDATE story_billing.charges SET actual=amount, receipt=proof
 WHERE op=sha256(convert_to(app.current_account_id()::text||cmd::text||kind,'UTF8'))
   AND actual IS NULL AND amount<=held RETURNING * INTO item;
 IF NOT FOUND THEN RETURN false; END IF;
 UPDATE story_billing.budget SET used=used-item.held+amount WHERE qa=item.qa;
 RETURN true;
END $$;
REVOKE ALL ON ALL TABLES IN SCHEMA story_billing FROM PUBLIC,qiyu_app;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA story_billing FROM PUBLIC;
GRANT USAGE ON SCHEMA story_billing TO qiyu_app;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA story_billing TO qiyu_app;
COMMIT;
