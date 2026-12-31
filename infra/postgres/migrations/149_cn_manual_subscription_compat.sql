BEGIN;
SET LOCAL lock_timeout = '2s';

-- Keep 132's acceptance credit and the original paid / trial channels unchanged.
-- An internal manual cycle is never a provider transaction or an auto-renewal.
ALTER TABLE public.subscriptions DROP CONSTRAINT subscriptions_channel_check;
ALTER TABLE public.subscriptions ADD CONSTRAINT subscriptions_channel_check CHECK (
  channel IN ('ALIPAY_H5','WECHAT_H5','DEVELOPMENT_SIMULATED','DEVELOPMENT_TRIAL')
  OR (channel='ROOM_VOICE_ACCEPTANCE' AND sku='ROOM_VOICE_ACCEPTANCE_180S'
      AND state IN ('TRIAL','EXPIRED','REVOKED') AND NOT auto_renew
      AND transaction_ref_hash IS NULL AND refund_status='NONE')
  OR (channel='MANUAL_OFFLINE_PAYMENT'
      AND sku IN ('qiyu_public_monthly_v1','qiyu_public_quarterly_v1')
      AND NOT auto_renew AND transaction_ref_hash IS NULL
      AND ((state IN ('ACTIVE','EXPIRED') AND refund_status='NONE')
           OR (state IN ('REVOKED','REFUNDED') AND refund_status='FULL')))
);

INSERT INTO public.schema_migrations(migration_id) VALUES ('149_cn_manual_subscription_compat.sql');
COMMIT;
