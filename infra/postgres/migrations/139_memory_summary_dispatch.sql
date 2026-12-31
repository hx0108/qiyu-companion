BEGIN;

-- NULL is deliberately ineligible. Never infer an old job's purpose, inputs or route.
ALTER TABLE conversation_summary_jobs ADD COLUMN summary_scope jsonb
  CHECK (summary_scope IS NULL OR (jsonb_typeof(summary_scope)='object' AND
    summary_scope->>'purpose'='CONVERSATION_SUMMARY_GENERATION'));

-- Metadata only. A crashed process may already have sent the request. DISPATCHED
-- therefore remains reserved until verified. No FK to a deletable job or message.
CREATE TABLE conversation_summary_dispatches (
  call_id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts(account_id),
  job_id uuid NOT NULL,
  attempt_count integer NOT NULL CHECK (attempt_count > 0),
  input_key text NOT NULL CHECK (input_key ~ '^[a-f0-9]{64}$'),
  call_number smallint NOT NULL CHECK (call_number IN (1,2)),
  provider text NOT NULL CHECK (length(provider) BETWEEN 1 AND 80),
  model_version text NOT NULL CHECK (length(model_version) BETWEEN 1 AND 160),
  state text NOT NULL DEFAULT 'DISPATCHED'
    CHECK (state IN ('DISPATCHED','RETURNED','INVALID','REJECTED','UNKNOWN','LOCAL_FAILURE')),
  reserved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  responded_at timestamptz,
  provider_request_id text CHECK (length(provider_request_id) BETWEEN 1 AND 200),
  input_tokens integer CHECK (input_tokens >= 0),
  output_tokens integer CHECK (output_tokens >= 0),
  -- Price acceptance is independent of publication. No price schedule has been
  -- approved. Only reconciliation with a verified statement can populate these.
  charged_micros bigint CHECK (charged_micros >= 0),
  refunded_micros bigint CONSTRAINT summary_verified_refund CHECK (
    refunded_micros IS NULL OR (refunded_micros >= 0 AND charged_micros IS NOT NULL AND refunded_micros <= charged_micros)),
  UNIQUE (job_id,attempt_count),
  CONSTRAINT summary_dispatch_response_time CHECK ((state='DISPATCHED') = (responded_at IS NULL))
);
CREATE UNIQUE INDEX summary_input_dispatch_once ON conversation_summary_dispatches(input_key,call_number)
  WHERE state <> 'LOCAL_FAILURE';
CREATE INDEX summary_daily_reservations ON conversation_summary_dispatches(account_id,reserved_at);
ALTER TABLE conversation_summary_dispatches ENABLE ROW LEVEL SECURITY;
ALTER TABLE conversation_summary_dispatches FORCE ROW LEVEL SECURITY;
REVOKE ALL ON conversation_summary_dispatches FROM PUBLIC, qiyu_app;
GRANT SELECT, INSERT (call_id,account_id,job_id,attempt_count,input_key,call_number,provider,model_version),
  UPDATE (state,responded_at,provider_request_id,input_tokens,output_tokens)
  ON conversation_summary_dispatches TO qiyu_conversation_summary_worker;

-- Row locks are acquired only in the short preflight and commit transactions.
-- Do not grant the worker UPDATE privileges on user, character or source rows.
CREATE FUNCTION app.lock_summary_scope(p_job_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,app AS $$
DECLARE j public.conversation_summary_jobs%ROWTYPE;
BEGIN
  SELECT * INTO j FROM public.conversation_summary_jobs WHERE job_id=p_job_id AND state='PROCESSING';
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM 1 FROM public.accounts WHERE account_id=j.account_id FOR UPDATE;
  PERFORM 1 FROM public.characters ch JOIN public.conversations c USING (account_id,character_id)
    WHERE c.account_id=j.account_id AND c.conversation_id=j.conversation_id FOR SHARE OF ch;
  PERFORM 1 FROM public.conversations WHERE account_id=j.account_id AND conversation_id=j.conversation_id FOR SHARE;
END;
$$;
REVOKE ALL ON FUNCTION app.lock_summary_scope(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lock_summary_scope(uuid) TO qiyu_conversation_summary_worker;

-- A successor must retain the same purpose, role, route and epoch. Keep direct
-- INSERT rights on the general outbox out of the summary worker role.
CREATE FUNCTION app.enqueue_summary_successor(p_job_id uuid,p_source_to_id uuid,p_scope jsonb,p_read boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,app AS $$
DECLARE j public.conversation_summary_jobs%ROWTYPE; next_id uuid;
BEGIN
  SELECT * INTO j FROM public.conversation_summary_jobs WHERE job_id=p_job_id AND state='COMPLETED';
  IF NOT FOUND OR j.summary_scope IS NULL OR (p_read AND NOT j.allow_previous_summary)
    OR p_source_to_id=j.source_to_id OR (p_scope - ARRAY['source_digest','previous_id','previous_digest'])
     IS DISTINCT FROM (j.summary_scope - ARRAY['source_digest','previous_id','previous_digest'])
    OR NOT EXISTS (SELECT 1 FROM public.messages WHERE conversation_id=j.conversation_id AND message_id=p_source_to_id
      AND deleted_at IS NULL AND memory_revoked_at IS NULL AND NOT memory_refused)
    THEN RAISE EXCEPTION 'Invalid summary successor'; END IF;
  INSERT INTO public.conversation_summary_jobs(account_id,conversation_id,source_to_id,captured_revocation_epoch,
    captured_character_version,allow_previous_summary,summary_scope,state)
    VALUES(j.account_id,j.conversation_id,p_source_to_id,j.captured_revocation_epoch,j.captured_character_version,p_read,p_scope,'PENDING')
    ON CONFLICT DO NOTHING RETURNING job_id INTO next_id;
  IF next_id IS NOT NULL THEN
    INSERT INTO public.outbox_events (account_id,character_id,aggregate_type,aggregate_id,event_type,payload_json)
      VALUES (j.account_id,(p_scope->>'character_id')::uuid,'CONVERSATION_SUMMARY_JOB',next_id,'conversation.summary_requested.v1',
        jsonb_build_object('conversation_id',j.conversation_id,'source_to_id',p_source_to_id,'captured_revocation_epoch',j.captured_revocation_epoch));
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION app.enqueue_summary_successor(uuid,uuid,jsonb,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.enqueue_summary_successor(uuid,uuid,jsonb,boolean) TO qiyu_conversation_summary_worker;

INSERT INTO schema_migrations (migration_id) VALUES ('139_memory_summary_dispatch.sql');
COMMIT;
