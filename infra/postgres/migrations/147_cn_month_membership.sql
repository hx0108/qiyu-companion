BEGIN;

-- No payment URL, provider payload, buyer identifier or payment credential is stored.
-- The same account may have several checkout attempts for a single pending order.
CREATE TABLE cn_month_attempts (
  account_id uuid NOT NULL REFERENCES accounts(account_id),
  key_hash text NOT NULL CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  mobile boolean NOT NULL,
  order_id uuid NOT NULL REFERENCES subscription_orders(order_id),
  PRIMARY KEY(account_id,key_hash)
);
CREATE INDEX cn_month_attempt_lookup ON cn_month_attempts(order_id);
ALTER TABLE cn_month_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE cn_month_attempts FORCE ROW LEVEL SECURITY;
CREATE POLICY cn_attempt_account ON cn_month_attempts FOR ALL TO qiyu_app
  USING (account_id=app.current_account_id()) WITH CHECK (
    account_id=app.current_account_id() AND EXISTS (
      SELECT 1 FROM subscription_orders o WHERE o.order_id=cn_month_attempts.order_id
      AND o.account_id=app.current_account_id() AND o.channel='ALIPAY_H5' AND o.sku='CN_MONTH_30'
    )
  );
GRANT SELECT,INSERT ON cn_month_attempts TO qiyu_app;

-- The callback has no user session. Resolve only a server-created checkout UUID
-- after provider verification. All writes still require normal account-scoped RLS.
-- FORCE RLS also applies to non-superuser migration owners. The lookup runs
-- as that owner, with no broader privileges for the runtime application role.
DO $$ BEGIN
  IF current_user='qiyu_app' THEN RAISE EXCEPTION 'use the schema owner for this migration'; END IF;
END $$;
CREATE POLICY cn_attempt_lookup_owner ON cn_month_attempts FOR SELECT TO CURRENT_USER USING (true);
CREATE FUNCTION app.cn_month_owner(verified_order uuid) RETURNS uuid
LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT a.account_id FROM public.cn_month_attempts a WHERE a.order_id=verified_order LIMIT 1
$$;
CREATE FUNCTION app.cn_has_legacy_invite() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT EXISTS (SELECT FROM public.trial_invites i WHERE i.account_id=app.current_account_id()
    AND i.first_claimed_at IS NOT NULL AND i.status='ACTIVE' AND (i.expires_at IS NULL OR i.expires_at>now()))
$$;
REVOKE ALL ON FUNCTION app.cn_month_owner(uuid),app.cn_has_legacy_invite() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.cn_month_owner(uuid),app.cn_has_legacy_invite() TO qiyu_app;

CREATE UNIQUE INDEX cn_month_trade_unique ON subscriptions(transaction_ref_hash)
  WHERE channel='ALIPAY_H5' AND transaction_ref_hash IS NOT NULL;
CREATE UNIQUE INDEX cn_month_pending_unique ON subscription_orders(account_id)
  WHERE channel='ALIPAY_H5' AND sku='CN_MONTH_30' AND state='PENDING_PAYMENT';

INSERT INTO schema_migrations(migration_id) VALUES ('147_cn_month_membership.sql');
COMMIT;
