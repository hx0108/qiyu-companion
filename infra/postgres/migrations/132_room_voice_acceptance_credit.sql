BEGIN;
SET LOCAL lock_timeout = '3s';

-- Paid and development channels retain the values from migration 032.
-- The QA credit uses the ordinary metered ledger and has no payment or renewal.
ALTER TABLE public.subscriptions DROP CONSTRAINT subscriptions_channel_check;
ALTER TABLE public.subscriptions ADD CONSTRAINT subscriptions_channel_check CHECK (
  channel IN ('ALIPAY_H5','WECHAT_H5','DEVELOPMENT_SIMULATED','DEVELOPMENT_TRIAL')
  OR (channel='ROOM_VOICE_ACCEPTANCE' AND sku='ROOM_VOICE_ACCEPTANCE_180S'
      AND state IN ('TRIAL','EXPIRED','REVOKED') AND NOT auto_renew
      AND transaction_ref_hash IS NULL AND refund_status='NONE')
);
CREATE UNIQUE INDEX subscriptions_room_voice_acceptance_once
  ON public.subscriptions(account_id) WHERE channel='ROOM_VOICE_ACCEPTANCE';
INSERT INTO public.schema_migrations(migration_id) VALUES ('132_room_voice_acceptance_credit.sql');
COMMIT;
