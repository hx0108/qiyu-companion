-- Run as a single transaction with the authenticated pair fingerprint in qiyu_ops.qa_pair.
DO $grant$
DECLARE
  owner_id uuid;
  sub public.subscriptions%ROWTYPE;
  entitlement text;
  source_id text;
BEGIN
  -- The fingerprint is obtained from the two roles in the authenticated QA UI.
  -- Display names alone are user-controlled and cannot identify the recipient.
  SELECT e.account_id INTO STRICT owner_id
  FROM public.email_login_identities e JOIN public.characters c USING(account_id)
  WHERE c.display_name IN ('验收小禾','验收阿澈') AND c.status='ACTIVE' AND c.deleted_at IS NULL
  GROUP BY e.account_id HAVING count(*)=2 AND count(DISTINCT c.display_name)=2
    AND encode(sha256(convert_to(string_agg(c.character_id::text,',' ORDER BY c.character_id),'UTF8')),'hex')
        = current_setting('qiyu_ops.qa_pair');
  PERFORM 1 FROM public.accounts WHERE account_id=owner_id FOR UPDATE;
  INSERT INTO public.subscriptions(account_id,sku,channel,state,auto_renew,disclosure_version,period_start,period_end)
    VALUES(owner_id,'ROOM_VOICE_ACCEPTANCE_180S','ROOM_VOICE_ACCEPTANCE','TRIAL',false,'room-acceptance-180s-v1',
           date_trunc('milliseconds',now()),date_trunc('milliseconds',now())+interval '7 days')
    ON CONFLICT (account_id) WHERE channel='ROOM_VOICE_ACCEPTANCE' DO NOTHING;
  SELECT * INTO STRICT sub FROM public.subscriptions WHERE account_id=owner_id AND channel='ROOM_VOICE_ACCEPTANCE';
  IF sub.state<>'TRIAL' OR sub.period_end<=now() THEN RAISE EXCEPTION 'QA_CREDIT_ALREADY_CLOSED'; END IF;
  source_id := 'room-voice-acceptance:' || sub.subscription_id;
  entitlement := sub.subscription_id || ':' || to_char(sub.period_end AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  INSERT INTO public.entitlement_ledgers(account_id,entitlement_id,capability,action,quantity,idempotency_key,source,source_event_id)
    SELECT owner_id,entitlement,capability,'GRANT',seconds,source_id||':GRANT:'||capability,'TRIAL_GRANTED',source_id
    FROM (VALUES ('TRANSCRIBE_ASR',60),('SYNTHESIZE_TTS',120)) g(capability,seconds)
    ON CONFLICT(account_id,idempotency_key) DO NOTHING;
  IF (SELECT count(*) FROM public.entitlement_ledgers WHERE account_id=owner_id AND entitlement_id=entitlement
      AND action='GRANT' AND source_event_id=source_id)<>2 OR (SELECT count(*) FROM public.entitlement_ledgers WHERE account_id=owner_id
      AND entitlement_id=entitlement AND action='GRANT' AND source_event_id=source_id AND source='TRIAL_GRANTED'
      AND ((capability='TRANSCRIBE_ASR' AND quantity=60) OR (capability='SYNTHESIZE_TTS' AND quantity=120)))<>2
  THEN RAISE EXCEPTION 'QA_CREDIT_LEDGER_MISMATCH'; END IF;
END $grant$;
